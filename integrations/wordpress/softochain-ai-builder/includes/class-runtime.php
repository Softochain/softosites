<?php
/**
 * Long-request helpers: a generation plus a repair call can take longer than the default PHP limit.
 *
 * @package SoftoChain\AIBuilder
 */

namespace SoftoChain\AIBuilder;

defined( 'ABSPATH' ) || exit;

/**
 * Runtime limits.
 */
class Runtime {

	/**
	 * Seconds a generate or build request may run (filter: softochain_aib_time_limit).
	 *
	 * @return int
	 */
	public static function time_limit() {
		return max( 30, (int) apply_filters( 'softochain_aib_time_limit', 600 ) );
	}

	/**
	 * Raise the PHP time and memory limits for a long request and keep going if the browser disconnects.
	 * Never lowers a limit that is already higher (0 = unlimited stays unlimited).
	 *
	 * @return void
	 */
	public static function extend() {
		$want = self::time_limit();
		$cur  = (int) ini_get( 'max_execution_time' );
		if ( 0 !== $cur && $cur < $want && function_exists( 'set_time_limit' ) ) {
			@set_time_limit( $want ); // phpcs:ignore WordPress.PHP.NoSilencedErrors.Discouraged, Squiz.PHP.DiscouragedFunctions.Discouraged -- may be disabled by the host.
		}
		if ( function_exists( 'wp_raise_memory_limit' ) ) {
			wp_raise_memory_limit( 'admin' );
		}
		ignore_user_abort( true );
	}
}
