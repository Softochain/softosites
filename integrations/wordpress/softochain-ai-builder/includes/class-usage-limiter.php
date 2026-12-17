<?php
/**
 * Daily generation limit.
 *
 * @package SoftoChain\AIBuilder
 */

namespace SoftoChain\AIBuilder;

defined( 'ABSPATH' ) || exit;

/**
 * Counts AI generations per site-local day.
 */
class Usage_Limiter {

	const OPTION = 'softochain_aib_usage';

	/**
	 * Today's key.
	 *
	 * @return string
	 */
	private static function today() {
		return function_exists( 'wp_date' ) ? wp_date( 'Y-m-d' ) : gmdate( 'Y-m-d' );
	}

	/**
	 * Used today.
	 *
	 * @return int
	 */
	public static function used() {
		$data = get_option( self::OPTION, array() );
		return ( is_array( $data ) && isset( $data['day'], $data['count'] ) && self::today() === $data['day'] ) ? (int) $data['count'] : 0;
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
	 * Check the limit (does not consume).
	 *
	 * @return true|\WP_Error
	 */
	public static function check() {
		$limit = Settings::daily_limit();
		if ( 0 !== $limit && self::used() >= $limit ) {
			return new \WP_Error(
				'softochain_aib_limit',
				/* translators: %d: daily limit */
				sprintf( __( 'Daily AI generation limit reached (%d). It resets tomorrow, or raise the limit in AI Site Builder → Settings.', 'softochain-ai-builder' ), $limit ),
				array( 'status' => 429 )
			);
		}
		return true;
	}

	/**
	 * Count one generation.
	 *
	 * @return void
	 */
	public static function consume() {
		update_option(
			self::OPTION,
			array(
				'day'   => self::today(),
				'count' => self::used() + 1,
			),
			false
		);
	}
}
