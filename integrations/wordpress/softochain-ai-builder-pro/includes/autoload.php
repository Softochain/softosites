<?php
/**
 * Autoloader for SoftoChain\AIBuilderPro classes (class-foo-bar.php).
 *
 * @package SoftoChain\AIBuilderPro
 */

defined( 'ABSPATH' ) || exit;

spl_autoload_register(
	static function ( $class ) {
		$prefix = 'SoftoChain\\AIBuilderPro\\';
		if ( 0 !== strpos( $class, $prefix ) ) {
			return;
		}
		$name = strtolower( str_replace( '_', '-', substr( $class, strlen( $prefix ) ) ) );
		$file = SOFTOCHAIN_AIBP_DIR . 'includes/class-' . $name . '.php';
		if ( is_readable( $file ) ) {
			require_once $file;
		}
	}
);
