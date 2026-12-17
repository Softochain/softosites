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
	public function test_hosted_provider_is_mock_until_live() {
		$p = new Providers\SoftoChain_Provider( array() );
		$this->assertNotWPError( $p->generate( 's', SoftoChain\AIBuilder\Prompt::user( SoftoChain\AIBuilder\Prompt::normalise_brief( $this->brief() ) ) ) );
	}
}
