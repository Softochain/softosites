<?php
/**
 * REST API: /wp-json/softochain-ai-builder/v1/...
 *
 * Every route requires a logged-in user with the needed capability (cookie + X-WP-Nonce, or an
 * Application Password). Secrets are never returned.
 *
 * @package SoftoChain\AIBuilder
 */

namespace SoftoChain\AIBuilder;

defined( 'ABSPATH' ) || exit;

/**
 * REST routes.
 */
class Rest_Controller {

	const NS = 'softochain-ai-builder/v1';

	/**
	 * Register routes.
	 *
	 * @return void
	 */
	public static function register() {
		$admin = array( __CLASS__, 'can_manage' );
		$r     = static function ( $route, $methods, $cb, $perm ) {
			register_rest_route(
				self::NS,
				$route,
				array(
					'methods'             => $methods,
					'callback'            => $cb,
					'permission_callback' => $perm,
				)
			);
		};
		$r( '/settings', \WP_REST_Server::READABLE, array( __CLASS__, 'get_settings' ), $admin );
		$r( '/settings', \WP_REST_Server::CREATABLE, array( __CLASS__, 'save_settings' ), $admin );
		$r( '/providers', \WP_REST_Server::READABLE, array( __CLASS__, 'providers' ), $admin );
		$r( '/providers/test', \WP_REST_Server::CREATABLE, array( __CLASS__, 'test_provider' ), $admin );
		$r( '/plan/generate', \WP_REST_Server::CREATABLE, array( __CLASS__, 'generate' ), $admin );
		$r( '/plan/validate', \WP_REST_Server::CREATABLE, array( __CLASS__, 'validate' ), $admin );
		$r( '/site/build', \WP_REST_Server::CREATABLE, array( __CLASS__, 'build' ), $admin );
		$r( '/jobs', \WP_REST_Server::CREATABLE, array( __CLASS__, 'job_create' ), $admin );
		$r( '/jobs/(?P<id>[a-z0-9]{16})', \WP_REST_Server::READABLE, array( __CLASS__, 'job_get' ), $admin );
		$r( '/usage', \WP_REST_Server::READABLE, array( __CLASS__, 'usage' ), $admin );
		$r( '/history', \WP_REST_Server::READABLE, array( __CLASS__, 'history' ), $admin );
		$r( '/history/preview', \WP_REST_Server::READABLE, array( __CLASS__, 'history_preview' ), $admin );
		$r( '/history/undo', \WP_REST_Server::CREATABLE, array( __CLASS__, 'history_undo' ), $admin );
		$r( '/history/restore', \WP_REST_Server::CREATABLE, array( __CLASS__, 'history_restore' ), $admin );
		$r( '/history/settings', \WP_REST_Server::ALLMETHODS, array( __CLASS__, 'history_settings' ), $admin );
		$r( '/connect', \WP_REST_Server::READABLE, array( __CLASS__, 'connect' ), $admin );
		$r( '/connect/install', \WP_REST_Server::CREATABLE, array( __CLASS__, 'connect_install' ), $admin );
		$r( '/connect/password', \WP_REST_Server::ALLMETHODS, array( __CLASS__, 'connect_password' ), $admin );
		$r( '/connect/test', \WP_REST_Server::CREATABLE, array( __CLASS__, 'connect_test' ), $admin );
	}

	/**
	 * Admin permission.
	 *
	 * @return bool
	 */
	public static function can_manage() {
		return current_user_can( 'manage_options' );
	}

	/**
	 * Settings (secrets masked).
	 *
	 * @return \WP_REST_Response
	 */
	public static function get_settings() {
		return rest_ensure_response( Settings::public_view() );
	}

	/**
	 * Save settings.
	 *
	 * @param \WP_REST_Request $req Request.
	 * @return \WP_REST_Response|\WP_Error
	 */
	public static function save_settings( \WP_REST_Request $req ) {
		$body = $req->get_json_params();
		$res  = Settings::update( is_array( $body ) ? $body : array() );
		if ( is_wp_error( $res ) ) {
			return $res;
		}
		return rest_ensure_response( Settings::public_view() );
	}

	/**
	 * Providers.
	 *
	 * @return \WP_REST_Response
	 */
	public static function providers() {
		return rest_ensure_response(
			array(
				'providers' => Provider_Registry::describe(),
				'current'   => Settings::provider_id(),
				'builders'  => self::builders_view(),
			)
		);
	}

	/**
	 * Builders for the UI (no class names).
	 *
	 * @return array
	 */
	private static function builders_view() {
		$out = array();
		foreach ( Builders_Registry::all() as $id => $b ) {
			$out[] = array(
				'id'        => $id,
				'label'     => $b['label'],
				'available' => ! empty( $b['available'] ),
				'pro'       => ! empty( $b['pro'] ),
			);
		}
		return $out;
	}

	/**
	 * Tiny live test of the selected provider (does not count against the daily limit).
	 *
	 * @return \WP_REST_Response|\WP_Error
	 */
	public static function test_provider() {
		$p = Provider_Registry::current();
		if ( ! $p->is_configured() ) {
			return new \WP_Error( 'softochain_aib_not_configured', __( 'The selected AI provider is not configured.', 'softochain-ai-builder' ), array( 'status' => 400 ) );
		}
		$out = $p->generate( 'Reply with the single word: ok', 'ping' );
		if ( is_wp_error( $out ) ) {
			return $out;
		}
		return rest_ensure_response(
			array(
				'ok'       => true,
				'provider' => $p->id(),
			)
		);
	}

	/**
	 * Generate a plan.
	 *
	 * @param \WP_REST_Request $req Request.
	 * @return \WP_REST_Response|\WP_Error
	 */
	public static function generate( \WP_REST_Request $req ) {
		$body = $req->get_json_params();
		$res  = Plan_Generator::generate( is_array( $body ) ? $body : array() );
		return is_wp_error( $res ) ? $res : rest_ensure_response( $res );
	}

	/**
	 * Validate a plan.
	 *
	 * @param \WP_REST_Request $req Request.
	 * @return \WP_REST_Response
	 */
	public static function validate( \WP_REST_Request $req ) {
		$body = $req->get_json_params();
		return rest_ensure_response( Tools::validate_site_plan( is_array( $body ) ? $body : array() ) );
	}

	/**
	 * Build site.
	 *
	 * @param \WP_REST_Request $req Request.
	 * @return \WP_REST_Response|\WP_Error
	 */
	public static function build( \WP_REST_Request $req ) {
		$body = $req->get_json_params();
		$res  = Tools::run( 'build-site', is_array( $body ) ? $body : array() );
		return is_wp_error( $res ) ? $res : rest_ensure_response( $res );
	}

	/**
	 * Queue a generate or build job that runs in the background.
	 *
	 * @param \WP_REST_Request $req Request: kind (generate|build) and input (same body as the synchronous call).
	 * @return \WP_REST_Response|\WP_Error
	 */
	public static function job_create( \WP_REST_Request $req ) {
		$body = $req->get_json_params();
		$body = is_array( $body ) ? $body : array();
		$res  = Jobs::create( isset( $body['kind'] ) ? (string) $body['kind'] : '', isset( $body['input'] ) && is_array( $body['input'] ) ? $body['input'] : array() );
		if ( is_wp_error( $res ) ) {
			return $res;
		}
		$resp = rest_ensure_response( $res );
		$resp->set_status( 202 );
		return $resp;
	}

	/**
	 * Job state.
	 *
	 * @param \WP_REST_Request $req Request.
	 * @return \WP_REST_Response|\WP_Error
	 */
	public static function job_get( \WP_REST_Request $req ) {
		$res = Jobs::get( (string) $req['id'] );
		return is_wp_error( $res ) ? $res : rest_ensure_response( $res );
	}

	/**
	 * Usage.
	 *
	 * @return \WP_REST_Response
	 */
	public static function usage() {
		return rest_ensure_response( Usage_Limiter::status() );
	}

	/**
	 * History list.
	 *
	 * @return \WP_REST_Response
	 */
	public static function history() {
		$list = array_reverse( History::index() );
		return rest_ensure_response(
			array(
				'entries'  => array_slice( $list, 0, 200 ),
				'settings' => History::settings(),
				'open'     => count( History::open_entries() ),
			)
		);
	}

	/**
	 * Preview a restore.
	 *
	 * @param \WP_REST_Request $req Request.
	 * @return \WP_REST_Response|\WP_Error
	 */
	public static function history_preview( \WP_REST_Request $req ) {
		$res = History::preview_restore( sanitize_text_field( (string) $req->get_param( 'id' ) ) );
		return is_wp_error( $res ) ? $res : rest_ensure_response( $res );
	}

	/**
	 * Undo.
	 *
	 * @param \WP_REST_Request $req Request.
	 * @return \WP_REST_Response|\WP_Error
	 */
	public static function history_undo( \WP_REST_Request $req ) {
		$res = Tools::run( 'history-undo', array( 'id' => (string) $req->get_param( 'id' ) ) );
		return is_wp_error( $res ) ? $res : rest_ensure_response( $res );
	}

	/**
	 * Restore.
	 *
	 * @param \WP_REST_Request $req Request.
	 * @return \WP_REST_Response|\WP_Error
	 */
	public static function history_restore( \WP_REST_Request $req ) {
		$res = Tools::run(
			'history-restore',
			array(
				'id'      => (string) $req->get_param( 'id' ),
				'confirm' => true,
			)
		);
		return is_wp_error( $res ) ? $res : rest_ensure_response( $res );
	}

	/**
	 * History retention settings.
	 *
	 * @param \WP_REST_Request $req Request.
	 * @return \WP_REST_Response
	 */
	public static function history_settings( \WP_REST_Request $req ) {
		if ( 'GET' !== $req->get_method() ) {
			update_option(
				'softochain_aib_history_settings',
				array(
					'max_entries' => (int) $req->get_param( 'max_entries' ),
					'max_mb'      => (int) $req->get_param( 'max_mb' ),
					'max_days'    => null === $req->get_param( 'max_days' ) ? (int) ( History::settings()['max_days'] ?? 90 ) : (int) $req->get_param( 'max_days' ),
				),
				false
			);
			History::prune();
		}
		return rest_ensure_response( History::settings() );
	}

	/**
	 * Connect screen data.
	 *
	 * @return \WP_REST_Response
	 */
	public static function connect() {
		return rest_ensure_response( Mcp_Adapter::status() );
	}

	/**
	 * Install / activate the adapter.
	 *
	 * @return \WP_REST_Response|\WP_Error
	 */
	public static function connect_install() {
		$res = Mcp_Adapter::install();
		return is_wp_error( $res ) ? $res : rest_ensure_response( $res );
	}

	/**
	 * Create (POST) or revoke (DELETE) an Application Password.
	 *
	 * @param \WP_REST_Request $req Request.
	 * @return \WP_REST_Response|\WP_Error
	 */
	public static function connect_password( \WP_REST_Request $req ) {
		if ( 'DELETE' === $req->get_method() ) {
			$res = Mcp_Adapter::revoke_password( sanitize_text_field( (string) $req->get_param( 'uuid' ) ) );
		} else {
			$res = Mcp_Adapter::create_password( (string) $req->get_param( 'label' ) );
		}
		return is_wp_error( $res ) ? $res : rest_ensure_response( $res );
	}

	/**
	 * Test the connection setup.
	 *
	 * @return \WP_REST_Response
	 */
	public static function connect_test() {
		return rest_ensure_response( Mcp_Adapter::test() );
	}
}
