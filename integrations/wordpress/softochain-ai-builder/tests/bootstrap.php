<?php
/**
 * Test bootstrap: loads a real WordPress install (set SCAIB_WP_LOAD to its wp-load.php) with the plugin active.
 * These tests run against that site's database, so use a disposable development site, never production.
 */
require_once dirname( __DIR__ ) . '/vendor/autoload.php';
$wp_load = getenv( 'SCAIB_WP_LOAD' ) ? getenv( 'SCAIB_WP_LOAD' ) : 'K:/wp-test/wordpress/wp-load.php';
if ( ! is_readable( $wp_load ) ) {
	fwrite( STDERR, "Set SCAIB_WP_LOAD to a disposable WordPress wp-load.php\n" );
	exit( 1 );
}
define( 'WP_USE_THEMES', false );
require_once $wp_load;
if ( ! class_exists( 'SoftoChain\\AIBuilder\\Plugin' ) ) {
	fwrite( STDERR, "Activate softochain-ai-builder on the test site first.\n" );
	exit( 1 );
}
