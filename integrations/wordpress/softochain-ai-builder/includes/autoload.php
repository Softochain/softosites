<?php
/**
 * Tiny PSR-style autoloader: SoftoChain\AIBuilder\Foo_Bar => includes/class-foo-bar.php
 * (interfaces use the interface- prefix, Providers\ live in includes/providers).
 *
 * @package SoftoChain\AIBuilder
 */

defined( 'ABSPATH' ) || exit;

spl_autoload_register(
	static function ( $class ) {
		$prefix = 'SoftoChain\\AIBuilder\\';
		if ( 0 !== strpos( $class, $prefix ) ) {
			return;
		}
		$relative = substr( $class, strlen( $prefix ) );
		$parts    = explode( '\\', $relative );
		$name     = strtolower( str_replace( '_', '-', array_pop( $parts ) ) );
		$dir      = SOFTOCHAIN_AIB_DIR . 'includes/' . ( $parts ? strtolower( implode( '/', $parts ) ) . '/' : '' );
		foreach ( array( 'class-', 'interface-' ) as $kind ) {
			$file = $dir . $kind . $name . '.php';
			if ( is_readable( $file ) ) {
				require_once $file;
				return;
			}
		}
	}
);
