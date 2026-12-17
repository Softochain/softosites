<?php
/**
 * Uninstall: removes plugin settings and usage counters. Pages/posts you built are kept.
 *
 * @package SoftoChain\AIBuilder
 */

defined( 'WP_UNINSTALL_PLUGIN' ) || exit;

foreach ( array( 'softochain_aib_settings', 'softochain_aib_usage', 'softochain_aib_version', 'softochain_aib_theme', 'softochain_aib_last_plan' ) as $softochain_aib_option ) {
	delete_option( $softochain_aib_option );
}
delete_transient( 'softochain_aib_redirect' );
