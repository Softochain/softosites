<?php
/**
 * Minimal MCP (Model Context Protocol) server over HTTP for the whitelisted tools.
 *
 * POST /wp-json/softochain-ai-builder/v1/mcp (JSON-RPC 2.0). Authenticate with a WordPress
 * Application Password (HTTP Basic). Every tool checks the caller's capability.
 *
 * @package SoftoChain\AIBuilder
 */

namespace SoftoChain\AIBuilder;

defined( 'ABSPATH' ) || exit;

/**
 * MCP endpoint.
 */
class Mcp_Endpoint {

	const PROTOCOL = '2025-03-26';

	/**
	 * Handle a JSON-RPC request.
	 *
	 * @param \WP_REST_Request $request Request.
	 * @return \WP_REST_Response
	 */
	public static function handle( \WP_REST_Request $request ) {
		$body = $request->get_json_params();
		if ( ! is_array( $body ) ) {
			return new \WP_REST_Response( self::err( null, -32700, 'Parse error' ), 400 );
		}
		if ( isset( $body[0] ) && is_array( $body[0] ) ) {
			$out = array();
			foreach ( array_slice( $body, 0, 20 ) as $msg ) {
				$r = self::dispatch( is_array( $msg ) ? $msg : array() );
				if ( null !== $r ) {
					$out[] = $r;
				}
			}
			return new \WP_REST_Response( $out ? $out : null, $out ? 200 : 202 );
		}
		$r = self::dispatch( $body );
		return null === $r ? new \WP_REST_Response( null, 202 ) : new \WP_REST_Response( $r, 200 );
	}

	/**
	 * Dispatch one message.
	 *
	 * @param array $msg Message.
	 * @return array|null
	 */
	private static function dispatch( array $msg ) {
		$id     = isset( $msg['id'] ) ? $msg['id'] : null;
		$method = isset( $msg['method'] ) ? (string) $msg['method'] : '';
		$params = isset( $msg['params'] ) && is_array( $msg['params'] ) ? $msg['params'] : array();
		if ( ! isset( $msg['jsonrpc'] ) || '2.0' !== $msg['jsonrpc'] || '' === $method ) {
			return self::err( $id, -32600, 'Invalid Request' );
		}
		if ( 0 === strpos( $method, 'notifications/' ) ) {
			return null;
		}
		switch ( $method ) {
			case 'initialize':
				return self::ok(
					$id,
					array(
						'protocolVersion' => self::PROTOCOL,
						'capabilities'    => array( 'tools' => array( 'listChanged' => false ) ),
						'serverInfo'      => array(
							'name'    => 'softochain-ai-builder',
							'version' => SOFTOCHAIN_AIB_VERSION,
						),
						'instructions'    => 'Narrow site-building tools: plan, build, create pages/menus/patterns/media with core Gutenberg blocks only.',
					)
				);
			case 'ping':
				return self::ok( $id, new \stdClass() );
			case 'tools/list':
				$tools = array();
				foreach ( Tools::all() as $name => $t ) {
					if ( ! current_user_can( $t['cap'] ) ) {
						continue;
					}
					$tools[] = array(
						'name'        => str_replace( '-', '_', $name ),
						'description' => $t['description'],
						'inputSchema' => $t['schema'],
						'annotations' => array(
							'readOnlyHint'    => (bool) $t['readonly'],
							'destructiveHint' => false,
						),
					);
				}
				return self::ok( $id, array( 'tools' => $tools ) );
			case 'tools/call':
				$tool = isset( $params['name'] ) ? str_replace( '_', '-', (string) $params['name'] ) : '';
				$args = isset( $params['arguments'] ) && is_array( $params['arguments'] ) ? $params['arguments'] : array();
				if ( ! isset( Tools::all()[ $tool ] ) ) {
					return self::err( $id, -32602, 'Unknown tool' );
				}
				$res = Tools::run( $tool, $args );
				if ( is_wp_error( $res ) ) {
					$data = $res->get_error_data();
					$out  = array(
						'error'   => $res->get_error_code(),
						'message' => $res->get_error_message(),
					);
					if ( is_array( $data ) && isset( $data['errors'] ) ) {
						$out['details'] = $data['errors'];
					}
					return self::ok(
						$id,
						array(
							'content' => array(
								array(
									'type' => 'text',
									'text' => wp_json_encode( $out ),
								),
							),
							'isError' => true,
						)
					);
				}
				return self::ok(
					$id,
					array(
						'content' => array(
							array(
								'type' => 'text',
								'text' => wp_json_encode( $res ),
							),
						),
						'isError' => false,
					)
				);
		}
		return self::err( $id, -32601, 'Method not found' );
	}

	/**
	 * Success envelope.
	 *
	 * @param mixed $id     Id.
	 * @param mixed $result Result.
	 * @return array
	 */
	private static function ok( $id, $result ) {
		return array(
			'jsonrpc' => '2.0',
			'id'      => $id,
			'result'  => $result,
		);
	}

	/**
	 * Error envelope.
	 *
	 * @param mixed  $id   Id.
	 * @param int    $code Code.
	 * @param string $msg  Message.
	 * @return array
	 */
	private static function err( $id, $code, $msg ) {
		return array(
			'jsonrpc' => '2.0',
			'id'      => $id,
			'error'   => array(
				'code'    => $code,
				'message' => $msg,
			),
		);
	}
}
