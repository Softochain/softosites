<?php
/**
 * Plugin Name:       SoftoChain AI Builder Pro
 * Plugin URI:        https://softochain.com/
 * Description:       Pro add-on for SoftoChain AI Builder: Power Mode (PHP, WP-CLI, database and files, always wrapped by snapshots and undo), a plugin generator, and Elementor / Bricks builders.
 * Version:           1.0.0
 * Requires at least: 6.9
 * Requires PHP:      7.4
 * Requires Plugins:  softochain-ai-builder
 * Author:            SoftoChain
 * License:           GPL-2.0-or-later
 * License URI:       https://www.gnu.org/licenses/gpl-2.0.html
 * Text Domain:       softochain-ai-builder-pro
 *
 * @package SoftoChain\AIBuilderPro
 */

defined( 'ABSPATH' ) || exit;

define( 'SOFTOCHAIN_AIBP_VERSION', '1.0.0' );
define( 'SOFTOCHAIN_AIBP_FILE', __FILE__ );
define( 'SOFTOCHAIN_AIBP_DIR', plugin_dir_path( __FILE__ ) );

require_once SOFTOCHAIN_AIBP_DIR . 'includes/autoload.php';

register_activation_hook( __FILE__, array( 'SoftoChain\\AIBuilderPro\\Guard', 'install' ) );

add_action(
	'plugins_loaded',
	static function () {
		if ( ! class_exists( 'SoftoChain\\AIBuilder\\Plugin' ) ) {
			add_action(
				'admin_notices',
				static function () {
					echo '<div class="notice notice-error"><p>' . esc_html__( 'SoftoChain AI Builder Pro needs the free SoftoChain AI Builder plugin to be installed and active.', 'softochain-ai-builder-pro' ) . '</p></div>';
				}
			);
			return;
		}
		SoftoChain\AIBuilderPro\Plugin::boot();
	},
	5
);
