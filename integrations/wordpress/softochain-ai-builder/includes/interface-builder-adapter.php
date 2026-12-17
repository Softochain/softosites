<?php
/**
 * Contract for an output builder adapter (Gutenberg here, others in Pro).
 *
 * @package SoftoChain\AIBuilder
 */

namespace SoftoChain\AIBuilder;

defined( 'ABSPATH' ) || exit;

interface Builder_Adapter {

	/**
	 * Convert a validated site-plan page into stored post_content for this builder.
	 *
	 * @param array $page Normalised plan page.
	 * @param array $plan Whole normalised plan.
	 * @return string
	 */
	public function render_page( array $page, array $plan );
}
