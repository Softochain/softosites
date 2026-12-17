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
		$r( '/usage', \WP_REST_Server::READABLE, array( __CLASS__, 'usage' ), $admin );
		$r( '/mcp', \WP_REST_Server::CREATABLE, array( Mcp_Endpoint::class, 'handle' ), array( __CLASS__, 'can_use_mcp' ) );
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
	 * MCP permission: any logged-in user who can edit pages; tools re-check their own capability.
	 *
	 * @return bool
	 */
	public static function can_use_mcp() {
		return is_user_logged_in() && current_user_can( 'edit_pages' );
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
		$res  = Tools::build_site( is_array( $body ) ? $body : array() );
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
}
