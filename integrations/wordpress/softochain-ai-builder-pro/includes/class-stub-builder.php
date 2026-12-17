<?php
/**
 * Placeholder adapter for builders that are planned but not implemented (Oxygen, Breakdance, Beaver Builder).
 *
 * @package SoftoChain\AIBuilderPro
 */

namespace SoftoChain\AIBuilderPro;

defined( 'ABSPATH' ) || exit;

/**
 * Not implemented.
 */
class Stub_Builder implements \SoftoChain\AIBuilder\Builder_Adapter {

	/**
	 * Always refuses, honestly.
	 *
	 * @param array $page Page.
	 * @param array $plan Plan.
	 * @return \WP_Error
	 */
	public function render_page( array $page, array $plan ) {
		return new \WP_Error( 'softochain_aibp_not_implemented', __( 'This page builder adapter is planned but not implemented yet. Use Gutenberg, Elementor or Bricks.', 'softochain-ai-builder-pro' ), array( 'status' => 501 ) );
	}
}
