<?php
/**
 * Plugin bootstrap. Works as a normal plugin and as a must-use / host-preinstalled plugin.
 *
 * @package SoftoChain\AIBuilder
 */

namespace SoftoChain\AIBuilder;

defined( 'ABSPATH' ) || exit;

/**
 * Main class.
 */
class Plugin {

	/**
	 * Instance.
	 *
	 * @var Plugin|null
	 */
	private static $instance = null;

	/**
	 * Singleton.
	 *
	 * @return Plugin
	 */
	public static function instance() {
		if ( null === self::$instance ) {
			self::$instance = new self();
		}
		return self::$instance;
	}

	/**
	 * Hook everything.
	 *
	 * @return void
	 */
	public function boot() {
		add_action( 'init', array( $this, 'load_textdomain' ) );
		add_action( 'init', array( $this, 'maybe_upgrade' ), 20 );
		add_action( 'rest_api_init', array( Rest_Controller::class, 'register' ) );
		Jobs::init();
		add_action( 'wp_enqueue_scripts', array( Theme_Styles::class, 'print_fallback_css' ), 20 );
		add_action( 'enqueue_block_editor_assets', array( Theme_Styles::class, 'print_fallback_css' ), 20 );
		add_filter( 'rest_pre_dispatch', array( $this, 'no_cache_headers' ), 10, 3 );
		History::init();
		History_Tools::init();
		Woo_Tools::init();
		Mcp_Adapter::init();
		Abilities::init();
		if ( is_admin() ) {
			Admin::init();
		}
	}

	/**
	 * Text domain. Normal installs get translations from WordPress.org automatically (WordPress 4.6+
	 * loads them just in time), so nothing is needed there. Only host-preinstalled copies outside
	 * wp-content/plugins (mu-plugins) load the .mo files bundled in their own languages folder.
	 *
	 * @return void
	 */
	public function load_textdomain() {
		$plugins_dir = wp_normalize_path( WP_PLUGIN_DIR );
		if ( 0 === strpos( wp_normalize_path( SOFTOCHAIN_AIB_FILE ), trailingslashit( $plugins_dir ) ) ) {
			return;
		}
		if ( ! is_textdomain_loaded( 'softochain-ai-builder' ) ) {
			$locale = determine_locale();
			$mo     = SOFTOCHAIN_AIB_DIR . 'languages/softochain-ai-builder-' . $locale . '.mo';
			if ( is_readable( $mo ) ) {
				load_textdomain( 'softochain-ai-builder', $mo );
			}
		}
	}

	/**
	 * Records the version (also covers mu-plugin installs, which have no activation hook).
	 *
	 * @return void
	 */
	public function maybe_upgrade() {
		if ( get_option( 'softochain_aib_version' ) !== SOFTOCHAIN_AIB_VERSION ) {
			update_option( 'softochain_aib_version', SOFTOCHAIN_AIB_VERSION, false );
		}
	}

	/**
	 * Keep our REST answers out of caches.
	 *
	 * @param mixed            $result  Result.
	 * @param \WP_REST_Server  $server  Server.
	 * @param \WP_REST_Request $request Request.
	 * @return mixed
	 */
	public function no_cache_headers( $result, $server, $request ) {
		if ( 0 === strpos( $request->get_route(), '/' . Rest_Controller::NS ) ) {
			nocache_headers();
		}
		return $result;
	}

	/**
	 * Activation.
	 *
	 * @return void
	 */
	public static function activate() {
		if ( false === get_option( Settings::OPTION, false ) ) {
			add_option( Settings::OPTION, Settings::defaults(), '', false );
		}
		update_option( 'softochain_aib_version', SOFTOCHAIN_AIB_VERSION, false );
	}
}
