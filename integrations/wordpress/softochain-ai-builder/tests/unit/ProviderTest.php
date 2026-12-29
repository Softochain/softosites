<?php
require_once __DIR__ . '/Base.php';
use SoftoChain\AIBuilder\Providers;

class ProviderTest extends Base {
	public function test_openai_parses_answer() {
		$this->http_returns( 200, array( 'choices' => array( array( 'message' => array( 'content' => '{"ok":1}' ) ) ) ) );
		$p = new Providers\OpenAI_Provider( array( 'api_key' => 'sk-secret', 'model' => 'gpt-4o-mini' ) );
		$this->assertSame( '{"ok":1}', $p->generate( 's', 'u' ) );
	}
	public function test_anthropic_parses_answer() {
		$this->http_returns( 200, array( 'content' => array( array( 'type' => 'text', 'text' => 'hello' ) ) ) );
		$p = new Providers\Anthropic_Provider( array( 'api_key' => 'k', 'model' => 'm' ) );
		$this->assertSame( 'hello', $p->generate( 's', 'u' ) );
	}
	public function test_gemini_parses_answer() {
		$this->http_returns( 200, array( 'candidates' => array( array( 'content' => array( 'parts' => array( array( 'text' => 'hi' ) ) ) ) ) ) );
		$p = new Providers\Gemini_Provider( array( 'api_key' => 'k', 'model' => 'm' ) );
		$this->assertSame( 'hi', $p->generate( 's', 'u' ) );
	}
	public function test_custom_endpoint_uses_base_url_and_key_header() {
		$seen = null;
		add_filter( 'pre_http_request', function ( $r, $args, $url ) use ( &$seen ) {
			$seen = array( $url, $args['headers'] );
			return array( 'headers' => array(), 'body' => wp_json_encode( array( 'choices' => array( array( 'message' => array( 'content' => 'x' ) ) ) ) ), 'response' => array( 'code' => 200, 'message' => '' ), 'cookies' => array(), 'filename' => null );
		}, 10, 3 );
		$p = new Providers\OpenAI_Compatible_Provider( array( 'base_url' => 'https://llm.example.com/v1', 'api_key' => 'abc', 'model' => 'm' ) );
		$this->assertSame( 'x', $p->generate( 's', 'u' ) );
		$this->assertStringStartsWith( 'https://llm.example.com/v1', $seen[0] );
	}
	public function test_auth_error_does_not_leak_key() {
		$this->http_returns( 401, array( 'error' => array( 'message' => 'Invalid key sk-SECRET123456' ) ) );
		$p = new Providers\OpenAI_Provider( array( 'api_key' => 'sk-SECRET123456', 'model' => 'm' ) );
		$r = $p->generate( 's', 'u' );
		$this->assertWPError( $r );
		$this->assertStringNotContainsString( 'sk-SECRET123456', $r->get_error_message() );
	}
	public function test_retries_then_fails_on_5xx() {
		$calls = 0;
		add_filter( 'softochain_aib_retry_delay', '__return_zero' );
		add_filter( 'pre_http_request', function () use ( &$calls ) {
			$calls++;
			return array( 'headers' => array(), 'body' => '{}', 'response' => array( 'code' => 503, 'message' => '' ), 'cookies' => array(), 'filename' => null );
		} );
		$p = new Providers\OpenAI_Provider( array( 'api_key' => 'k', 'model' => 'm' ) );
		$this->assertWPError( $p->generate( 's', 'u' ) );
		$this->assertGreaterThan( 1, $calls );
	}
	public function test_unconfigured_provider_errors() {
		$p = new Providers\OpenAI_Provider( array() );
		$this->assertFalse( $p->is_configured() );
		$this->assertWPError( $p->generate( 's', 'u' ) );
	}
	public function test_antigravity_is_honest_not_faked() {
		$p = new Providers\Antigravity_Provider();
		$this->assertFalse( $p->is_configured() );
		$r = $p->generate( 's', 'u' );
		$this->assertWPError( $r );
		$this->assertSame( 'softochain_aib_not_supported', $r->get_error_code() );
	}
	public function test_default_models_and_hosted_endpoint() {
		$defaults = SoftoChain\AIBuilder\Settings::defaults();
		$this->assertSame( 'gemini-3-flash-preview', $defaults['providers']['gemini']['model'] );
		$this->assertSame( 'https://aisitebuilder.softochain.com/api/builder', $defaults['providers']['softochain']['endpoint'] );
	}
	public function test_hosted_provider_requires_token_instead_of_mock() {
		$p = new Providers\SoftoChain_Provider( array( 'endpoint' => 'https://aisitebuilder.softochain.com/api/builder' ) );
		$this->assertFalse( $p->is_configured() );
		$r = $p->generate( 's', 'u' );
		$this->assertWPError( $r );
		$this->assertSame( 'softochain_aib_not_configured', $r->get_error_code() );
		$this->assertStringContainsString( 'token', strtolower( $r->get_error_message() ) );
	}
	public function test_hosted_provider_calls_plan_endpoint_with_bearer_and_site() {
		$seen = null;
		add_filter( 'pre_http_request', function ( $r, $args, $url ) use ( &$seen ) {
			$seen = array(
				'url'     => $url,
				'method'  => $args['method'],
				'headers' => $args['headers'],
				'body'    => json_decode( $args['body'], true ),
			);
			return array(
				'headers'  => array(),
				'body'     => wp_json_encode( array( 'plan' => array( 'version' => 1, 'site' => array( 'title' => 'Hosted' ) ) ) ),
				'response' => array( 'code' => 200, 'message' => 'OK' ),
				'cookies'  => array(),
				'filename' => null,
			);
		}, 10, 3 );
		$p = new Providers\SoftoChain_Provider(
			array(
				'endpoint' => 'https://aisitebuilder.softochain.com/api/builder/',
				'token'    => 'scwp_testtoken123456',
			)
		);
		$this->assertTrue( $p->is_configured() );
		$out = $p->generate( 'sys prompt', 'user prompt' );
		$this->assertNotWPError( $out );
		$this->assertSame( '{"version":1,"site":{"title":"Hosted"}}', $out );
		$this->assertSame( 'https://aisitebuilder.softochain.com/api/builder/plan', $seen['url'] );
		$this->assertSame( 'POST', $seen['method'] );
		$this->assertSame( 'Bearer scwp_testtoken123456', $seen['headers']['Authorization'] );
		$this->assertSame(
			array(
				'system' => 'sys prompt',
				'prompt' => 'user prompt',
				'site'   => home_url(),
			),
			$seen['body']
		);
	}
	public function test_hosted_provider_rejects_non_https_endpoint() {
		$called = false;
		add_filter( 'pre_http_request', function () use ( &$called ) {
			$called = true;
			return array( 'headers' => array(), 'body' => '{}', 'response' => array( 'code' => 200, 'message' => 'OK' ), 'cookies' => array(), 'filename' => null );
		} );
		$p = new Providers\SoftoChain_Provider(
			array(
				'endpoint' => 'http://example.com/api/builder',
				'token'    => 'scwp_testtoken123456',
			)
		);
		$this->assertFalse( $p->is_configured() );
		$r = $p->generate( 's', 'u' );
		$this->assertWPError( $r );
		$this->assertSame( 'softochain_aib_bad_url', $r->get_error_code() );
		$this->assertFalse( $called );
		$saved = SoftoChain\AIBuilder\Settings::update(
			array(
				'providers' => array(
					'softochain' => array( 'endpoint' => 'http://example.com/api/builder' ),
				),
			)
		);
		$this->assertWPError( $saved );
		$this->assertWPError(
			SoftoChain\AIBuilder\Settings::update(
				array(
					'providers' => array(
						'softochain' => array( 'endpoint' => 'http://localhost.evil.com/api/builder' ),
					),
				)
			)
		);
		$this->assertWPError(
			SoftoChain\AIBuilder\Settings::update(
				array(
					'providers' => array(
						'softochain' => array( 'endpoint' => 'https://user:pass@aisitebuilder.softochain.com/api/builder' ),
					),
				)
			)
		);
	}
	public function test_hosted_provider_allows_localhost_http_for_tests() {
		$this->http_returns( 200, array( 'plan' => array( 'ok' => 1 ) ) );
		$p = new Providers\SoftoChain_Provider(
			array(
				'endpoint' => 'http://127.0.0.1:3001/api/builder',
				'token'    => 'scwp_localtoken123456',
			)
		);
		$this->assertTrue( $p->is_configured() );
		$this->assertSame( '{"ok":1}', $p->generate( 's', 'u' ) );
	}
	public function test_hosted_provider_filter_override() {
		$called = false;
		add_filter( 'pre_http_request', function () use ( &$called ) {
			$called = true;
			return array( 'headers' => array(), 'body' => '{}', 'response' => array( 'code' => 200, 'message' => 'OK' ), 'cookies' => array(), 'filename' => null );
		} );
		add_filter( 'softochain_aib_hosted_live', '__return_false' );
		$p = new Providers\SoftoChain_Provider(
			array(
				'endpoint' => 'https://aisitebuilder.softochain.com/api/builder',
				'token'    => 'scwp_testtoken123456',
			)
		);
		$this->assertFalse( $p->is_configured() );
		$r = $p->generate( 's', 'u' );
		remove_all_filters( 'softochain_aib_hosted_live' );
		$this->assertWPError( $r );
		$this->assertSame( 'softochain_aib_hosted_disabled', $r->get_error_code() );
		$this->assertFalse( $called );
	}
	public function test_hosted_provider_errors_and_invalid_json_never_leak_token() {
		$secret = 'scwp_SUPER_SECRET_TOKEN_987654';
		$p      = new Providers\SoftoChain_Provider(
			array(
				'endpoint' => 'https://aisitebuilder.softochain.com/api/builder',
				'token'    => $secret,
			)
		);

		$this->http_returns( 401, array( 'error' => 'Rejected Bearer ' . $secret ) );
		$r1 = $p->generate( 's', 'u' );
		$this->assertWPError( $r1 );
		$this->assertStringNotContainsString( $secret, $r1->get_error_message() );
		remove_all_filters( 'pre_http_request' );

		$this->http_returns( 200, 'not-json ' . $secret );
		$r2 = $p->generate( 's', 'u' );
		$this->assertWPError( $r2 );
		$this->assertSame( 502, $r2->get_error_data()['status'] );
		$this->assertStringNotContainsString( $secret, $r2->get_error_message() );
		remove_all_filters( 'pre_http_request' );

		$this->http_returns( 200, array( 'plan' => array() ) );
		$r3 = $p->generate( 's', 'u' );
		$this->assertWPError( $r3 );
		$this->assertSame( 'softochain_aib_empty', $r3->get_error_code() );
		remove_all_filters( 'pre_http_request' );

		$this->http_returns( 200, array( 'plan' => array( 'not', 'an', 'object' ) ) );
		$r4 = $p->generate( 's', 'u' );
		$this->assertWPError( $r4 );
		$this->assertSame( 'softochain_aib_empty', $r4->get_error_code() );
	}
	public function test_hosted_provider_token_encrypted_at_rest() {
		$secret = 'scwp_encrypted_token_abcdef12';
		SoftoChain\AIBuilder\Settings::update(
			array(
				'provider'  => 'softochain',
				'providers' => array(
					'softochain' => array(
						'endpoint' => 'https://aisitebuilder.softochain.com/api/builder/',
						'token'    => $secret,
					),
				),
			)
		);
		$raw = wp_json_encode( get_option( SoftoChain\AIBuilder\Settings::OPTION ) );
		$this->assertStringNotContainsString( $secret, $raw );
		$view = SoftoChain\AIBuilder\Settings::public_view();
		$this->assertStringNotContainsString( $secret, wp_json_encode( $view ) );
		$this->assertTrue( $view['providers']['softochain']['token_set'] );
		$this->assertSame( 'https://aisitebuilder.softochain.com/api/builder', $view['providers']['softochain']['endpoint'] );
		$this->assertSame( $secret, SoftoChain\AIBuilder\Settings::provider_config( 'softochain' )['token'] );
	}
}
