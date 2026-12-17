<?php
/**
 * AI provider adapter contract.
 *
 * @package SoftoChain\AIBuilder
 */

namespace SoftoChain\AIBuilder;

defined( 'ABSPATH' ) || exit;

interface Provider {

	/**
	 * Stable id, e.g. "openai".
	 *
	 * @return string
	 */
	public function id();

	/**
	 * Human label.
	 *
	 * @return string
	 */
	public function label();

	/**
	 * Honest status note shown in settings (what works, what does not).
	 *
	 * @return string
	 */
	public function note();

	/**
	 * Whether credentials / settings are present.
	 *
	 * @return bool
	 */
	public function is_configured();

	/**
	 * Run a completion. Must return the model's raw text, or WP_Error.
	 *
	 * @param string $system System prompt.
	 * @param string $user   User prompt.
	 * @return string|\WP_Error
	 */
	public function generate( $system, $user );
}
