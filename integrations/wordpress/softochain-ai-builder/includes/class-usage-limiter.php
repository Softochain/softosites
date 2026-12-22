<?php
/**
 * Daily generation limit, per user.
 *
 * @package SoftoChain\AIBuilder
 */

namespace SoftoChain\AIBuilder;

defined( 'ABSPATH' ) || exit;

/**
 * Counts AI generations per user and per site-local day. Each user has one options row per day and a
 * generation takes a slot with a single conditional UPDATE, so two parallel requests cannot both pass
 * the check on the last free slot.
 */
class Usage_Limiter {

	const PREFIX = 'softochain_aib_usage_';

	/**
	 * Today's key.
	 *
	 * @return string
	 */
	private static function today() {
		return function_exists( 'wp_date' ) ? wp_date( 'Y-m-d' ) : gmdate( 'Y-m-d' );
	}

	/**
	 * Option name for one user and day.
	 *
	 * @param int    $user_id User (0 = no user, e.g. WP-CLI without --user).
	 * @param string $day     Y-m-d.
	 * @return string
	 */
	private static function row( $user_id, $day ) {
		return self::PREFIX . (int) $user_id . '_' . $day;
	}

	/**
	 * Current user (0 when none).
	 *
	 * @return int
	 */
	private static function uid() {
		return function_exists( 'get_current_user_id' ) ? (int) get_current_user_id() : 0;
	}

	/**
	 * Used today by a user, read straight from the database (never from the object cache).
	 *
	 * @param int|null $user_id User; null = current user.
	 * @return int
	 */
	public static function used( $user_id = null ) {
		global $wpdb;
		$user_id = null === $user_id ? self::uid() : (int) $user_id;
		$v       = $wpdb->get_var( $wpdb->prepare( "SELECT option_value FROM {$wpdb->options} WHERE option_name = %s", self::row( $user_id, self::today() ) ) ); // phpcs:ignore WordPress.DB.PreparedSQL.InterpolatedNotPrepared, WordPress.DB.DirectDatabaseQuery.DirectQuery, WordPress.DB.DirectDatabaseQuery.NoCaching
		return null === $v ? 0 : max( 0, (int) $v );
	}

	/**
	 * Summary for UI.
	 *
	 * @return array
	 */
	public static function status() {
		$limit = Settings::daily_limit();
		$used  = self::used();
		return array(
			'limit'     => $limit,
			'used'      => $used,
			'remaining' => 0 === $limit ? null : max( 0, $limit - $used ),
			'tier'      => License::tier(),
		);
	}

	/**
	 * The error for a reached limit.
	 *
	 * @param int $limit Limit.
	 * @return \WP_Error
	 */
	private static function limit_error( $limit ) {
		return new \WP_Error(
			'softochain_aib_limit',
			/* translators: %d: daily limit */
			sprintf( __( 'Daily AI generation limit reached (%d). It resets tomorrow, or raise the limit in AI Site Builder → Settings.', 'softochain-ai-builder' ), $limit ),
			array( 'status' => 429 )
		);
	}

	/**
	 * Check the limit without taking a slot.
	 *
	 * @return true|\WP_Error
	 */
	public static function check() {
		$limit = Settings::daily_limit();
		if ( 0 !== $limit && self::used() >= $limit ) {
			return self::limit_error( $limit );
		}
		return true;
	}

	/**
	 * Take one slot atomically. Call before the provider is asked; call release() if that call failed.
	 *
	 * @return true|\WP_Error
	 */
	public static function reserve() {
		$limit = Settings::daily_limit();
		$name  = self::row( self::uid(), self::today() );
		if ( 0 === $limit ) {
			self::bump( $name, 0 );
			return true;
		}
		return self::bump( $name, $limit ) ? true : self::limit_error( $limit );
	}

	/**
	 * Give a slot back (the provider call failed, so nothing was generated).
	 *
	 * @return void
	 */
	public static function release() {
		global $wpdb;
		$name = self::row( self::uid(), self::today() );
		$wpdb->query( $wpdb->prepare( "UPDATE {$wpdb->options} SET option_value = option_value - 1 WHERE option_name = %s AND (option_value + 0) > 0", $name ) ); // phpcs:ignore WordPress.DB.PreparedSQL.InterpolatedNotPrepared, WordPress.DB.DirectDatabaseQuery.DirectQuery, WordPress.DB.DirectDatabaseQuery.NoCaching
		self::forget( $name );
	}

	/**
	 * Count one generation (kept for add-ons that call it after the fact). Not limited: use reserve() to enforce.
	 *
	 * @return void
	 */
	public static function consume() {
		self::bump( self::row( self::uid(), self::today() ), 0 );
	}

	/**
	 * Add one to a counter row, creating it first. With a cap the increment happens only below the cap.
	 *
	 * @param string $name Option name.
	 * @param int    $cap  Cap (0 = none).
	 * @return bool True when the slot was taken.
	 */
	private static function bump( $name, $cap ) {
		global $wpdb;
		// add_option is a single INSERT guarded by the unique option_name; a lost race simply means the row exists.
		$wpdb->query( $wpdb->prepare( "INSERT INTO {$wpdb->options} (option_name, option_value, autoload) SELECT %s, '0', 'no' WHERE NOT EXISTS (SELECT 1 FROM (SELECT option_id FROM {$wpdb->options} WHERE option_name = %s) AS t)", $name, $name ) ); // phpcs:ignore WordPress.DB.PreparedSQL.InterpolatedNotPrepared, WordPress.DB.DirectDatabaseQuery.DirectQuery, WordPress.DB.DirectDatabaseQuery.NoCaching
		if ( $cap > 0 ) {
			$n = $wpdb->query( $wpdb->prepare( "UPDATE {$wpdb->options} SET option_value = option_value + 1 WHERE option_name = %s AND (option_value + 0) < %d", $name, $cap ) ); // phpcs:ignore WordPress.DB.PreparedSQL.InterpolatedNotPrepared, WordPress.DB.DirectDatabaseQuery.DirectQuery, WordPress.DB.DirectDatabaseQuery.NoCaching
		} else {
			$n = $wpdb->query( $wpdb->prepare( "UPDATE {$wpdb->options} SET option_value = option_value + 1 WHERE option_name = %s", $name ) ); // phpcs:ignore WordPress.DB.PreparedSQL.InterpolatedNotPrepared, WordPress.DB.DirectDatabaseQuery.DirectQuery, WordPress.DB.DirectDatabaseQuery.NoCaching
		}
		self::forget( $name );
		self::prune_old();
		return (int) $n > 0;
	}

	/**
	 * Delete every counter row (uninstall, tests).
	 *
	 * @return void
	 */
	public static function clear_all() {
		global $wpdb;
		$rows = $wpdb->get_col( $wpdb->prepare( "SELECT option_name FROM {$wpdb->options} WHERE option_name LIKE %s", $wpdb->esc_like( self::PREFIX ) . '%' ) ); // phpcs:ignore WordPress.DB.PreparedSQL.InterpolatedNotPrepared, WordPress.DB.DirectDatabaseQuery.DirectQuery, WordPress.DB.DirectDatabaseQuery.NoCaching
		foreach ( (array) $rows as $row ) {
			delete_option( $row );
		}
	}

	/**
	 * Drop WordPress's cached copy of a row.
	 *
	 * @param string $name Option name.
	 * @return void
	 */
	private static function forget( $name ) {
		wp_cache_delete( $name, 'options' );
		wp_cache_delete( 'notoptions', 'options' );
		wp_cache_delete( 'alloptions', 'options' );
	}

	/**
	 * Delete counter rows older than two days (at most once an hour).
	 *
	 * @return void
	 */
	private static function prune_old() {
		global $wpdb;
		if ( get_transient( 'softochain_aib_usage_pruned' ) ) {
			return;
		}
		set_transient( 'softochain_aib_usage_pruned', 1, HOUR_IN_SECONDS );
		$keep = array( self::today(), gmdate( 'Y-m-d', time() - DAY_IN_SECONDS ), gmdate( 'Y-m-d', time() + DAY_IN_SECONDS ) );
		$rows = $wpdb->get_col( $wpdb->prepare( "SELECT option_name FROM {$wpdb->options} WHERE option_name LIKE %s", $wpdb->esc_like( self::PREFIX ) . '%' ) ); // phpcs:ignore WordPress.DB.PreparedSQL.InterpolatedNotPrepared, WordPress.DB.DirectDatabaseQuery.DirectQuery, WordPress.DB.DirectDatabaseQuery.NoCaching
		foreach ( (array) $rows as $row ) {
			$day = substr( (string) $row, -10 );
			if ( ! in_array( $day, $keep, true ) ) {
				delete_option( $row );
			}
		}
	}
}
