<?php
/**
 * SoftoChain hosted AI (via the SoftoChain builder API).
 *
 * @package SoftoChain\AIBuilder
 */

namespace SoftoChain\AIBuilder\Providers;

use SoftoChain\AIBuilder\Settings;

defined( 'ABSPATH' ) || exit;

/**
 * Hosted provider calling POST {endpoint}/plan with a site-bound Bearer token.
 * Goes live automatically when both a site token and a valid HTTPS endpoint are set.
 * The `softochain_aib_hosted_live` filter can override that default.
 */
class Softochain_Provider extends Abstract_Provider {

	/**
	 * Id.
	 *
	 * @return string
	 */
	public function id() {
		return 'softochain';
	}

	/**
	 * Label.
	 *
	 * @return string
	 */
	public function label() {
		return __( 'SoftoChain AI (hosted)', 'softochain-ai-builder' );
	}

	/**
	 * Note.
	 *
	 * @return string
	 */
	public function note() {
		return __( 'Hosted by SoftoChain (default endpoint: https://aisitebuilder.softochain.com/api/builder). Needs a site token bound to this site address; on SoftoChain hosting a token is provided for you. Without a token, no request is sent. Use the Mock provider for an offline sample plan.', 'softochain-ai-builder' );
	}

	/**
	 * Trimmed site token.
	 *
	 * @return string
	 */
	private function token() {
		return trim( $this->cfg( 'token' ) );
	}

	/**
	 * Trimmed endpoint URL without a trailing slash.
	 *
	 * @return string
	 */
	private function endpoint() {
		return rtrim( trim( $this->cfg( 'endpoint' ) ), '/' );
	}

	/**
	 * Are both token and endpoint non-empty?
	 *
	 * @return bool
	 */
	private function has_credentials() {
		return '' !== $this->token() && '' !== $this->endpoint();
	}

	/**
	 * Live API enabled? Defaults to true when token and endpoint are non-empty.
	 *
	 * @return bool
	 */
	private function live() {
		return (bool) apply_filters( 'softochain_aib_hosted_live', $this->has_credentials() );
	}

	/**
	 * Configured?
	 *
	 * @return bool
	 */
	public function is_configured() {
		return $this->has_credentials() && Settings::is_allowed_hosted_url( $this->endpoint() ) && $this->live();
	}

	/**
	 * Redact the hosted Bearer token and any scwp_ tokens from error messages.
	 *
	 * @param string $message Message.
	 * @return string
	 */
	protected function scrub( $message ) {
		$token = $this->token();
		if ( strlen( $token ) >= 8 ) {
			$message = str_replace( $token, '[redacted]', (string) $message );
		}
		$message = (string) preg_replace( '/\bBearer\s+\S+/i', 'Bearer [redacted]', (string) $message );
		$message = (string) preg_replace( '/\bscwp_[A-Za-z0-9_\-\.]+/', '[redacted]', $message );
		return parent::scrub( $message );
	}

	/**
	 * Run.
	 *
	 * @param string $system System prompt.
	 * @param string $user   User prompt.
	 * @return string|\WP_Error
	 */
	public function generate( $system, $user ) {
		if ( '' === $this->token() ) {
			return new \WP_Error(
				'softochain_aib_not_configured',
				__( 'SoftoChain hosted AI needs a site token. Enter your site token in AI Site Builder → Settings, or switch to the Mock provider.', 'softochain-ai-builder' ),
				array( 'status' => 400 )
			);
		}
		if ( '' === $this->endpoint() ) {
			return new \WP_Error(
				'softochain_aib_not_configured',
				__( 'SoftoChain hosted AI needs an endpoint URL. Set it in AI Site Builder → Settings.', 'softochain-ai-builder' ),
				array( 'status' => 400 )
			);
		}
		if ( ! Settings::is_allowed_hosted_url( $this->endpoint() ) ) {
			return new \WP_Error(
				'softochain_aib_bad_url',
				__( 'The SoftoChain hosted AI endpoint must use https:// (http:// is only allowed for localhost).', 'softochain-ai-builder' ),
				array( 'status' => 400 )
			);
		}
		if ( ! $this->live() ) {
			return new \WP_Error(
				'softochain_aib_hosted_disabled',
				__( 'SoftoChain hosted AI is disabled on this site.', 'softochain-ai-builder' ),
				array( 'status' => 400 )
			);
		}
		$res = $this->post_json(
			$this->endpoint() . '/plan',
			array( 'Authorization' => 'Bearer ' . $this->token() ),
			array(
				'system' => $system,
				'prompt' => $user,
				'site'   => home_url(),
			)
		);
		if ( is_wp_error( $res ) ) {
			return $res;
		}
		$plan = isset( $res['plan'] ) ? $res['plan'] : null;
		if ( is_array( $plan ) && ! empty( $plan ) && array_keys( $plan ) !== range( 0, count( $plan ) - 1 ) ) {
			return wp_json_encode( $plan );
		}
		return new \WP_Error( 'softochain_aib_empty', __( 'The AI service returned an empty answer.', 'softochain-ai-builder' ), array( 'status' => 502 ) );
	}
}
