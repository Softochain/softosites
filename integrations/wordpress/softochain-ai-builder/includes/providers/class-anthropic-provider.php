<?php
/**
 * Anthropic Claude (API key).
 *
 * @package SoftoChain\AIBuilder
 */

namespace SoftoChain\AIBuilder\Providers;

defined( 'ABSPATH' ) || exit;

/**
 * Anthropic Messages API adapter.
 */
class Anthropic_Provider extends Abstract_Provider {

	/**
	 * Id.
	 *
	 * @return string
	 */
	public function id() {
		return 'anthropic';
	}

	/**
	 * Label.
	 *
	 * @return string
	 */
	public function label() {
		return __( 'Anthropic Claude (API key)', 'softochain-ai-builder' );
	}

	/**
	 * Note.
	 *
	 * @return string
	 */
	public function note() {
		return __( 'Needs an Anthropic API key from console.anthropic.com. A Claude.ai subscription login cannot be used for third-party apps.', 'softochain-ai-builder' );
	}

	/**
	 * Configured?
	 *
	 * @return bool
	 */
	public function is_configured() {
		return '' !== $this->cfg( 'api_key' ) && '' !== $this->cfg( 'model' );
	}

	/**
	 * Run a completion.
	 *
	 * @param string $system System prompt.
	 * @param string $user   User prompt.
	 * @return string|\WP_Error
	 */
	public function generate( $system, $user ) {
		if ( ! $this->is_configured() ) {
			return $this->not_configured();
		}
		$res = $this->post_json(
			'https://api.anthropic.com/v1/messages',
			array(
				'x-api-key'         => $this->cfg( 'api_key' ),
				'anthropic-version' => '2023-06-01',
			),
			array(
				'model'      => $this->cfg( 'model' ),
				'max_tokens' => 8000,
				'system'     => $system,
				'messages'   => array(
					array(
						'role'    => 'user',
						'content' => $user,
					),
				),
			)
		);
		if ( is_wp_error( $res ) ) {
			return $res;
		}
		$text = '';
		if ( isset( $res['content'] ) && is_array( $res['content'] ) ) {
			foreach ( $res['content'] as $part ) {
				if ( isset( $part['type'], $part['text'] ) && 'text' === $part['type'] ) {
					$text .= $part['text'];
				}
			}
		}
		if ( '' === trim( $text ) ) {
			return new \WP_Error( 'softochain_aib_empty', __( 'The AI service returned an empty answer.', 'softochain-ai-builder' ), array( 'status' => 502 ) );
		}
		return $text;
	}
}
