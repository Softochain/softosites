<?php
use Yoast\PHPUnitPolyfills\TestCases\TestCase;

abstract class Base extends TestCase {
	private $saved = array();
	protected function set_up() {
		parent::set_up();
		SoftoChain\AIBuilder\Usage_Limiter::clear_all();
		foreach ( array( 'softochain_aib_settings', 'softochain_aib_usage' ) as $o ) {
			$this->saved[ $o ] = get_option( $o, null );
		}
		$admin = get_users( array( 'role' => 'administrator', 'number' => 1 ) );
		wp_set_current_user( $admin[0]->ID );
	}
	protected function tear_down() {
		SoftoChain\AIBuilder\Usage_Limiter::clear_all();
		foreach ( $this->saved as $o => $v ) {
			null === $v ? delete_option( $o ) : update_option( $o, $v );
		}
		remove_all_filters( 'pre_http_request' );
		remove_all_filters( 'softochain_aib_retry_delay' );
		wp_set_current_user( 0 );
		parent::tear_down();
	}
	protected function brief( $o = array() ) {
		return array_merge( array( 'business_name' => 'Test Co', 'description' => 'We sell tests', 'category' => 'Agency', 'language' => 'en', 'tone' => 'friendly', 'pages' => array( 'Home', 'About', 'Contact' ) ), $o );
	}
	protected function plan() {
		$r = SoftoChain\AIBuilder\Plan_Generator::generate( $this->brief() );
		$this->assertNotWPError( $r );
		return $r['plan'];
	}
	protected function assertWPError( $v ) {
		$this->assertTrue( is_wp_error( $v ), 'Expected a WP_Error.' );
	}
	protected function assertNotWPError( $v ) {
		$this->assertFalse( is_wp_error( $v ), is_wp_error( $v ) ? $v->get_error_message() : '' );
	}
	protected function http_returns( $code, $body ) {
		add_filter( 'pre_http_request', function () use ( $code, $body ) {
			return array( 'headers' => array(), 'body' => is_string( $body ) ? $body : wp_json_encode( $body ), 'response' => array( 'code' => $code, 'message' => '' ), 'cookies' => array(), 'filename' => null );
		} );
	}
}
