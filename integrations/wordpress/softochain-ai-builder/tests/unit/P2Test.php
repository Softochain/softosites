<?php
use SoftoChain\AIBuilder\Crypto;
use SoftoChain\AIBuilder\History;
use SoftoChain\AIBuilder\Jobs;
use SoftoChain\AIBuilder\Plan_Generator;
use SoftoChain\AIBuilder\Rest_Controller;
use SoftoChain\AIBuilder\Runtime;
use SoftoChain\AIBuilder\Settings;
use SoftoChain\AIBuilder\Tools;
use SoftoChain\AIBuilder\Usage_Limiter;

/**
 * Review items M8-M10 and L9 (P2 batch).
 */
require_once ABSPATH . 'wp-admin/includes/user.php';

class P2Test extends Base {

	public function test_no_maybe_unserialize_anywhere() {
		$roots = array( dirname( __DIR__, 2 ) . '/includes', dirname( __DIR__, 3 ) . '/softochain-ai-builder-pro/includes', dirname( __DIR__, 3 ) . '/softochain-ai-builder-pro/mu' );
		$hits  = array();
		foreach ( $roots as $root ) {
			if ( ! is_dir( $root ) ) {
				continue;
			}
			$it = new RecursiveIteratorIterator( new RecursiveDirectoryIterator( $root, FilesystemIterator::SKIP_DOTS ) );
			foreach ( $it as $f ) {
				if ( 'php' === $f->getExtension() && false !== strpos( (string) file_get_contents( $f->getPathname() ), 'maybe_unserialize' ) ) {
					$hits[] = $f->getPathname();
				}
			}
		}
		$this->assertSame( array(), $hits );
	}

	public function test_limit_is_per_user() {
		Settings::update( array( 'daily_limit' => 1 ) );
		$a = self::factory_admin( 'p2a' );
		$b = self::factory_admin( 'p2b' );
		wp_set_current_user( $a );
		$this->assertTrue( Usage_Limiter::reserve() );
		$this->assertWPError( Usage_Limiter::reserve() );
		wp_set_current_user( $b );
		$this->assertTrue( Usage_Limiter::reserve(), 'a second user has their own allowance' );
		$this->assertSame( 1, Usage_Limiter::used( $a ) );
		$this->assertSame( 1, Usage_Limiter::used( $b ) );
		wp_delete_user( $a );
		wp_delete_user( $b );
	}

	public function test_reserve_never_exceeds_limit_and_release_gives_back() {
		Settings::update( array( 'daily_limit' => 3 ) );
		$ok = 0;
		for ( $i = 0; $i < 10; $i++ ) {
			if ( true === Usage_Limiter::reserve() ) {
				++$ok;
			}
		}
		$this->assertSame( 3, $ok );
		$this->assertSame( 3, Usage_Limiter::used() );
		Usage_Limiter::release();
		$this->assertSame( 2, Usage_Limiter::used() );
		$this->assertTrue( Usage_Limiter::reserve() );
		Usage_Limiter::release();
		Usage_Limiter::release();
		Usage_Limiter::release();
		Usage_Limiter::release();
		$this->assertSame( 0, Usage_Limiter::used(), 'release never goes below zero' );
	}

	public function test_failed_provider_call_does_not_use_a_slot_and_repair_counts() {
		Settings::update( array( 'daily_limit' => 5 ) );
		$r = Plan_Generator::generate( $this->brief() );
		$this->assertNotWPError( $r );
		$this->assertSame( 1, Usage_Limiter::used(), 'one good generation = one slot' );
		Usage_Limiter::clear_all();
		Settings::update( array( 'provider' => 'openai', 'providers' => array( 'openai' => array( 'api_key' => 'sk-test-0000000000' ) ) ) );
		add_filter( 'pre_http_request', static function () { return new WP_Error( 'http_request_failed', 'boom' ); } );
		add_filter( 'softochain_aib_retry_delay', '__return_zero' );
		$r = Plan_Generator::generate( $this->brief() );
		$this->assertWPError( $r );
		$this->assertSame( 0, Usage_Limiter::used(), 'a failed provider call gives its slot back' );
		Settings::update( array( 'provider' => 'mock' ) );
	}

	public function test_repair_call_takes_a_second_slot() {
		Settings::update( array( 'daily_limit' => 5, 'provider' => 'openai', 'providers' => array( 'openai' => array( 'api_key' => 'sk-test-0000000000' ) ) ) );
		$calls = 0;
		add_filter(
			'pre_http_request',
			static function () use ( &$calls ) {
				++$calls;
				return array( 'headers' => array(), 'body' => wp_json_encode( array( 'choices' => array( array( 'message' => array( 'content' => 'not json at all' ) ) ) ) ), 'response' => array( 'code' => 200, 'message' => 'OK' ), 'cookies' => array(), 'filename' => null );
			}
		);
		$r = Plan_Generator::generate( $this->brief() );
		$this->assertWPError( $r );
		$this->assertSame( 2, $calls, 'one generation and one repair' );
		$this->assertSame( 2, Usage_Limiter::used(), 'both paid calls are counted' );
		Settings::update( array( 'provider' => 'mock' ) );
	}

	public function test_jobs_run_in_background_for_their_owner_only() {
		Settings::update( array( 'daily_limit' => 0, 'provider' => 'mock' ) );
		$job = Jobs::create( 'generate', $this->brief() );
		$this->assertNotWPError( $job );
		$this->assertSame( 'queued', Jobs::get( $job['id'] )['status'] );
		$this->assertNotFalse( wp_next_scheduled( Jobs::HOOK, array( $job['id'] ) ) !== false || function_exists( 'as_enqueue_async_action' ) );
		Jobs::run( $job['id'] );
		$done = Jobs::get( $job['id'] );
		$this->assertSame( 'done', $done['status'] );
		$this->assertArrayHasKey( 'plan', $done['result'] );
		Jobs::run( $job['id'] ); // A duplicate cron spawn does nothing.
		$this->assertSame( 'done', Jobs::get( $job['id'] )['status'] );
		$other = self::factory_admin( 'p2jobs' );
		wp_set_current_user( $other );
		$this->assertWPError( Jobs::get( $job['id'] ) );
		wp_delete_user( $other );
		wp_set_current_user( 0 );
		$this->assertWPError( Jobs::create( 'generate', array() ) );
		$this->assertWPError( Jobs::get( '../../etc/passwd' ) );
	}

	public function test_failed_build_is_rolled_back() {
		$res = History::run(
			'build-site',
			array(),
			static function () {
				$id = wp_insert_post( array( 'post_title' => 'P2 half built', 'post_type' => 'page', 'post_status' => 'publish' ) );
				return new WP_Error( 'softochain_aib_boom', 'failed midway', array( 'status' => 500 ) );
			}
		);
		$this->assertWPError( $res );
		$m  = new ReflectionMethod( Tools::class, 'rollback_failed_build' );
		$m->setAccessible( true );
		$out = $m->invoke( null, $res );
		$this->assertWPError( $out );
		$this->assertTrue( $out->get_error_data()['rolled_back'] );
		$this->assertNull( get_page_by_title( 'P2 half built', OBJECT, 'page' ) );
	}

	public function test_crypto_roundtrip_and_tamper() {
		$t = Crypto::encrypt( 'secret-value-123' );
		$this->assertNotSame( '', $t );
		$this->assertSame( 'secret-value-123', Crypto::decrypt( $t ) );
		$this->assertSame( '', Crypto::decrypt( substr( $t, 0, -3 ) . 'AAA' ) );
		$this->assertStringNotContainsString( 'softochain-test-key', (string) file_get_contents( dirname( __DIR__, 2 ) . '/includes/class-crypto.php' ) );
	}

	public function test_history_max_days_saved_and_kept() {
		$req = new WP_REST_Request( 'POST', '/softochain-ai-builder/v1/history/settings' );
		$req->set_param( 'max_entries', 50 );
		$req->set_param( 'max_mb', 100 );
		$req->set_param( 'max_days', 30 );
		Rest_Controller::history_settings( $req );
		$this->assertSame( 30, History::settings()['max_days'] );
		$req2 = new WP_REST_Request( 'POST', '/softochain-ai-builder/v1/history/settings' );
		$req2->set_param( 'max_entries', 60 );
		$req2->set_param( 'max_mb', 100 );
		Rest_Controller::history_settings( $req2 );
		$this->assertSame( 30, History::settings()['max_days'], 'saving without max_days keeps the old value' );
		delete_option( 'softochain_aib_history_settings' );
	}

	public function test_runtime_never_lowers_limits() {
		$before = (int) ini_get( 'max_execution_time' );
		Runtime::extend();
		$after = (int) ini_get( 'max_execution_time' );
		$this->assertTrue( 0 === $before ? 0 === $after : $after >= $before );
	}

	private static function factory_admin( $login ) {
		return wp_insert_user( array( 'user_login' => $login . wp_rand( 100, 999 ), 'user_pass' => wp_generate_password(), 'role' => 'administrator', 'user_email' => $login . wp_rand( 100, 999 ) . '@example.test' ) );
	}
}
