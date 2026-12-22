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
		return __( 'Works with any server that implements POST {base URL}/chat/completions (OpenRouter, Groq, Together, Ollama, LM Studio, vLLM, your own gateway). A model server on this machine (localhost) is blocked by WordPress unless an administrator opts in with the softochain_aib_allow_local_endpoint filter.', 'softochain-ai-builder' );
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
	 * Is the base URL a loopback host (Ollama, LM Studio on the same server)?
	 *
	 * @return bool
	 */
	protected function is_loopback() {
		$host = strtolower( trim( (string) wp_parse_url( $this->base_url(), PHP_URL_HOST ), '[]' ) );
		return in_array( $host, array( 'localhost', '127.0.0.1', '::1' ), true );
	}

	/**
	 * Loopback model servers are reachable only after an explicit admin opt-in, because WordPress blocks
	 * private addresses for outgoing requests (SSRF protection). Opt in with:
	 * add_filter( 'softochain_aib_allow_local_endpoint', '__return_true' );
	 *
	 * @return bool
	 */
	protected function allows_local() {
		return $this->is_loopback() && (bool) apply_filters( 'softochain_aib_allow_local_endpoint', false, $this->id() );
	}

	/**
	 * Local servers (Ollama etc.) may run without a key, once allowed.
	 *
	 * @return bool
	 */
	protected function allows_keyless() {
		return $this->allows_local();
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
