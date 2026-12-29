<?php
/**
 * Entitlement: which Pro features this site may use.
 *
 * A signed token (Ed25519) is verified offline, so nothing is sent anywhere. Tokens are issued by softochain.com
 * (hosting customers get Bricks and Elementor free for one month as a "trial" token). The issuing endpoint is a
 * stub in this build: paste a token on the Pro screen, or use the filter.
 *
 * @package SoftoChain\AIBuilderPro
 */

namespace SoftoChain\AIBuilderPro;

defined( 'ABSPATH' ) || exit;

/**
 * Licence / trial handling.
 */
class Entitlement {

	const OPTION = 'softochain_aibp_licence';

	/**
	 * Verification key.
	 *
	 * WARNING: DEVELOPMENT key only. The matching private key is not in this repository, and the Pro admin screen
	 * shows a warning banner whenever this default key is active. Production builds or deployments MUST define
	 * SOFTOCHAIN_AIBP_PUBLIC_KEY with the base64-encoded 32-byte Ed25519 production public key.
	 */
	const PUBLIC_KEY = 'jBaTYd7mjVZM7bXOR2KcwXodpIYOnWDu5YQaiudtdWc=';

	/**
	 * Features a "pro" token grants.
	 *
	 * @return string[]
	 */
	public static function all_features() {
		return array( 'power', 'generator', 'elementor', 'bricks', 'oxygen', 'breakdance', 'beaver' );
	}

	/**
	 * Whether the built-in development public key is currently active.
	 *
	 * @return bool
	 */
	public static function is_dev_key() {
		if ( ! defined( 'SOFTOCHAIN_AIBP_PUBLIC_KEY' ) ) {
			return true;
		}
		return is_string( SOFTOCHAIN_AIBP_PUBLIC_KEY ) && trim( SOFTOCHAIN_AIBP_PUBLIC_KEY ) === self::PUBLIC_KEY;
	}

	/**
	 * Resolve the Ed25519 public key used for licence verification.
	 *
	 * Fails closed if SOFTOCHAIN_AIBP_PUBLIC_KEY is defined with an empty, non-string, malformed,
	 * non-canonical base64, or wrong-length value; never falls back to the default dev key.
	 *
	 * @return string|\WP_Error Raw 32-byte public key.
	 */
	public static function public_key() {
		$overridden = defined( 'SOFTOCHAIN_AIBP_PUBLIC_KEY' );
		$raw        = $overridden ? SOFTOCHAIN_AIBP_PUBLIC_KEY : self::PUBLIC_KEY;
		if ( ! is_string( $raw ) ) {
			return new \WP_Error( 'softochain_aibp_public_key', __( 'The configured licence verification key (SOFTOCHAIN_AIBP_PUBLIC_KEY) is invalid.', 'softochain-ai-builder-pro' ) );
		}
		$raw = trim( $raw );
		if ( '' === $raw || preg_match( '/\s/', $raw ) ) {
			return new \WP_Error( 'softochain_aibp_public_key', __( 'The configured licence verification key (SOFTOCHAIN_AIBP_PUBLIC_KEY) is invalid.', 'softochain-ai-builder-pro' ) );
		}
		$pub = base64_decode( $raw, true ); // phpcs:ignore WordPress.PHP.DiscouragedPHPFunctions.obfuscation_base64_decode
		if ( false === $pub || 32 !== strlen( $pub ) || base64_encode( $pub ) !== $raw ) { // phpcs:ignore WordPress.PHP.DiscouragedPHPFunctions.obfuscation_base64_encode
			return new \WP_Error( 'softochain_aibp_public_key', __( 'The configured licence verification key (SOFTOCHAIN_AIBP_PUBLIC_KEY) is invalid.', 'softochain-ai-builder-pro' ) );
		}
		return $pub;
	}

	/**
	 * Decode and verify a token.
	 *
	 * @param string $token Token "payload.signature" (base64url).
	 * @return array|\WP_Error Payload: tier, features, exp, site, note.
	 */
	public static function verify( $token ) {
		if ( ! is_string( $token ) ) {
			return new \WP_Error( 'softochain_aibp_token', __( 'That is not a valid licence key.', 'softochain-ai-builder-pro' ) );
		}
		$pub = self::public_key();
		if ( is_wp_error( $pub ) ) {
			return $pub;
		}
		$token = trim( $token );
		$parts = explode( '.', $token );
		if ( 2 !== count( $parts ) || ! preg_match( '/^[A-Za-z0-9_-]+$/', $parts[0] ) || ! preg_match( '/^[A-Za-z0-9_-]+$/', $parts[1] ) ) {
			return new \WP_Error( 'softochain_aibp_token', __( 'That is not a valid licence key.', 'softochain-ai-builder-pro' ) );
		}
		$b64d    = static function ( $s ) {
			return base64_decode( strtr( $s, '-_', '+/' ), true ); // phpcs:ignore WordPress.PHP.DiscouragedPHPFunctions.obfuscation_base64_decode
		};
		$payload = $b64d( $parts[0] );
		$sig     = $b64d( $parts[1] );
		if ( false === $payload || false === $sig || ! function_exists( 'sodium_crypto_sign_verify_detached' ) || 64 !== strlen( $sig ) ) {
			return new \WP_Error( 'softochain_aibp_token', __( 'That is not a valid licence key.', 'softochain-ai-builder-pro' ) );
		}
		if ( ! sodium_crypto_sign_verify_detached( $sig, $payload, $pub ) ) {
			return new \WP_Error( 'softochain_aibp_signature', __( 'The licence key signature is not valid.', 'softochain-ai-builder-pro' ) );
		}
		$data = json_decode( $payload, true );
		if ( ! is_array( $data ) || ! isset( $data['exp'] ) || ! is_int( $data['exp'] ) || $data['exp'] <= 0 ) {
			return new \WP_Error( 'softochain_aibp_token', __( 'That is not a valid licence key.', 'softochain-ai-builder-pro' ) );
		}
		if ( ! isset( $data['tier'] ) || ! in_array( $data['tier'], array( 'trial', 'pro' ), true ) ) {
			return new \WP_Error( 'softochain_aibp_token', __( 'That is not a valid licence key.', 'softochain-ai-builder-pro' ) );
		}
		if ( ! isset( $data['features'] ) || ! is_array( $data['features'] ) ) {
			return new \WP_Error( 'softochain_aibp_token', __( 'That is not a valid licence key.', 'softochain-ai-builder-pro' ) );
		}
		if ( ! isset( $data['site'] ) || ! is_string( $data['site'] ) ) {
			return new \WP_Error( 'softochain_aibp_token', __( 'That is not a valid licence key.', 'softochain-ai-builder-pro' ) );
		}
		$site = strtolower( trim( $data['site'] ) );
		if ( '' === $site ) {
			return new \WP_Error( 'softochain_aibp_token', __( 'That is not a valid licence key.', 'softochain-ai-builder-pro' ) );
		}
		$host = strtolower( (string) wp_parse_url( home_url(), PHP_URL_HOST ) );
		if ( '*' !== $site && ( '' === $host || $site !== $host ) ) {
			return new \WP_Error( 'softochain_aibp_site', __( 'This licence key was issued for a different site.', 'softochain-ai-builder-pro' ) );
		}
		$features = array_filter( $data['features'], 'is_string' );
		$note     = isset( $data['note'] ) && is_string( $data['note'] ) ? $data['note'] : '';
		return array(
			'tier'     => $data['tier'],
			'features' => array_values( array_intersect( $features, self::all_features() ) ),
			'exp'      => $data['exp'],
			'site'     => $site,
			'note'     => sanitize_text_field( $note ),
		);
	}

	/**
	 * Current status.
	 *
	 * @return array tier none|trial|pro|expired, features, exp, message, dev_key.
	 */
	public static function status() {
		$token = (string) get_option( self::OPTION, '' );
		$out   = array(
			'tier'     => 'none',
			'features' => array(),
			'exp'      => 0,
			'message'  => '',
			'dev_key'  => self::is_dev_key(),
		);
		if ( '' !== $token ) {
			$v = self::verify( $token );
			if ( is_wp_error( $v ) ) {
				$out['message'] = $v->get_error_message();
			} elseif ( $v['exp'] <= time() ) {
				$out['tier']     = 'expired';
				$out['exp']      = $v['exp'];
				$out['message']  = __( 'The licence or trial has expired.', 'softochain-ai-builder-pro' );
				$out['features'] = array();
			} else {
				$out = array_merge( $out, $v, array( 'message' => '' ) );
			}
		}
		/**
		 * Lets a hosting platform or a licence manager grant features directly (array with tier, features, exp).
		 */
		$filtered = apply_filters( 'softochain_aibp_entitlement', $out );
		return is_array( $filtered ) ? $filtered : $out;
	}

	/**
	 * Does the site have a feature?
	 *
	 * @param string $feature Feature id.
	 * @return bool
	 */
	public static function has( $feature ) {
		$s = self::status();
		return in_array( $s['tier'], array( 'trial', 'pro' ), true ) && in_array( $feature, (array) $s['features'], true ) && ( 0 === (int) $s['exp'] || (int) $s['exp'] > time() );
	}

	/**
	 * Save a pasted key.
	 *
	 * @param string $token Token.
	 * @return array|\WP_Error Status.
	 */
	public static function activate( $token ) {
		$v = self::verify( $token );
		if ( is_wp_error( $v ) ) {
			return $v;
		}
		if ( $v['exp'] <= time() ) {
			return new \WP_Error( 'softochain_aibp_expired', __( 'That key has already expired.', 'softochain-ai-builder-pro' ) );
		}
		update_option( self::OPTION, trim( $token ), false );
		return self::status();
	}

	/**
	 * Ask softochain.com for a one-month trial for a hosting customer (STUB: no endpoint exists yet).
	 *
	 * @return array|\WP_Error
	 */
	public static function request_trial() {
		/**
		 * A hosting integration returns a signed token string here. Nothing is sent unless it does.
		 */
		$token = apply_filters( 'softochain_aibp_request_trial', null );
		if ( is_string( $token ) && '' !== $token ) {
			return self::activate( $token );
		}
		return new \WP_Error( 'softochain_aibp_trial_stub', __( 'The one-month trial service on softochain.com is not live yet. Paste a trial key from your hosting dashboard instead.', 'softochain-ai-builder-pro' ) );
	}
}
