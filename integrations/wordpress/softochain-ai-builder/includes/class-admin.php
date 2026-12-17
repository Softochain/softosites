<?php
/**
 * Admin UI: wizard, settings, connect-agents, Pro.
 *
 * @package SoftoChain\AIBuilder
 */

namespace SoftoChain\AIBuilder;

defined( 'ABSPATH' ) || exit;

/**
 * Admin screens (rendered as a mount point; assets/admin.js draws the interface through the REST API).
 */
class Admin {

	const SLUG = 'softochain-ai-builder';

	/**
	 * Hooks.
	 *
	 * @return void
	 */
	public static function init() {
		add_action( 'admin_menu', array( __CLASS__, 'menu' ) );
		add_action( 'admin_enqueue_scripts', array( __CLASS__, 'assets' ) );
		add_action( 'admin_init', array( __CLASS__, 'maybe_redirect' ) );
		add_action( 'admin_notices', array( __CLASS__, 'notice' ) );
	}

	/**
	 * Menu.
	 *
	 * @return void
	 */
	public static function menu() {
		add_menu_page( __( 'AI Site Builder', 'softochain-ai-builder' ), __( 'AI Site Builder', 'softochain-ai-builder' ), 'manage_options', self::SLUG, array( __CLASS__, 'render' ), 'dashicons-superhero-alt', 58 );
		foreach ( self::tabs() as $tab => $label ) {
			$slug = 'wizard' === $tab ? self::SLUG : self::SLUG . '-' . $tab;
			add_submenu_page( self::SLUG, $label, $label, 'manage_options', $slug, array( __CLASS__, 'render' ) );
		}
	}

	/**
	 * Tabs.
	 *
	 * @return array
	 */
	public static function tabs() {
		return array(
			'wizard'   => __( 'Build my site', 'softochain-ai-builder' ),
			'settings' => __( 'AI provider', 'softochain-ai-builder' ),
			'history'  => __( 'History & undo', 'softochain-ai-builder' ),
			'connect'  => __( 'Connect AI agent', 'softochain-ai-builder' ),
			'addons'   => __( 'Add-ons', 'softochain-ai-builder' ),
		);
	}

	/**
	 * Current tab from the page slug.
	 *
	 * @return string
	 */
	private static function current_tab() {
		$page = isset( $_GET['page'] ) ? sanitize_key( wp_unslash( $_GET['page'] ) ) : ''; // phpcs:ignore WordPress.Security.NonceVerification.Recommended
		foreach ( array_keys( self::tabs() ) as $tab ) {
			if ( self::SLUG . '-' . $tab === $page ) {
				return $tab;
			}
		}
		return 'wizard';
	}

	/**
	 * Is this one of our screens?
	 *
	 * @return bool
	 */
	private static function is_ours() {
		$page = isset( $_GET['page'] ) ? sanitize_key( wp_unslash( $_GET['page'] ) ) : ''; // phpcs:ignore WordPress.Security.NonceVerification.Recommended
		return 0 === strpos( $page, self::SLUG );
	}

	/**
	 * Redirect once after activation.
	 *
	 * @return void
	 */
	public static function maybe_redirect() {
		if ( get_transient( 'softochain_aib_redirect' ) && current_user_can( 'manage_options' ) && ! wp_doing_ajax() && ! isset( $_GET['activate-multi'] ) ) { // phpcs:ignore WordPress.Security.NonceVerification.Recommended
			delete_transient( 'softochain_aib_redirect' );
			wp_safe_redirect( admin_url( 'admin.php?page=' . self::SLUG ) );
			exit;
		}
	}

	/**
	 * First-run notice (also for mu-plugin installs).
	 *
	 * @return void
	 */
	public static function notice() {
		if ( ! current_user_can( 'manage_options' ) || self::is_ours() || get_option( 'softochain_aib_last_plan' ) ) {
			return;
		}
		$screen = get_current_screen();
		if ( ! $screen || 'dashboard' !== $screen->id ) {
			return;
		}
		printf(
			'<div class="notice notice-info"><p><strong>%s</strong> %s <a href="%s">%s</a></p></div>',
			esc_html__( 'AI Site Builder', 'softochain-ai-builder' ),
			esc_html__( 'can build your whole site with Gutenberg in a few minutes.', 'softochain-ai-builder' ),
			esc_url( admin_url( 'admin.php?page=' . self::SLUG ) ),
			esc_html__( 'Start now', 'softochain-ai-builder' )
		);
	}

	/**
	 * Assets.
	 *
	 * @return void
	 */
	public static function assets() {
		if ( ! self::is_ours() ) {
			return;
		}
		wp_enqueue_style( 'softochain-aib-admin', SOFTOCHAIN_AIB_URL . 'assets/admin.css', array(), SOFTOCHAIN_AIB_VERSION );
		wp_enqueue_script( 'softochain-aib-admin', SOFTOCHAIN_AIB_URL . 'assets/admin.js', array(), SOFTOCHAIN_AIB_VERSION, true );
		wp_localize_script( 'softochain-aib-admin', 'SCAIB', self::js_data() );
	}

	/**
	 * Data for JS, including all UI strings (translatable).
	 *
	 * @return array
	 */
	private static function js_data() {
		return array(
			'root'      => esc_url_raw( rest_url( Rest_Controller::NS . '/' ) ),
			'nonce'     => wp_create_nonce( 'wp_rest' ),
			'tab'       => self::current_tab(),
			'profile'   => esc_url_raw( admin_url( 'profile.php#application-passwords-section' ) ),
			'siteUrl'   => home_url( '/' ),
			'locale'    => determine_locale(),
			'abilities' => function_exists( 'wp_register_ability' ),
			'i18n'      => array(
				'wizardTitle'     => __( 'Build my site with AI', 'softochain-ai-builder' ),
				'wizardIntro'     => __( 'Answer a few questions. The AI proposes a plan, you review and edit it, then the site is built with native Gutenberg blocks.', 'softochain-ai-builder' ),
				'businessName'    => __( 'Business name', 'softochain-ai-builder' ),
				'idea'            => __( 'Describe your business or idea', 'softochain-ai-builder' ),
				'category'        => __( 'Category', 'softochain-ai-builder' ),
				'language'        => __( 'Site language', 'softochain-ai-builder' ),
				'english'         => __( 'English', 'softochain-ai-builder' ),
				'bangla'          => __( 'Bangla (বাংলা)', 'softochain-ai-builder' ),
				'tone'            => __( 'Tone', 'softochain-ai-builder' ),
				'pages'           => __( 'Pages you want', 'softochain-ai-builder' ),
				'pagesHelp'       => __( 'One per line, e.g. Home, About, Services, Contact.', 'softochain-ai-builder' ),
				'generate'        => __( 'Create my plan', 'softochain-ai-builder' ),
				'generating'      => __( 'The AI is planning your site…', 'softochain-ai-builder' ),
				'reviewTitle'     => __( 'Review your site plan', 'softochain-ai-builder' ),
				'reviewHelp'      => __( 'Edit anything below. Nothing is created until you press Build.', 'softochain-ai-builder' ),
				'siteTitle'       => __( 'Site title', 'softochain-ai-builder' ),
				'tagline'         => __( 'Tagline', 'softochain-ai-builder' ),
				'pageLabel'       => __( 'Page', 'softochain-ai-builder' ),
				'sections'        => __( 'sections', 'softochain-ai-builder' ),
				'colors'          => __( 'Colours', 'softochain-ai-builder' ),
				'planJson'        => __( 'Advanced: edit the plan as JSON', 'softochain-ai-builder' ),
				'applyJson'       => __( 'Apply JSON', 'softochain-ai-builder' ),
				'build'           => __( 'Build my site', 'softochain-ai-builder' ),
				'building'        => __( 'Building your pages…', 'softochain-ai-builder' ),
				'back'            => __( 'Back', 'softochain-ai-builder' ),
				'retry'           => __( 'Try again', 'softochain-ai-builder' ),
				'doneTitle'       => __( 'Your site is ready', 'softochain-ai-builder' ),
				'viewSite'        => __( 'View site', 'softochain-ai-builder' ),
				'editHome'        => __( 'Edit home page', 'softochain-ai-builder' ),
				'startOver'       => __( 'Start over', 'softochain-ai-builder' ),
				'usage'           => __( 'AI plans used today', 'softochain-ai-builder' ),
				'unlimited'       => __( 'unlimited', 'softochain-ai-builder' ),
				'settingsTitle'   => __( 'AI provider', 'softochain-ai-builder' ),
				'provider'        => __( 'Provider', 'softochain-ai-builder' ),
				'dailyLimit'      => __( 'Daily plan limit (0 = unlimited)', 'softochain-ai-builder' ),
				'save'            => __( 'Save settings', 'softochain-ai-builder' ),
				'saved'           => __( 'Settings saved.', 'softochain-ai-builder' ),
				'test'            => __( 'Test connection', 'softochain-ai-builder' ),
				'testOk'          => __( 'Connection works.', 'softochain-ai-builder' ),
				'keyStored'       => __( 'A key is stored (ends in', 'softochain-ai-builder' ),
				'keyKeep'         => __( 'Leave empty to keep it.', 'softochain-ai-builder' ),
				'removeKey'       => __( 'Remove stored key', 'softochain-ai-builder' ),
				'apiKey'          => __( 'API key', 'softochain-ai-builder' ),
				'model'           => __( 'Model', 'softochain-ai-builder' ),
				'baseUrl'         => __( 'Base URL', 'softochain-ai-builder' ),
				'endpoint'        => __( 'Endpoint', 'softochain-ai-builder' ),
				'token'           => __( 'Token', 'softochain-ai-builder' ),
				'notConfigured'   => __( 'not configured', 'softochain-ai-builder' ),
				'connectTitle'    => __( 'Connect AI agent', 'softochain-ai-builder' ),
				'connectIntro'    => __( 'Let a local AI agent (Claude, Codex, Cursor, Antigravity or any MCP client) build and manage this site through permission-checked abilities. It connects through the official WordPress MCP Adapter.', 'softochain-ai-builder' ),
				'adapterMissing'  => __( 'not installed', 'softochain-ai-builder' ),
				'adapterInactive' => __( 'installed, not active', 'softochain-ai-builder' ),
				'adapterInstall'  => __( 'Install and activate', 'softochain-ai-builder' ),
				'adapterActivate' => __( 'Activate', 'softochain-ai-builder' ),
				'createPw'        => __( 'Create an Application Password', 'softochain-ai-builder' ),
				'pwOnce'          => __( 'Copy this password now. It is shown only once.', 'softochain-ai-builder' ),
				'revoke'          => __( 'Revoke', 'softochain-ai-builder' ),
				'snippets'        => __( 'Config for your agent', 'softochain-ai-builder' ),
				'testConn'        => __( 'Test connection', 'softochain-ai-builder' ),
				'agNote'          => __( 'There is no public API that lets a WordPress plugin use a Google or Antigravity sign-in as an AI provider, so none is faked. Use a Gemini API key under AI provider, or add this site to Antigravity as an MCP server.', 'softochain-ai-builder' ),
				'historyTitle'    => __( 'History & undo', 'softochain-ai-builder' ),
				'historyIntro'    => __( 'Every change made through this plugin, by the wizard or by an AI agent, is recorded. Undo the last step or restore the site to an earlier version.', 'softochain-ai-builder' ),
				'historyEmpty'    => __( 'Nothing recorded yet.', 'softochain-ai-builder' ),
				'undoLast'        => __( 'Undo last step', 'softochain-ai-builder' ),
				'restoreHere'     => __( 'Restore to this version', 'softochain-ai-builder' ),
				/* translators: %d: number of steps */
				'restoreWill'     => __( 'Restoring will undo %d step(s), newest first:', 'softochain-ai-builder' ),
				'colTime'         => __( 'Time', 'softochain-ai-builder' ),
				'colAction'       => __( 'Action', 'softochain-ai-builder' ),
				'colWho'          => __( 'Who', 'softochain-ai-builder' ),
				'colStatus'       => __( 'Status', 'softochain-ai-builder' ),
				'colChanges'      => __( 'Changes', 'softochain-ai-builder' ),
				'retention'       => __( 'Retention', 'softochain-ai-builder' ),
				'keepSteps'       => __( 'Keep up to this many steps:', 'softochain-ai-builder' ),
				'diskLimit'       => __( 'Disk limit (MB):', 'softochain-ai-builder' ),
				'addonsTitle'     => __( 'Add-ons', 'softochain-ai-builder' ),
				'addonsText'      => __( 'This plugin builds with Gutenberg. Other builders are provided by add-ons through the softochain_aib_builders filter.', 'softochain-ai-builder' ),
				'available'       => __( 'Available', 'softochain-ai-builder' ),
				'error'           => __( 'Something went wrong', 'softochain-ai-builder' ),
				'network'         => __( 'Network error. Check your connection and try again.', 'softochain-ai-builder' ),
				'warnings'        => __( 'Notes', 'softochain-ai-builder' ),
				'copy'            => __( 'Copy', 'softochain-ai-builder' ),
				'copied'          => __( 'Copied', 'softochain-ai-builder' ),
			),
		);
	}

	/**
	 * Render the mount point.
	 *
	 * @return void
	 */
	public static function render() {
		if ( ! current_user_can( 'manage_options' ) ) {
			wp_die( esc_html__( 'You do not have permission to access this page.', 'softochain-ai-builder' ) );
		}
		echo '<div class="wrap softochain-aib"><h1>' . esc_html__( 'AI Site Builder', 'softochain-ai-builder' ) . '</h1>';
		echo '<div id="softochain-aib-app" data-tab="' . esc_attr( self::current_tab() ) . '"><noscript>' . esc_html__( 'JavaScript is required for the AI Site Builder.', 'softochain-ai-builder' ) . '</noscript></div></div>';
	}
}
