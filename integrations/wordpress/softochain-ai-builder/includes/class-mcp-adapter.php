<?php
/**
 * Integration with the official WordPress MCP Adapter (github.com/WordPress/mcp-adapter).
 *
 * The adapter is a separate plugin; it is not bundled here. This class registers a dedicated MCP
 * server that exposes our abilities as direct tools, detects the adapter, offers install/activate,
 * manages Application Passwords for AI agents and builds ready-to-paste client configs.
 *
 * @package SoftoChain\AIBuilder
 */

namespace SoftoChain\AIBuilder;

defined( 'ABSPATH' ) || exit;

/**
 * MCP Adapter bridge.
 */
class Mcp_Adapter {

	const PLUGIN_FILE = 'mcp-adapter/mcp-adapter.php';
	const SERVER_ID   = 'softochain-ai-builder';
	const AP_PREFIX   = 'SoftoChain AI agent';

	/**
	 * Hooks.
	 *
	 * @return void
	 */
	public static function init() {
		add_action( 'mcp_adapter_init', array( __CLASS__, 'register_server' ) );
		if ( is_admin() ) {
			add_action( 'admin_notices', array( __CLASS__, 'notice' ) );
		}
	}

	/**
	 * Is the adapter plugin loaded?
	 *
	 * @return bool
	 */
	public static function is_active() {
		return class_exists( '\WP\MCP\Core\McpAdapter' );
	}

	/**
	 * Is the adapter installed (active or not)?
	 *
	 * @return bool
	 */
	public static function is_installed() {
		return self::is_active() || file_exists( WP_PLUGIN_DIR . '/' . self::PLUGIN_FILE );
	}

	/**
	 * Creates our dedicated server whose tools are our abilities.
	 *
	 * @param object $adapter The McpAdapter instance.
	 * @return void
	 */
	public static function register_server( $adapter ) {
		if ( ! is_object( $adapter ) || ! method_exists( $adapter, 'create_server' ) ) {
			return;
		}
		$tools = array();
		foreach ( array_keys( Tools::all() ) as $name ) {
			$tools[] = Abilities::PREFIX . $name;
		}
		$res = $adapter->create_server(
			self::SERVER_ID,
			'softochain-mcp',
			'server',
			'SoftoChain AI Builder',
			'Build and manage this WordPress site with Gutenberg blocks and WooCommerce.',
			SOFTOCHAIN_AIB_VERSION,
			array( '\WP\MCP\Transport\HttpTransport' ),
			'\WP\MCP\Infrastructure\ErrorHandling\ErrorLogMcpErrorHandler',
			'\WP\MCP\Infrastructure\Observability\NullMcpObservabilityHandler',
			apply_filters( 'softochain_aib_mcp_server_tools', $tools )
		);
		unset( $res );
	}

	/**
	 * Adapter status for the admin screen.
	 *
	 * @return array
	 */
	public static function status() {
		$user = wp_get_current_user();
		return array(
			'installed'     => self::is_installed(),
			'active'        => self::is_active(),
			'abilities_api' => function_exists( 'wp_register_ability' ),
			'wp_version'    => get_bloginfo( 'version' ),
			'php_version'   => PHP_VERSION,
			'site_url'      => home_url( '/' ),
			'login'         => $user->user_login,
			'endpoints'     => array(
				'direct'  => rest_url( 'softochain-mcp/server' ),
				'default' => rest_url( 'mcp/mcp-adapter-default-server' ),
			),
			'server_id'     => self::SERVER_ID,
			'abilities'     => count( Tools::all() ),
			'passwords'     => self::list_passwords(),
			'wp_cli_path'   => ABSPATH,
		);
	}

	/**
	 * Install the adapter from WordPress.org (or a filtered zip URL), then activate.
	 *
	 * @return array|\WP_Error
	 */
	public static function install() {
		if ( ! current_user_can( 'install_plugins' ) ) {
			return new \WP_Error( 'softochain_aib_forbidden', __( 'You are not allowed to install plugins.', 'softochain-ai-builder' ), array( 'status' => 403 ) );
		}
		require_once ABSPATH . 'wp-admin/includes/plugin.php';
		if ( ! self::is_installed() ) {
			require_once ABSPATH . 'wp-admin/includes/file.php';
			require_once ABSPATH . 'wp-admin/includes/misc.php';
			require_once ABSPATH . 'wp-admin/includes/class-wp-upgrader.php';
			require_once ABSPATH . 'wp-admin/includes/plugin-install.php';
			$zip = apply_filters( 'softochain_aib_adapter_zip_url', '' );
			if ( ! $zip ) {
				$info = plugins_api( 'plugin_information', array( 'slug' => 'mcp-adapter' ) );
				if ( is_wp_error( $info ) || empty( $info->download_link ) ) {
					return new \WP_Error(
						'softochain_aib_adapter_not_on_wporg',
						__( 'The MCP Adapter is not available from WordPress.org yet. Download the zip from github.com/WordPress/mcp-adapter/releases and upload it in Plugins → Add New.', 'softochain-ai-builder' ),
						array( 'status' => 404 )
					);
				}
				$zip = $info->download_link;
			}
			$upgrader = new \Plugin_Upgrader( new \WP_Ajax_Upgrader_Skin() );
			$res      = $upgrader->install( $zip );
			if ( is_wp_error( $res ) || ! $res ) {
				return new \WP_Error( 'softochain_aib_adapter_install_failed', __( 'The MCP Adapter could not be installed.', 'softochain-ai-builder' ), array( 'status' => 500 ) );
			}
		}
		if ( ! self::is_active() && current_user_can( 'activate_plugins' ) ) {
			$act = activate_plugin( self::PLUGIN_FILE );
			if ( is_wp_error( $act ) ) {
				return $act;
			}
		}
		return array( 'installed' => true );
	}

	/**
	 * Admin notice when the adapter is missing.
	 *
	 * @return void
	 */
	public static function notice() {
		$screen = function_exists( 'get_current_screen' ) ? get_current_screen() : null;
		if ( self::is_active() || ! current_user_can( 'manage_options' ) || ! $screen || false === strpos( (string) $screen->id, 'softochain-ai-builder' ) ) {
			return;
		}
		$url = admin_url( 'admin.php?page=softochain-ai-builder-connect' );
		echo '<div class="notice notice-info"><p>' . wp_kses(
			sprintf(
				/* translators: %s: link to the Connect screen */
				__( 'To let an AI agent such as Claude, Codex, Cursor or Antigravity use this site, install the official WordPress MCP Adapter. <a href="%s">Open Connect AI agent</a>.', 'softochain-ai-builder' ),
				esc_url( $url )
			),
			array( 'a' => array( 'href' => array() ) )
		) . '</p></div>';
	}

	/**
	 * Application Passwords created for AI agents by this plugin.
	 *
	 * @return array
	 */
	public static function list_passwords() {
		if ( ! class_exists( 'WP_Application_Passwords' ) ) {
			return array();
		}
		$out = array();
		foreach ( \WP_Application_Passwords::get_user_application_passwords( get_current_user_id() ) as $p ) {
			if ( 0 === strpos( $p['name'], self::AP_PREFIX ) ) {
				$out[] = array(
					'uuid'      => $p['uuid'],
					'name'      => $p['name'],
					'created'   => (int) $p['created'],
					'last_used' => $p['last_used'] ? (int) $p['last_used'] : null,
				);
			}
		}
		return $out;
	}

	/**
	 * Create an Application Password for an AI agent. The secret is returned once.
	 *
	 * @param string $label Agent label.
	 * @return array|\WP_Error
	 */
	public static function create_password( $label ) {
		if ( ! wp_is_application_passwords_available_for_user( get_current_user_id() ) ) {
			return new \WP_Error( 'softochain_aib_app_passwords_unavailable', __( 'Application Passwords are not available (they need HTTPS, or a local environment).', 'softochain-ai-builder' ), array( 'status' => 400 ) );
		}
		$label = trim( sanitize_text_field( $label ) );
		$res   = \WP_Application_Passwords::create_new_application_password(
			get_current_user_id(),
			array( 'name' => self::AP_PREFIX . ( $label ? ': ' . mb_substr( $label, 0, 40 ) : '' ) )
		);
		if ( is_wp_error( $res ) ) {
			return $res;
		}
		return array(
			'password' => $res[0],
			'uuid'     => $res[1]['uuid'],
			'login'    => wp_get_current_user()->user_login,
		);
	}

	/**
	 * Revoke one of our Application Passwords.
	 *
	 * @param string $uuid UUID.
	 * @return bool|\WP_Error
	 */
	public static function revoke_password( $uuid ) {
		foreach ( self::list_passwords() as $p ) {
			if ( $p['uuid'] === $uuid ) {
				return \WP_Application_Passwords::delete_application_password( get_current_user_id(), $uuid );
			}
		}
		return new \WP_Error( 'softochain_aib_unknown_password', __( 'That password was not created by this plugin.', 'softochain-ai-builder' ), array( 'status' => 404 ) );
	}

	/**
	 * Check that the setup would work (server-side; no secret needed).
	 *
	 * @return array
	 */
	public static function test() {
		$checks   = array();
		$checks[] = array(
			'name' => 'Abilities API (WordPress 6.9+)',
			'ok'   => function_exists( 'wp_register_ability' ),
		);
		$checks[] = array(
			'name' => 'MCP Adapter active',
			'ok'   => self::is_active(),
		);
		$routes   = rest_get_server()->get_routes();
		$checks[] = array(
			'name' => 'Direct server route ' . self::SERVER_ID,
			'ok'   => isset( $routes['/softochain-mcp/server'] ),
		);
		$checks[] = array(
			'name' => 'Default adapter route',
			'ok'   => isset( $routes['/mcp/mcp-adapter-default-server'] ),
		);
		$have     = 0;
		if ( function_exists( 'wp_get_abilities' ) ) {
			foreach ( wp_get_abilities() as $a ) {
				if ( 0 === strpos( $a->get_name(), Abilities::PREFIX ) ) {
					++$have;
				}
			}
		}
		$checks[] = array(
			'name' => sprintf( 'Abilities registered: %d of %d', $have, count( Tools::all() ) ),
			'ok'   => count( Tools::all() ) === $have,
		);
		$checks[] = array(
			'name' => 'Application Passwords available',
			'ok'   => wp_is_application_passwords_available_for_user( get_current_user_id() ),
		);
		$ok       = true;
		foreach ( $checks as $c ) {
			$ok = $ok && $c['ok'];
		}
		return array(
			'ok'     => $ok,
			'checks' => $checks,
		);
	}
}
