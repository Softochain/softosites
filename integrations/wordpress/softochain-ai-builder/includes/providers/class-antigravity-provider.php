<?php
/**
 * Slot for "Google Antigravity / Google sign-in" style providers.
 *
 * @package SoftoChain\AIBuilder
 */

namespace SoftoChain\AIBuilder\Providers;

defined( 'ABSPATH' ) || exit;

/**
 * Honest placeholder. As of 2026-12 Google Antigravity is an agentic IDE; it has no public HTTP API that a
 * WordPress plugin can call with a user's Antigravity / Google-account sign-in, and consumer subscription
 * logins (Google AI, ChatGPT, Claude.ai) are not licensed for use by third-party plugins. This adapter
 * therefore does NOT pretend to work. It exists as the registered slot: when Google (or any vendor) ships an
 * official OAuth/API for it, implement generate() here, or register your own adapter through the
 * `softochain_aib_providers` filter. Today the working routes are: (a) a Gemini API key, (b) your own
 * MCP client (Antigravity, Claude, Codex...) connected to this site through the MCP endpoint or Novamira.
 */
class Antigravity_Provider extends Abstract_Provider {

	/**
	 * Id.
	 *
	 * @return string
	 */
	public function id() {
		return 'antigravity';
	}

	/**
	 * Label.
	 *
	 * @return string
	 */
	public function label() {
		return __( 'Google Antigravity / Google sign-in (not available)', 'softochain-ai-builder' );
	}

	/**
	 * Note.
	 *
	 * @return string
	 */
	public function note() {
		return __( 'Not available: there is no official public API that lets a WordPress plugin use an Antigravity or Google-account sign-in. Use a Gemini API key instead, or connect Antigravity as an MCP client to this site (see the Connect AI agents tab).', 'softochain-ai-builder' );
	}

	/**
	 * Never configured.
	 *
	 * @return bool
	 */
	public function is_configured() {
		return false;
	}

	/**
	 * Always an honest error.
	 *
	 * @param string $system System prompt.
	 * @param string $user   User prompt.
	 * @return \WP_Error
	 */
	public function generate( $system, $user ) {
		return new \WP_Error( 'softochain_aib_not_supported', $this->note(), array( 'status' => 501 ) );
	}
}
