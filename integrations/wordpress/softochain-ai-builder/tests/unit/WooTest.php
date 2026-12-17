<?php
require_once __DIR__ . '/Base.php';
use SoftoChain\AIBuilder\History;
use SoftoChain\AIBuilder\Tools;

class WooTest extends Base {
	protected function set_up() {
		parent::set_up();
		if ( ! class_exists( 'WooCommerce' ) ) {
			$this->markTestSkipped( 'WooCommerce is not active on the test site.' );
		}
	}
	public function test_woo_tools_present() {
		$this->assertNotNull( wp_get_ability( 'softochain-ai-builder/woo-create-product' ) );
	}
	public function test_create_simple_product_and_undo() {
		$r = Tools::run( 'woo-create-product', array( 'name' => 'PHPUnit Tee', 'type' => 'simple', 'regular_price' => '123' ) );
		$this->assertNotWPError( $r );
		$p = wc_get_product( $r['id'] );
		$this->assertSame( '123', $p->get_regular_price() );
		History::undo();
		$this->assertFalse( wc_get_product( $r['id'] ) );
	}
	public function test_variable_product_with_variations_and_undo() {
		$r = Tools::run( 'woo-create-product', array( 'name' => 'PHPUnit Var', 'type' => 'variable', 'regular_price' => '10', 'attributes' => array( array( 'name' => 'Size', 'options' => array( 'S', 'M' ), 'variation' => true ) ), 'variations' => array( array( 'attributes' => array( 'Size' => 'S' ), 'regular_price' => '10' ), array( 'attributes' => array( 'Size' => 'M' ), 'regular_price' => '12' ) ) ) );
		$this->assertNotWPError( $r );
		$this->assertCount( 2, $r['variations'] );
		History::undo();
		$this->assertFalse( wc_get_product( $r['id'] ) );
		$this->assertNull( get_post( $r['variations'][0] ) );
	}
	public function test_coupon_and_undo() {
		$r = Tools::run( 'woo-create-coupon', array( 'code' => 'PHPUNIT5', 'discount_type' => 'percent', 'amount' => '5' ) );
		$this->assertNotWPError( $r );
		$this->assertNotEmpty( wc_get_coupon_id_by_code( 'phpunit5' ) );
		History::undo();
		$this->assertEmpty( wc_get_coupon_id_by_code( 'phpunit5' ) );
	}
	public function test_ecommerce_plan_creates_store_and_undo() {
		$r = SoftoChain\AIBuilder\Plan_Generator::generate( $this->brief( array( 'category' => 'Online clothing store', 'description' => 'We sell shirts' ) ) );
		$this->assertNotWPError( $r );
		$this->assertTrue( $r['plan']['shop']['enabled'] );
		$b = Tools::run( 'build-site', array( 'plan' => $r['plan'], 'images' => false ) );
		$this->assertNotWPError( $b );
		$this->assertCount( 3, $b['shop']['products'] );
		$this->assertSame( 'BDT', get_option( 'woocommerce_currency' ) );
		History::undo();
		$this->assertFalse( wc_get_product( $b['shop']['products'][0] ) );
	}
	public function test_non_shop_plan_has_no_products() {
		$p = $this->plan();
		$this->assertFalse( $p['shop']['enabled'] );
	}
}
