<?php
/**
 * Plugin Name: SoftoChain AI Builder (one-time activation)
 * Description: Added by SoftoChain hosting on a new WordPress install. Activates SoftoChain AI Builder once WordPress is installed, then deletes itself.
 */
defined( 'ABSPATH' ) || exit;
add_action(
	'init',
	static function () {
		if ( ! function_exists( 'is_blog_installed' ) || ! is_blog_installed() ) {
			return;
		}
		$plugin = 'softochain-ai-builder/softochain-ai-builder.php';
		if ( file_exists( WP_PLUGIN_DIR . '/' . $plugin ) ) {
			require_once ABSPATH . 'wp-admin/includes/plugin.php';
			if ( ! is_plugin_active( $plugin ) ) {
				activate_plugin( $plugin );
			}
		}
		@unlink( __FILE__ );
	},
	1
);
