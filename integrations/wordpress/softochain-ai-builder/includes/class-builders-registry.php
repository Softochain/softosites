<?php
/**
 * Page-builder adapter registry. The free plugin supports Gutenberg only;
 * other builders are a Pro extension that registers an adapter through the filter.
 *
 * @package SoftoChain\AIBuilder
 */

namespace SoftoChain\AIBuilder;

defined( 'ABSPATH' ) || exit;

/**
 * Registry of output builders.
 */
class Builders_Registry {

	/**
	 * Builders that the Pro layer is expected to add (shown locked in the UI).
	 *
	 * @return array id => label
	 */
	public static function pro_catalog() {
		return array(
			'elementor' => 'Elementor',
			'bricks'    => 'Bricks',
			'divi'      => 'Divi',
		);
	}

	/**
	 * All builders: id => array( label, available, pro ).
	 * Pro add-ons filter `softochain_aib_builders` and add entries whose 'adapter'
	 * implements Builder_Adapter.
	 *
	 * @return array
	 */
	public static function all() {
		$builders = array(
			'gutenberg' => array(
				'label'     => 'Gutenberg (WordPress blocks)',
				'available' => true,
				'pro'       => false,
				'adapter'   => Block_Builder::class,
			),
		);
		foreach ( self::pro_catalog() as $id => $label ) {
			$builders[ $id ] = array(
				'label'     => $label,
				'available' => false,
				'pro'       => true,
				'adapter'   => null,
			);
		}
		$builders = apply_filters( 'softochain_aib_builders', $builders );
		foreach ( $builders as $id => &$b ) {
			if ( ! empty( $b['pro'] ) && ! License::is_pro() ) {
				$b['available'] = false;
			}
		}
		unset( $b );
		return $builders;
	}

	/**
	 * Is the builder usable right now?
	 *
	 * @param string $id Builder id.
	 * @return bool
	 */
	public static function is_available( $id ) {
		$all = self::all();
		return isset( $all[ $id ] ) && ! empty( $all[ $id ]['available'] );
	}
}
