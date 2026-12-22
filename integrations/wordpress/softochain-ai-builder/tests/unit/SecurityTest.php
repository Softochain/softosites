<?php
require_once __DIR__ . '/Base.php';
use SoftoChain\AIBuilder\Crypto;
use SoftoChain\AIBuilder\Settings;
use SoftoChain\AIBuilder\Usage_Limiter;
use SoftoChain\AIBuilder\Tools;

class SecurityTest extends Base {
	public function test_crypto_roundtrip_and_not_plaintext() {
		$t = Crypto::encrypt( 'sk-live-ABCDEFGH1234' );
		$this->assertStringNotContainsString( 'ABCDEFGH', $t );
		$this->assertSame( 'sk-live-ABCDEFGH1234', Crypto::decrypt( $t ) );
		$this->assertSame( '', Crypto::decrypt( 'garbage' ) );
	}
	public function test_secret_stored_encrypted_and_never_in_public_view() {
		Settings::update( array( 'provider' => 'openai', 'providers' => array( 'openai' => array( 'api_key' => 'sk-live-ABCDEFGH1234' ) ) ) );
		$this->assertStringNotContainsString( 'ABCDEFGH', wp_json_encode( get_option( Settings::OPTION ) ) );
		$view = wp_json_encode( Settings::public_view() );
		$this->assertStringNotContainsString( 'ABCDEFGH', $view );
		$this->assertTrue( Settings::public_view()['providers']['openai']['api_key_set'] );
		$this->assertSame( 'sk-live-ABCDEFGH1234', Settings::provider_config( 'openai' )['api_key'] );
	}
	public function test_empty_secret_keeps_old_and_clear_removes() {
		Settings::update( array( 'providers' => array( 'openai' => array( 'api_key' => 'keep-me-12345' ) ) ) );
		Settings::update( array( 'providers' => array( 'openai' => array( 'api_key' => '' ) ) ) );
		$this->assertSame( 'keep-me-12345', Settings::provider_config( 'openai' )['api_key'] );
		Settings::update( array( 'providers' => array( 'openai' => array( 'api_key_clear' => true ) ) ) );
		$this->assertEmpty( Settings::provider_config( 'openai' )['api_key'] );
	}
	public function test_rejects_bad_urls_and_unknown_provider() {
		$this->assertWPError( Settings::update( array( 'providers' => array( 'custom' => array( 'base_url' => 'javascript:alert(1)' ) ) ) ) );
		$this->assertWPError( Settings::update( array( 'providers' => array( 'custom' => array( 'base_url' => 'file:///etc/passwd' ) ) ) ) );
		$this->assertWPError( Settings::update( array( 'provider' => 'nope' ) ) );
	}
	public function test_daily_limit_enforced() {
		Settings::update( array( 'daily_limit' => 2 ) );
		SoftoChain\AIBuilder\Usage_Limiter::clear_all();
		$this->assertNotWPError( SoftoChain\AIBuilder\Plan_Generator::generate( $this->brief() ) );
		$this->assertNotWPError( SoftoChain\AIBuilder\Plan_Generator::generate( $this->brief() ) );
		$r = SoftoChain\AIBuilder\Plan_Generator::generate( $this->brief() );
		$this->assertWPError( $r );
		$this->assertSame( 429, $r->get_error_data()['status'] );
	}
	public function test_limit_filter_and_unlimited() {
		Settings::update( array( 'daily_limit' => 1 ) );
		add_filter( 'softochain_aib_daily_limit', function () { return 0; } );
		$this->assertSame( 0, Settings::daily_limit() );
		remove_all_filters( 'softochain_aib_daily_limit' );
	}
	public function test_license_stub_is_free_and_pro_builders_locked() {
		if ( class_exists( 'SoftoChain\\AIBuilderPro\\Plugin' ) ) {
			$this->markTestSkipped( 'Free-package test: run with the Pro add-on inactive.' );
		}
		$this->assertSame( 'free', SoftoChain\AIBuilder\License::tier() );
		$this->assertTrue( SoftoChain\AIBuilder\Builders_Registry::is_available( 'gutenberg' ) );
		foreach ( array( 'elementor', 'bricks', 'divi' ) as $b ) {
			$this->assertFalse( SoftoChain\AIBuilder\Builders_Registry::is_available( $b ) );
		}
	}
	public function test_tools_enforce_capabilities() {
		wp_set_current_user( 0 );
		$this->assertWPError( Tools::run( 'build-site', array( 'plan' => array() ) ) );
		$this->assertWPError( Tools::run( 'create-page', array( 'title' => 'x', 'content' => '' ) ) );
		$id = wp_insert_user( array( 'user_login' => 'subx' . wp_rand(), 'user_pass' => wp_generate_password(), 'role' => 'subscriber' ) );
		wp_set_current_user( $id );
		$r = Tools::run( 'generate-site-plan', $this->brief() );
		$this->assertWPError( $r );
		$this->assertSame( 'softochain_aib_forbidden', $r->get_error_code() );
		require_once ABSPATH . 'wp-admin/includes/user.php';
		wp_delete_user( $id );
	}
	public function test_tools_expose_no_dangerous_abilities() {
		if ( class_exists( 'SoftoChain\\AIBuilderPro\\Plugin' ) ) {
			$this->markTestSkipped( 'Free-package test: run with the Pro add-on inactive.' );
		}
		foreach ( array_keys( Tools::all() ) as $n ) {
			$this->assertDoesNotMatchRegularExpression( '/php|eval|shell|cli|sql|file|exec/i', $n );
		}
	}
	public function test_create_page_rejects_unsafe_blocks() {
		$r = Tools::run( 'create-page', array( 'title' => 'T', 'content' => '<!-- wp:html --><script>1</script><!-- /wp:html -->' ) );
		$this->assertWPError( $r );
	}
	public function test_rest_routes_require_permission() {
		wp_set_current_user( 0 );
		foreach ( array( '/settings', '/usage', '/providers' ) as $route ) {
			$res = rest_do_request( new WP_REST_Request( 'GET', '/softochain-ai-builder/v1' . $route ) );
			$this->assertContains( $res->get_status(), array( 401, 403 ), $route );
		}
		$req = new WP_REST_Request( 'POST', '/softochain-ai-builder/v1/site/build' );
		$this->assertContains( rest_do_request( $req )->get_status(), array( 401, 403 ) );
	}
}
