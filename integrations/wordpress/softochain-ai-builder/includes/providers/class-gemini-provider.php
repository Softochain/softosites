<?php
/**
 * Google Gemini (API key from Google AI Studio).
 *
 * @package SoftoChain\AIBuilder
 */

namespace SoftoChain\AIBuilder\Providers;

defined( 'ABSPATH' ) || exit;

/**
 * Gemini generateContent adapter.
 */
class Gemini_Provider extends Abstract_Provider {

	/**
	 * Id.
	 *
	 * @return string
	 */
	public function id() {
		return 'gemini';
	}

	/**
	 * Label.
	 *
	 * @return string
	 */
	public function label() {
		return __( 'Google Gemini (API key)', 'softochain-ai-builder' );
	}

	/**
	 * Note.
	 *
	 * @return string
	 */
	public function note() {
		return __( 'Needs a Gemini API key from Google AI Studio (aistudio.google.com). A free tier exists.', 'softochain-ai-builder' );
	}

	/**
	 * Configured?
	 *
	 * @return bool
	 */
	public function is_configured() {
		return '' !== $this->cfg( 'api_key' ) && preg_match( '/^[A-Za-z0-9._\-]+$/', $this->cfg( 'model' ) );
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
			'https://generativelanguage.googleapis.com/v1beta/models/' . rawurlencode( $this->cfg( 'model' ) ) . ':generateContent',
			array( 'x-goog-api-key' => $this->cfg( 'api_key' ) ),
			array(
				'systemInstruction' => array( 'parts' => array( array( 'text' => $system ) ) ),
				'contents'          => array(
					array(
						'role'  => 'user',
						'parts' => array( array( 'text' => $user ) ),
					),
				),
				'generationConfig'  => array(
					'temperature'      => 0.7,
					'responseMimeType' => 'application/json',
				),
			)
		);
		if ( is_wp_error( $res ) ) {
			return $res;
		}
		$text = '';
		if ( isset( $res['candidates'][0]['content']['parts'] ) && is_array( $res['candidates'][0]['content']['parts'] ) ) {
			foreach ( $res['candidates'][0]['content']['parts'] as $part ) {
				if ( isset( $part['text'] ) ) {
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
