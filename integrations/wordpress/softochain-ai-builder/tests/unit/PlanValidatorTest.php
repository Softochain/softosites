<?php
require_once __DIR__ . '/Base.php';
use SoftoChain\AIBuilder\Site_Plan;

class PlanValidatorTest extends Base {
	public function test_mock_plan_is_valid() {
		$p = $this->plan();
		$r = Site_Plan::validate( $p );
		$this->assertNotEmpty( $r['plan'] );
		$this->assertSame( array(), $r['errors'] );
	}
	public function test_rejects_non_object() {
		$this->assertNotEmpty( Site_Plan::validate( 'nope' )['errors'] );
		$this->assertNull( Site_Plan::validate( null )['plan'] );
	}
	public function test_rejects_bad_color_and_unknown_section() {
		$p = $this->plan();
		$p['theme']['colors']['primary'] = 'red; background:url(x)';
		$r = Site_Plan::validate( $p );
		$this->assertTrue( ! $r['plan'] || '#' === $r['plan']['theme']['colors']['primary'][0] );
		if ( $r['plan'] ) {
			$this->assertMatchesRegularExpression( '/^#[0-9a-f]{6}$/i', $r['plan']['theme']['colors']['primary'] );
		}
		$p                          = $this->plan();
		$p['pages'][0]['sections'][] = array( 'type' => 'script', 'heading' => 'x' );
		$r                          = Site_Plan::validate( $p );
		if ( $r['plan'] ) {
			foreach ( $r['plan']['pages'][0]['sections'] as $s ) {
				$this->assertNotSame( 'script', $s['type'] );
			}
		}
	}
	public function test_strips_html_from_text() {
		$p                                    = $this->plan();
		$p['pages'][0]['sections'][0]['heading'] = '<script>alert(1)</script>Hello';
		$r                                    = Site_Plan::validate( $p );
		$this->assertNotEmpty( $r['plan'] );
		$this->assertStringNotContainsString( '<script', wp_json_encode( $r['plan'] ) );
	}
	public function test_caps_page_count() {
		$p = $this->plan();
		$one = $p['pages'][1];
		for ( $i = 0; $i < 30; $i++ ) {
			$c          = $one;
			$c['slug']  = 'p' . $i;
			$c['title'] = 'P' . $i;
			$p['pages'][] = $c;
		}
		$r = Site_Plan::validate( $p );
		if ( $r['plan'] ) {
			$this->assertLessThanOrEqual( Site_Plan::MAX_PAGES, count( $r['plan']['pages'] ) );
		} else {
			$this->assertNotEmpty( $r['errors'] );
		}
	}
	public function test_slug_helper() {
		$this->assertSame( 'hello-world', Site_Plan::slug( 'Hello World!' ) );
	}
}
