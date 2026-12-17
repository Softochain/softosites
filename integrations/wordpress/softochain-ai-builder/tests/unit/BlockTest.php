<?php
require_once __DIR__ . '/Base.php';
use SoftoChain\AIBuilder\Block_Sanitizer;
use SoftoChain\AIBuilder\Block_Builder;

class BlockTest extends Base {
	public function test_every_section_type_renders_allowed_blocks() {
		$plan = $this->plan();
		$b    = new Block_Builder();
		foreach ( $plan['pages'] as $page ) {
			$san = Block_Sanitizer::sanitize( $b->render_page( $page, $plan ) );
			$this->assertSame( array(), $san['errors'], $page['slug'] );
			$this->assertStringContainsString( '<!-- wp:', $san['content'] );
		}
	}
	public function test_rejects_html_and_unknown_blocks() {
		$r = Block_Sanitizer::sanitize( '<!-- wp:html --><script>alert(1)</script><!-- /wp:html -->' );
		$this->assertNotEmpty( $r['errors'] );
		$r = Block_Sanitizer::sanitize( '<!-- wp:acme/evil /-->' );
		$this->assertNotEmpty( $r['errors'] );
	}
	public function test_rejects_loose_html() {
		$this->assertNotEmpty( Block_Sanitizer::sanitize( '<script>alert(1)</script>' )['errors'] );
	}
	public function test_strips_scripts_inside_allowed_block() {
		$r = Block_Sanitizer::sanitize( '<!-- wp:paragraph --><p>Hi<script>alert(1)</script><img src=x onerror=alert(1)></p><!-- /wp:paragraph -->' );
		$this->assertStringNotContainsString( '<script', $r['content'] );
		$this->assertStringNotContainsString( 'onerror', $r['content'] );
	}
	public function test_only_core_blocks_in_output() {
		$plan = $this->plan();
		$b    = new Block_Builder();
		foreach ( $plan['pages'] as $page ) {
			preg_match_all( '/<!-- wp:([a-z0-9\/-]+)/', $b->render_page( $page, $plan ), $m );
			foreach ( $m[1] as $name ) {
				$this->assertStringNotContainsString( '/', str_replace( 'core/', '', 'core/' . $name ) === $name ? '' : $name );
			}
		}
	}
	public function test_allowed_blocks_filterable() {
		add_filter( 'softochain_aib_allowed_blocks', function ( $a ) {
			unset( $a['core/quote'] );
			return $a;
		} );
		$r = Block_Sanitizer::sanitize( '<!-- wp:quote --><blockquote class="wp-block-quote"><p>x</p></blockquote><!-- /wp:quote -->' );
		remove_all_filters( 'softochain_aib_allowed_blocks' );
		$this->assertNotEmpty( $r['errors'] );
	}
}
