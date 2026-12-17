<?php
/**
 * Licensing stub. The free build always reports "free".
 *
 * @package SoftoChain\AIBuilder
 */

namespace SoftoChain\AIBuilder;

defined( 'ABSPATH' ) || exit;

/**
 * Licence state; a Pro add-on replaces it through the filter.
 */
class License {

	/**
	 * Current tier: "free" or "pro".
	 *
	 * @return string
	 */
	public static function tier() {
		$tier = apply_filters( 'softochain_aib_license_tier', 'free' );
		return 'pro' === $tier ? 'pro' : 'free';
	}

	/**
	 * Whether Pro features are unlocked.
	 *
	 * @return bool
	 */
	public static function is_pro() {
		return 'pro' === self::tier();
	}
}
