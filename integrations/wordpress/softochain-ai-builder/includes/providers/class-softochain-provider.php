<?php
/**
 * SoftoChain hosted AI (via the SoftoChain builder API).
 *
 * @package SoftoChain\AIBuilder
 */

namespace SoftoChain\AIBuilder\Providers;

defined( 'ABSPATH' ) || exit;

/**
 * Hosted option. The SoftoChain builder API (`/api/builder`) is not live yet, so by default this adapter
 * is MOCKED: it returns the offline mock plan and says so. Set the filter `softochain_aib_hosted_live` to
 * true once the API exists; the request/response contract is already implemented below.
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
		return __( 'Hosted by SoftoChain: no API key needed on SoftoChain hosting (a site token is added automatically). The hosted API is not live yet, so this option currently returns a built-in sample plan.', 'softochain-ai-builder' );
	}

	/**
	 * Live API enabled?
	 *
	 * @return bool
	 */
	private function live() {
		return (bool) apply_filters( 'softochain_aib_hosted_live', false );
	}

	/**
	 * Configured? In mock mode it always is.
	 *
	 * @return bool
	 */
	public function is_configured() {
		return ! $this->live() || ( '' !== $this->cfg( 'token' ) && '' !== $this->cfg( 'endpoint' ) );
	}

	/**
	 * Run.
	 *
	 * @param string $system System prompt.
	 * @param string $user   User prompt.
	 * @return string|\WP_Error
	 */
	public function generate( $system, $user ) {
		if ( ! $this->live() ) {
			$mock = new Mock_Provider();
			return $mock->generate( $system, $user );
		}
		if ( ! $this->is_configured() ) {
			return $this->not_configured();
		}
		$res = $this->post_json(
			rtrim( $this->cfg( 'endpoint' ), '/' ) . '/plan',
			array( 'Authorization' => 'Bearer ' . $this->cfg( 'token' ) ),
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
		if ( is_array( $plan ) ) {
			return wp_json_encode( $plan );
		}
		return new \WP_Error( 'softochain_aib_empty', __( 'The AI service returned an empty answer.', 'softochain-ai-builder' ), array( 'status' => 502 ) );
	}
}
