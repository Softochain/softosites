<?php
/**
 * Pro add-on bootstrap.
 *
 * @package SoftoChain\AIBuilderPro
 */

namespace SoftoChain\AIBuilderPro;

defined( 'ABSPATH' ) || exit;

/**
 * Boot.
 */
class Plugin {

	/**
	 * Start the add-on.
	 *
	 * @return void
	 */
	public static function boot() {
		add_action( 'init', array( __CLASS__, 'load_textdomain' ) );
		Snapshot::init();
		Guard::init();
		Power::init();
		Generator::init();
		add_filter( 'softochain_aib_builders', array( __CLASS__, 'builders' ) );
		add_filter( 'softochain_aib_license_tier', array( __CLASS__, 'tier' ) );
		if ( is_admin() ) {
			Admin::init();
		}
	}

	/**
	 * Text domain.
	 *
	 * @return void
	 */
	public static function load_textdomain() {
		load_plugin_textdomain( 'softochain-ai-builder-pro', false, dirname( plugin_basename( SOFTOCHAIN_AIBP_FILE ) ) . '/languages' );
	}

	/**
	 * A full licence unlocks the free plugin's "pro" tier (trials unlock only the builders they name).
	 *
	 * @param string $tier Tier.
	 * @return string
	 */
	public static function tier( $tier ) {
		return 'pro' === Entitlement::status()['tier'] ? 'pro' : $tier;
	}

	/**
	 * Register builders.
	 *
	 * @param array $builders Builders.
	 * @return array
	 */
	public static function builders( $builders ) {
		$elementor             = defined( 'ELEMENTOR_VERSION' );
		$bricks                = defined( 'BRICKS_VERSION' ) || 'bricks' === get_template();
		$builders['elementor'] = array(
			'label'     => 'Elementor',
			'available' => Entitlement::has( 'elementor' ) && $elementor,
			'pro'       => false,
			'adapter'   => Elementor_Builder::class,
			'note'      => ! $elementor ? 'Elementor is not active.' : ( Entitlement::has( 'elementor' ) ? '' : 'Needs a Pro licence or a hosting trial.' ),
			'tested'    => true,
		);
		$builders['bricks']    = array(
			'label'     => 'Bricks',
			'available' => Entitlement::has( 'bricks' ) && $bricks,
			'pro'       => false,
			'adapter'   => Bricks_Builder::class,
			'note'      => ! $bricks ? 'The Bricks theme is not active.' : ( Entitlement::has( 'bricks' ) ? 'Not tested against a real Bricks install.' : 'Needs a Pro licence or a hosting trial.' ),
			'tested'    => false,
		);
		foreach ( array(
			'oxygen'     => 'Oxygen',
			'breakdance' => 'Breakdance',
			'beaver'     => 'Beaver Builder',
		) as $id => $label ) {
			$builders[ $id ] = array(
				'label'     => $label,
				'available' => false,
				'pro'       => false,
				'adapter'   => Stub_Builder::class,
				'note'      => 'Planned, not implemented.',
				'tested'    => false,
			);
		}
		return $builders;
	}
}
