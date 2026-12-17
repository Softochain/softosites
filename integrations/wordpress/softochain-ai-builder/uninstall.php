<?php
/**
 * Uninstall: removes plugin settings, usage counters and the saved undo history.
 * Pages, posts, products and other content you built are kept.
 *
 * @package SoftoChain\AIBuilder
 */

defined( 'WP_UNINSTALL_PLUGIN' ) || exit;

foreach ( array( 'softochain_aib_settings', 'softochain_aib_usage', 'softochain_aib_version', 'softochain_aib_theme', 'softochain_aib_last_plan', 'softochain_aib_built_at', 'softochain_aib_history_settings', 'softochain_aib_history_token' ) as $softochain_aib_option ) {
	delete_option( $softochain_aib_option );
}
delete_transient( 'softochain_aib_redirect' );

// The history folder holds copies of earlier content for Undo: remove it with the plugin.
$softochain_aib_up   = wp_upload_dir( null, false );
$softochain_aib_base = trailingslashit( $softochain_aib_up['basedir'] ) . 'softochain-ai-builder';
if ( is_dir( $softochain_aib_base ) ) {
	require_once ABSPATH . 'wp-admin/includes/file.php';
	if ( function_exists( 'WP_Filesystem' ) && WP_Filesystem() ) {
		global $wp_filesystem;
		$wp_filesystem->delete( $softochain_aib_base, true );
	}
}
