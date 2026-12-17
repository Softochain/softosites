<?php
/**
 * OpenAI / ChatGPT API (API key).
 *
 * @package SoftoChain\AIBuilder
 */

namespace SoftoChain\AIBuilder\Providers;

defined( 'ABSPATH' ) || exit;

/**
 * OpenAI adapter. Note: a ChatGPT *subscription* login cannot be used here; an OpenAI API key is required.
 */
class Openai_Provider extends Openai_Compatible_Provider {

	/**
	 * Id.
	 *
	 * @return string
	 */
	public function id() {
		return 'openai';
	}

	/**
	 * Label.
	 *
	 * @return string
	 */
	public function label() {
		return __( 'OpenAI / ChatGPT (API key)', 'softochain-ai-builder' );
	}

	/**
	 * Note.
	 *
	 * @return string
	 */
	public function note() {
		return __( 'Needs an OpenAI API key from platform.openai.com. A ChatGPT Plus/Pro subscription login cannot be used: OpenAI does not offer third-party sign-in for it.', 'softochain-ai-builder' );
	}

	/**
	 * Fixed official endpoint.
	 *
	 * @return string
	 */
	protected function base_url() {
		return 'https://api.openai.com/v1';
	}

	/**
	 * JSON mode is supported by OpenAI.
	 *
	 * @return bool
	 */
	protected function json_mode() {
		return true;
	}

	/**
	 * OpenAI always needs a key.
	 *
	 * @return bool
	 */
	protected function allows_keyless() {
		return false;
	}
}
