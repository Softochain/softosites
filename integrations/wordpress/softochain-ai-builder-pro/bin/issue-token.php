<?php
/**
 * CLI: issue a signed entitlement token. Usage:
 *   php bin/issue-token.php <private-key-file-base64> <tier> <features,comma> <days> [site-url]
 * The private key never lives in this repository.
 *
 * @package SoftoChain_AI_Builder_Pro
 */

// phpcs:disable WordPress.Security.EscapeOutput -- CLI output, not HTML.
if ( 'cli' !== PHP_SAPI ) {
	exit( 1 );
}
if ( $argc < 5 ) {
	fwrite( STDERR, "usage: issue-token.php <keyfile> <tier> <features> <days> [site]\n" );
	exit( 1 );
}
if ( ! function_exists( 'sodium_crypto_sign_detached' ) && getenv( 'WP_PATH' ) ) {
	require_once rtrim( getenv( 'WP_PATH' ), '/\\' ) . '/wp-includes/sodium_compat/autoload.php';
}
$b64     = static function ( $s ) {
	return rtrim( strtr( base64_encode( $s ), '+/', '-_' ), '=' );
};
$key     = base64_decode( trim( file_get_contents( $argv[1] ) ) );
$payload = json_encode(
	array(
		'tier'     => $argv[2],
		'features' => array_values( array_filter( explode( ',', $argv[3] ) ) ),
		'exp'      => time() + (int) $argv[4] * 86400,
		'site'     => $argv[5] ?? '',
	)
);
$sig     = sodium_crypto_sign_detached( $payload, $key );
echo $b64( $payload ) . '.' . $b64( $sig ) . "\n";
