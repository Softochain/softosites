<?php
/**
 * CLI: issue a signed Ed25519 entitlement token. Usage:
 *   php bin/issue-token.php <private-key-file|env|env:VAR_NAME> <tier> <features,comma> <days> <site-host-or-url> [note]
 *
 * Private key material is read from a file or environment variable (default SOFTOCHAIN_AIBP_PRIVATE_KEY when
 * source is "env"). The private key never lives in this repository, is never accepted on argv, and is never printed.
 *
 * @package SoftoChain_AI_Builder_Pro
 */

// phpcs:disable WordPress.Security.EscapeOutput, WordPress.WP.AlternativeFunctions, WordPress.PHP.DiscouragedPHPFunctions -- CLI utility, not WordPress runtime HTML.
if ( 'cli' !== PHP_SAPI ) {
	exit( 1 );
}
if ( $argc < 6 ) {
	fwrite( STDERR, "usage: issue-token.php <keyfile|env|env:VAR_NAME> <tier:trial|pro> <features,comma> <days:1-3650> <site-host-or-url> [note]\n" );
	exit( 1 );
}

$fail = static function ( $message ) {
	fwrite( STDERR, 'error: ' . $message . "\n" );
	exit( 1 );
};

if ( ! function_exists( 'sodium_crypto_sign_detached' ) && getenv( 'WP_PATH' ) ) {
	$compat = rtrim( (string) getenv( 'WP_PATH' ), '/\\' ) . '/wp-includes/sodium_compat/autoload.php';
	if ( is_file( $compat ) ) {
		require_once $compat;
	}
}
if ( ! function_exists( 'sodium_crypto_sign_detached' ) ) {
	$fail( 'sodium extension (or WP_PATH with sodium_compat) is required.' );
}

$key_source = (string) $argv[1];
$raw_key    = false;
if ( 'env' === $key_source ) {
	$raw_key = getenv( 'SOFTOCHAIN_AIBP_PRIVATE_KEY' );
} elseif ( 0 === strpos( $key_source, 'env:' ) ) {
	$env_name = substr( $key_source, 4 );
	if ( ! preg_match( '/^[A-Z0-9_]+$/', $env_name ) ) {
		$fail( 'invalid environment variable name.' );
	}
	$raw_key = getenv( $env_name );
} else {
	if ( ! is_file( $key_source ) || ! is_readable( $key_source ) ) {
		$fail( 'private key file does not exist or is not readable.' );
	}
	$raw_key = @file_get_contents( $key_source ); // phpcs:ignore WordPress.PHP.NoSilencedErrors
}
if ( ! is_string( $raw_key ) ) {
	$fail( 'could not read private key.' );
}
$raw_key = trim( $raw_key );
if ( '' === $raw_key || preg_match( '/\s/', $raw_key ) ) {
	$fail( 'private key must be a single base64-encoded Ed25519 secret key.' );
}
$key = base64_decode( $raw_key, true );
if ( false === $key || base64_encode( $key ) !== $raw_key ) {
	$fail( 'private key is not valid canonical base64.' );
}
$raw_key = '';
$expected_len = defined( 'SODIUM_CRYPTO_SIGN_SECRETKEYBYTES' ) ? SODIUM_CRYPTO_SIGN_SECRETKEYBYTES : 64;
if ( strlen( $key ) !== $expected_len ) {
	if ( function_exists( 'sodium_memzero' ) ) {
		sodium_memzero( $key );
	}
	$fail( 'private key must decode to an Ed25519 secret key (64 bytes).' );
}

$tier = (string) $argv[2];
if ( ! in_array( $tier, array( 'trial', 'pro' ), true ) ) {
	if ( function_exists( 'sodium_memzero' ) ) {
		sodium_memzero( $key );
	}
	$fail( 'tier must be "trial" or "pro".' );
}

$allowed_features = array( 'power', 'generator', 'elementor', 'bricks', 'oxygen', 'breakdance', 'beaver' );
$raw_features     = array_values( array_filter( array_map( 'trim', explode( ',', (string) $argv[3] ) ), 'strlen' ) );
if ( ! $raw_features ) {
	if ( function_exists( 'sodium_memzero' ) ) {
		sodium_memzero( $key );
	}
	$fail( 'at least one feature is required.' );
}
$unknown = array_diff( $raw_features, $allowed_features );
if ( $unknown ) {
	if ( function_exists( 'sodium_memzero' ) ) {
		sodium_memzero( $key );
	}
	$fail( 'unknown feature(s): ' . implode( ', ', $unknown ) );
}
$features = array_values( array_unique( $raw_features ) );

$days_raw = trim( (string) $argv[4] );
if ( ! ctype_digit( $days_raw ) ) {
	if ( function_exists( 'sodium_memzero' ) ) {
		sodium_memzero( $key );
	}
	$fail( 'days must be a positive integer between 1 and 3650.' );
}
$days = (int) $days_raw;
if ( $days < 1 || $days > 3650 ) {
	if ( function_exists( 'sodium_memzero' ) ) {
		sodium_memzero( $key );
	}
	$fail( 'days must be between 1 and 3650.' );
}

$site_raw = trim( (string) $argv[5] );
if ( '' === $site_raw || false !== strpos( $site_raw, '*' ) ) {
	if ( function_exists( 'sodium_memzero' ) ) {
		sodium_memzero( $key );
	}
	$fail( 'a specific site hostname or http(s) URL is required (wildcards are not allowed).' );
}
if ( false !== strpos( $site_raw, '://' ) ) {
	if ( ! preg_match( '#^https?://#i', $site_raw ) ) {
		if ( function_exists( 'sodium_memzero' ) ) {
			sodium_memzero( $key );
		}
		$fail( 'site URL must use http:// or https://.' );
	}
	$parsed_host = parse_url( $site_raw, PHP_URL_HOST ); // phpcs:ignore WordPress.WP.AlternativeFunctions
	$site_host   = is_string( $parsed_host ) ? strtolower( trim( $parsed_host, " \t\n\r\0\x0B[]" ) ) : '';
} else {
	$site_host = strtolower( trim( $site_raw, " \t\n\r\0\x0B[]" ) );
}
$valid_ip   = false !== filter_var( $site_host, FILTER_VALIDATE_IP );
$valid_host = strlen( $site_host ) <= 253 && (bool) preg_match( '/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/', $site_host );
if ( '' === $site_host || ( ! $valid_ip && ! $valid_host ) ) {
	if ( function_exists( 'sodium_memzero' ) ) {
		sodium_memzero( $key );
	}
	$fail( 'site must be a valid hostname or http(s) URL.' );
}

$data = array(
	'tier'     => $tier,
	'features' => $features,
	'exp'      => time() + ( $days * 86400 ),
	'site'     => $site_host,
);
if ( isset( $argv[6] ) && '' !== trim( (string) $argv[6] ) ) {
	$note = preg_replace( '/[\x00-\x1F\x7F]+/', ' ', trim( (string) $argv[6] ) );
	$data['note'] = function_exists( 'mb_substr' ) ? mb_substr( (string) $note, 0, 200 ) : substr( (string) $note, 0, 200 );
}

$payload = json_encode( $data, JSON_UNESCAPED_SLASHES );
if ( false === $payload ) {
	if ( function_exists( 'sodium_memzero' ) ) {
		sodium_memzero( $key );
	}
	$fail( 'could not encode token payload.' );
}

$sig = sodium_crypto_sign_detached( $payload, $key );
if ( function_exists( 'sodium_memzero' ) ) {
	sodium_memzero( $key );
}
$b64 = static function ( $s ) {
	return rtrim( strtr( base64_encode( $s ), '+/', '-_' ), '=' );
};
echo $b64( $payload ) . '.' . $b64( $sig ) . "\n";
