<?php
require_once __DIR__ . '/Base.php';
use SoftoChain\AIBuilder\Mcp_Endpoint;

class McpTest extends Base {
	private function rpc( $body ) {
		$req = new WP_REST_Request( 'POST', '/softochain-ai-builder/v1/mcp' );
		$req->set_header( 'content-type', 'application/json' );
		$req->set_body( wp_json_encode( $body ) );
		return rest_do_request( $req );
	}
	public function test_initialize_and_list() {
		$r = $this->rpc( array( 'jsonrpc' => '2.0', 'id' => 1, 'method' => 'initialize' ) )->get_data();
		$this->assertSame( 'softochain-ai-builder', $r['result']['serverInfo']['name'] );
		$l = $this->rpc( array( 'jsonrpc' => '2.0', 'id' => 2, 'method' => 'tools/list' ) )->get_data();
		$names = wp_list_pluck( $l['result']['tools'], 'name' );
		$this->assertContains( 'build_site', $names );
	}
	public function test_unknown_method_and_bad_request() {
		$this->assertSame( -32601, $this->rpc( array( 'jsonrpc' => '2.0', 'id' => 1, 'method' => 'nope' ) )->get_data()['error']['code'] );
		$this->assertSame( -32600, $this->rpc( array( 'id' => 1, 'method' => 'ping' ) )->get_data()['error']['code'] );
	}
	public function test_anonymous_denied() {
		wp_set_current_user( 0 );
		$this->assertContains( $this->rpc( array( 'jsonrpc' => '2.0', 'id' => 1, 'method' => 'tools/list' ) )->get_status(), array( 401, 403 ) );
	}
	public function test_abilities_registered_when_available() {
		if ( ! function_exists( 'wp_get_ability' ) ) {
			$this->markTestSkipped( 'Abilities API not available (needs WP 6.9+).' );
		}
		$a = wp_get_ability( 'softochain-ai-builder/build-site' );
		$this->assertNotNull( $a );
		$this->assertTrue( $a->get_meta()['mcp']['public'] );
	}
}
