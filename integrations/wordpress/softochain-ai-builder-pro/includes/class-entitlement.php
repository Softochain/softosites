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
	 * Verification key. DEVELOPMENT key: the matching private key is not in this repository; production builds
	 * must ship the softochain.com signing key. Override with the SOFTOCHAIN_AIBP_PUBLIC_KEY constant.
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
	 * Decode and verify a token.
	 *
	 * @param string $token Token "payload.signature" (base64url).
	 * @return array|\WP_Error Payload: tier, features, exp, site.
	 */
	public static function verify( $token ) {
		$token = trim( (string) $token );
		$parts = explode( '.', $token );
		if ( 2 !== count( $parts ) ) {
			return new \WP_Error( 'softochain_aibp_token', __( 'That is not a valid licence key.', 'softochain-ai-builder-pro' ) );
		}
		$b64d    = static function ( $s ) {
			return base64_decode( strtr( $s, '-_', '+/' ), true ); // phpcs:ignore WordPress.PHP.DiscouragedPHPFunctions.obfuscation_base64_decode
		};
		$payload = $b64d( $parts[0] );
		$sig     = $b64d( $parts[1] );
		$pub     = base64_decode( defined( 'SOFTOCHAIN_AIBP_PUBLIC_KEY' ) ? SOFTOCHAIN_AIBP_PUBLIC_KEY : self::PUBLIC_KEY, true ); // phpcs:ignore WordPress.PHP.DiscouragedPHPFunctions.obfuscation_base64_decode
		if ( false === $payload || false === $sig || ! function_exists( 'sodium_crypto_sign_verify_detached' ) || 64 !== strlen( $sig ) || 32 !== strlen( (string) $pub ) ) {
			return new \WP_Error( 'softochain_aibp_token', __( 'That is not a valid licence key.', 'softochain-ai-builder-pro' ) );
		}
		if ( ! sodium_crypto_sign_verify_detached( $sig, $payload, $pub ) ) {
			return new \WP_Error( 'softochain_aibp_signature', __( 'The licence key signature is not valid.', 'softochain-ai-builder-pro' ) );
		}
		$data = json_decode( $payload, true );
		if ( ! is_array( $data ) || empty( $data['exp'] ) ) {
			return new \WP_Error( 'softochain_aibp_token', __( 'That is not a valid licence key.', 'softochain-ai-builder-pro' ) );
		}
		$host = (string) wp_parse_url( home_url(), PHP_URL_HOST );
		if ( ! empty( $data['site'] ) && '*' !== $data['site'] && strtolower( $data['site'] ) !== strtolower( $host ) ) {
			return new \WP_Error( 'softochain_aibp_site', __( 'This licence key was issued for a different site.', 'softochain-ai-builder-pro' ) );
		}
		return array(
			'tier'     => 'trial' === ( $data['tier'] ?? '' ) ? 'trial' : 'pro',
			'features' => array_values( array_intersect( (array) ( $data['features'] ?? array() ), self::all_features() ) ),
			'exp'      => (int) $data['exp'],
			'site'     => (string) ( $data['site'] ?? '*' ),
			'note'     => sanitize_text_field( (string) ( $data['note'] ?? '' ) ),
		);
	}

	/**
	 * Current status.
	 *
	 * @return array tier none|trial|pro|expired, features, exp, message.
	 */
	public static function status() {
		$token = (string) get_option( self::OPTION, '' );
		$out   = array(
			'tier'     => 'none',
			'features' => array(),
			'exp'      => 0,
			'message'  => '',
		);
		if ( '' !== $token ) {
			$v = self::verify( $token );
			if ( is_wp_error( $v ) ) {
				$out['message'] = $v->get_error_message();
			} elseif ( $v['exp'] < time() ) {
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
		return in_array( $s['tier'], array( 'trial', 'pro' ), true ) && in_array( $feature, (array) $s['features'], true ) && ( 0 === (int) $s['exp'] || (int) $s['exp'] >= time() );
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
		if ( $v['exp'] < time() ) {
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
