<?php
/**
 * Uninstall: removes plugin settings, usage counters and the saved undo history.
 * Pages, posts, products and other content you built are kept.
 *
 * @package SoftoChain\AIBuilder
 */

defined( 'WP_UNINSTALL_PLUGIN' ) || exit;

foreach ( array( 'softochain_aib_settings', 'softochain_aib_usage', 'softochain_aib_version', 'softochain_aib_theme', 'softochain_aib_last_plan', 'softochain_aib_built_at', 'softochain_aib_history_settings', 'softochain_aib_history_token', 'softochain_aib_agent_app_passwords' ) as $softochain_aib_option ) {
	delete_option( $softochain_aib_option );
}
delete_transient( 'softochain_aib_redirect' );
global $wpdb;
$wpdb->query( $wpdb->prepare( "DELETE FROM {$wpdb->options} WHERE option_name LIKE %s", $wpdb->esc_like( 'softochain_aib_usage_' ) . '%' ) ); // phpcs:ignore WordPress.DB.DirectDatabaseQuery

// The history folders hold copies of earlier content (and database snapshots) for Undo: remove them with the plugin.
// Only folders the plugin itself names are deleted: the old uploads folder, the random-suffix uploads folder and
// the private store recorded in the storage option.
$softochain_aib_up      = wp_upload_dir( null, false );
$softochain_aib_dirs    = array( trailingslashit( $softochain_aib_up['basedir'] ) . 'softochain-ai-builder' );
$softochain_aib_suffix  = get_option( 'softochain_aib_history_suffix' );
if ( is_string( $softochain_aib_suffix ) && preg_match( '/^[a-z0-9]{8,64}$/', $softochain_aib_suffix ) ) {
	$softochain_aib_dirs[] = trailingslashit( $softochain_aib_up['basedir'] ) . 'softochain-ai-builder-' . $softochain_aib_suffix;
}
$softochain_aib_storage = get_option( 'softochain_aib_history_storage' );
if ( is_array( $softochain_aib_storage ) && ! empty( $softochain_aib_storage['base'] ) && is_string( $softochain_aib_storage['base'] ) ) {
	$softochain_aib_store = rtrim( str_replace( '\\', '/', $softochain_aib_storage['base'] ), '/' );
	if ( '/softochain-ai-builder/history' === substr( $softochain_aib_store, -strlen( '/softochain-ai-builder/history' ) ) && false === strpos( $softochain_aib_store, '..' ) ) {
		$softochain_aib_dirs[] = dirname( $softochain_aib_store );
	}
}
foreach ( array( 'softochain_aib_history_storage', 'softochain_aib_history_suffix', 'softochain_aib_history_format' ) as $softochain_aib_option ) {
	delete_option( $softochain_aib_option );
}
require_once ABSPATH . 'wp-admin/includes/file.php';
if ( function_exists( 'WP_Filesystem' ) && WP_Filesystem() ) {
	global $wp_filesystem;
	foreach ( array_unique( $softochain_aib_dirs ) as $softochain_aib_dir ) {
		if ( is_dir( $softochain_aib_dir ) ) {
			$wp_filesystem->delete( $softochain_aib_dir, true );
		}
	}
}
