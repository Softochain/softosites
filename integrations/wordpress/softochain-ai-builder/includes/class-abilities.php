<?php
/**
 * Registers our tools with the WordPress Abilities API (WP 6.9+), so MCP adapters such as the official
 * MCP Adapter or Novamira can offer them to a customer's own AI client. No-op on older WordPress.
 *
 * @package SoftoChain\AIBuilder
 */

namespace SoftoChain\AIBuilder;

defined( 'ABSPATH' ) || exit;

/**
 * Abilities API bridge.
 */
class Abilities {

	const PREFIX = 'softochain-ai-builder/';

	const CATEGORY = 'softochain-ai-builder';

	/**
	 * Hook in.
	 *
	 * @return void
	 */
	public static function init() {
		add_action( 'wp_abilities_api_categories_init', array( __CLASS__, 'register_category' ) );
		add_action( 'wp_abilities_api_init', array( __CLASS__, 'register_abilities' ) );
	}

	/**
	 * Category.
	 *
	 * @return void
	 */
	public static function register_category() {
		if ( function_exists( 'wp_register_ability_category' ) ) {
			wp_register_ability_category(
				self::CATEGORY,
				array(
					'label'       => __( 'SoftoChain AI Builder', 'softochain-ai-builder' ),
					'description' => __( 'Safe, whitelisted site-building actions that use only core Gutenberg blocks.', 'softochain-ai-builder' ),
				)
			);
		}
	}

	/**
	 * Abilities.
	 *
	 * @return void
	 */
	public static function register_abilities() {
		if ( ! function_exists( 'wp_register_ability' ) ) {
			return;
		}
		foreach ( Tools::all() as $name => $tool ) {
			$cap = $tool['cap'];
			wp_register_ability(
				self::PREFIX . $name,
				array(
					'label'               => $tool['label'],
					'description'         => $tool['description'],
					'category'            => self::CATEGORY,
					'input_schema'        => $tool['schema'],
					'output_schema'       => array( 'type' => 'object' ),
					'execute_callback'    => static function ( $input = null ) use ( $name ) {
						return Tools::run( $name, is_array( $input ) ? $input : array() );
					},
					'permission_callback' => static function () use ( $cap ) {
						return current_user_can( $cap );
					},
					'meta'                => array(
						'show_in_rest' => true,
						'mcp'          => array( 'public' => true ),
						'annotations'  => array(
							'readonly'    => ! empty( $tool['readonly'] ),
							'destructive' => ! empty( $tool['destructive'] ),
							'idempotent'  => false,
						),
					),
				)
			);
		}
	}
}
