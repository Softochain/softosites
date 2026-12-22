<?php
require_once __DIR__ . '/Base.php';
use SoftoChain\AIBuilder\Mcp_Adapter;
use SoftoChain\AIBuilder\Tools;

class AgentSafetyTest extends Base {
	private $route_backup = null;
	private $route_saved  = false;

	protected function tear_down() {
		$prop = new ReflectionProperty( Mcp_Adapter::class, 'scoped_uuid' );
		$prop->setAccessible( true );
		$prop->setValue( null, null );
		if ( $this->route_saved ) {
			$GLOBALS['wp']->query_vars['rest_route'] = $this->route_backup;
		}
		remove_all_filters( 'softochain_aib_agent_rest_routes' );
		remove_all_filters( 'softochain_aib_coupon_confirm_threshold' );
		parent::tear_down();
	}

	private function as_scoped_request( $route ) {
		$prop = new ReflectionProperty( Mcp_Adapter::class, 'scoped_uuid' );
		$prop->setAccessible( true );
		$prop->setValue( null, 'test-uuid' );
		if ( ! isset( $GLOBALS['wp'] ) || ! is_object( $GLOBALS['wp'] ) ) {
			$GLOBALS['wp'] = new WP();
		}
		if ( ! $this->route_saved ) {
			$this->route_backup = $GLOBALS['wp']->query_vars['rest_route'] ?? null;
			$this->route_saved  = true;
		}
		$GLOBALS['wp']->query_vars['rest_route'] = $route;
	}

	public function test_agent_password_is_recognised_by_name_prefix() {
		$this->assertTrue( Mcp_Adapter::is_scoped_password( array( 'uuid' => 'x', 'name' => 'SoftoChain AI agent: Claude' ) ) );
		$this->assertFalse( Mcp_Adapter::is_scoped_password( array( 'uuid' => 'y', 'name' => 'My phone' ) ) );
	}

	public function test_route_scope_allows_only_the_mcp_server() {
		$this->assertTrue( Mcp_Adapter::route_allowed( '/softochain-mcp/server' ) );
		$this->assertFalse( Mcp_Adapter::route_allowed( '/softochain-mcp/server-evil' ) );
		$this->assertFalse( Mcp_Adapter::route_allowed( '/wp/v2/users' ) );
		$this->assertFalse( Mcp_Adapter::route_allowed( '/softochain-ai-builder/v1/connect/password' ) );
		$this->assertFalse( Mcp_Adapter::route_allowed( '/mcp/mcp-adapter-default-server' ) );
		add_filter( 'softochain_aib_agent_rest_routes', function ( $r ) { $r[] = '/mcp/mcp-adapter-default-server'; return $r; } );
		$this->assertTrue( Mcp_Adapter::route_allowed( '/mcp/mcp-adapter-default-server' ) );
	}

	public function test_scoped_request_blocked_outside_scope() {
		$this->as_scoped_request( '/wp/v2/users' );
		$r = Mcp_Adapter::scope_rest_request( true );
		$this->assertWPError( $r );
		$this->assertSame( 403, $r->get_error_data()['status'] );
		$this->as_scoped_request( '/softochain-mcp/server' );
		$this->assertTrue( Mcp_Adapter::scope_rest_request( true ) );
	}

	public function test_unscoped_request_untouched() {
		$this->assertNull( Mcp_Adapter::scope_rest_request( null ) );
	}

	public function test_confirmation_token_is_single_use_and_bound_to_args() {
		$in = array( 'code' => 'X', 'amount' => '80' );
		$p  = Tools::require_confirmation( 'unit-test', $in, array( 'a' => 1 ) );
		$this->assertTrue( $p['dry_run'] );
		$token = $p['confirm_token'];
		$this->assertWPError( Tools::require_confirmation( 'unit-test', array( 'code' => 'X', 'amount' => '90', 'confirm' => $token ), array() ) );
		$this->assertNull( Tools::require_confirmation( 'unit-test', $in + array( 'confirm' => $token ), array() ) );
		$this->assertWPError( Tools::require_confirmation( 'unit-test', $in + array( 'confirm' => $token ), array() ) );
	}

	public function test_install_never_downloads_when_missing() {
		if ( Mcp_Adapter::is_installed() ) {
			$this->markTestSkipped( 'The MCP Adapter is installed on the test site.' );
		}
		$r = Mcp_Adapter::install();
		$this->assertWPError( $r );
		$this->assertSame( 'softochain_aib_adapter_missing', $r->get_error_code() );
	}
}
