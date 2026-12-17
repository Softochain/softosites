<?php
/**
 * Any OpenAI-compatible /chat/completions endpoint ("own API"), also the base of the OpenAI provider.
 *
 * @package SoftoChain\AIBuilder
 */

namespace SoftoChain\AIBuilder\Providers;

defined( 'ABSPATH' ) || exit;

/**
 * OpenAI-compatible adapter (custom base URL + key + model).
 */
class Openai_Compatible_Provider extends Abstract_Provider {

	/**
	 * Id.
	 *
	 * @return string
	 */
	public function id() {
		return 'custom';
	}

	/**
	 * Label.
	 *
	 * @return string
	 */
	public function label() {
		return __( 'Own API (OpenAI-compatible)', 'softochain-ai-builder' );
	}

	/**
	 * Note.
	 *
	 * @return string
	 */
	public function note() {
		return __( 'Works with any server that implements POST {base URL}/chat/completions (OpenRouter, Groq, Together, Ollama, LM Studio, vLLM, your own gateway).', 'softochain-ai-builder' );
	}

	/**
	 * Base URL.
	 *
	 * @return string
	 */
	protected function base_url() {
		return rtrim( $this->cfg( 'base_url' ), '/' );
	}

	/**
	 * Whether to request JSON mode.
	 *
	 * @return bool
	 */
	protected function json_mode() {
		return (bool) apply_filters( 'softochain_aib_openai_json_mode', false, $this->id() );
	}

	/**
	 * Configured?
	 *
	 * @return bool
	 */
	public function is_configured() {
		return '' !== $this->base_url() && '' !== $this->cfg( 'model' ) && ( '' !== $this->cfg( 'api_key' ) || $this->allows_keyless() );
	}

	/**
	 * Local servers (Ollama etc.) may run without a key.
	 *
	 * @return bool
	 */
	protected function allows_keyless() {
		$host = wp_parse_url( $this->base_url(), PHP_URL_HOST );
		return in_array( $host, array( 'localhost', '127.0.0.1', '::1' ), true );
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
		$headers = array();
		if ( '' !== $this->cfg( 'api_key' ) ) {
			$headers['Authorization'] = 'Bearer ' . $this->cfg( 'api_key' );
		}
		$body = array(
			'model'       => $this->cfg( 'model' ),
			'temperature' => 0.7,
			'messages'    => array(
				array(
					'role'    => 'system',
					'content' => $system,
				),
				array(
					'role'    => 'user',
					'content' => $user,
				),
			),
		);
		if ( $this->json_mode() ) {
			$body['response_format'] = array( 'type' => 'json_object' );
		}
		$res = $this->post_json( $this->base_url() . '/chat/completions', $headers, $body );
		if ( is_wp_error( $res ) ) {
			return $res;
		}
		$text = isset( $res['choices'][0]['message']['content'] ) ? $res['choices'][0]['message']['content'] : '';
		if ( ! is_string( $text ) || '' === trim( $text ) ) {
			return new \WP_Error( 'softochain_aib_empty', __( 'The AI service returned an empty answer.', 'softochain-ai-builder' ), array( 'status' => 502 ) );
		}
		return $text;
	}
}
