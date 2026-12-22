<?php
/**
 * Uninstall: removes the safety guard, the licence and Power Mode settings.
 * Generated plugins and their history are kept in wp-content/softochain-generated so nothing is lost silently.
 *
 * @package SoftoChain\AIBuilderPro
 */

defined( 'WP_UNINSTALL_PLUGIN' ) || exit;

delete_option( 'softochain_aibp_licence' );
delete_option( 'softochain_aibp_power' );
delete_option( 'softochain_aibp_power_audit' );
delete_option( 'softochain_aibp_recovery_key' );
if ( defined( 'WPMU_PLUGIN_DIR' ) && is_file( WPMU_PLUGIN_DIR . '/0-softochain-aib-guard.php' ) ) {
	wp_delete_file( WPMU_PLUGIN_DIR . '/0-softochain-aib-guard.php' );
}
