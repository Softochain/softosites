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
	public function test_coupon_over_100_percent_refused() {
		$this->assertWPError( Tools::run( 'woo-create-coupon', array( 'code' => 'PHPUNIT150', 'discount_type' => 'percent', 'amount' => '150' ) ) );
		$this->assertEmpty( wc_get_coupon_id_by_code( 'phpunit150' ) );
	}
	public function test_big_coupon_needs_confirmation() {
		$in = array( 'code' => 'PHPUNIT90', 'discount_type' => 'percent', 'amount' => '90' );
		$r  = Tools::run( 'woo-create-coupon', $in );
		$this->assertNotWPError( $r );
		$this->assertTrue( $r['dry_run'] );
		$this->assertEmpty( wc_get_coupon_id_by_code( 'phpunit90' ) );
		$this->assertWPError( Tools::run( 'woo-create-coupon', $in + array( 'confirm' => 'wrong' ) ) );
		$ok = Tools::run( 'woo-create-coupon', $in + array( 'confirm' => $r['confirm_token'] ) );
		$this->assertNotWPError( $ok );
		$this->assertNotEmpty( wc_get_coupon_id_by_code( 'phpunit90' ) );
		History::undo();
		$this->assertEmpty( wc_get_coupon_id_by_code( 'phpunit90' ) );
	}
	public function test_payment_instructions_need_confirmation() {
		$before = get_option( 'woocommerce_bacs_settings' );
		$in     = array( 'mobile_wallets' => array( array( 'name' => 'bKash', 'number' => '01700000000' ) ) );
		$r      = Tools::run( 'woo-setup-store', $in );
		$this->assertTrue( $r['dry_run'] );
		$this->assertSame( $before, get_option( 'woocommerce_bacs_settings' ) );
	}
	public function test_update_product_status_allow_list_and_price_removal() {
		$c = Tools::run( 'woo-create-product', array( 'name' => 'PHPUnit Price', 'type' => 'simple', 'regular_price' => '50' ) );
		$this->assertNotWPError( $c );
		$this->assertWPError( Tools::run( 'woo-update-product', array( 'id' => $c['id'], 'status' => 'trash' ) ) );
		$this->assertWPError( Tools::run( 'woo-update-product', array( 'id' => $c['id'], 'status' => 'future' ) ) );
		$this->assertNotWPError( Tools::run( 'woo-update-product', array( 'id' => $c['id'], 'status' => 'pending' ) ) );
		$r = Tools::run( 'woo-update-product', array( 'id' => $c['id'], 'regular_price' => '0' ) );
		$this->assertTrue( $r['dry_run'] );
		$this->assertSame( '50', wc_get_product( $c['id'] )->get_regular_price() );
		$ok = Tools::run( 'woo-update-product', array( 'id' => $c['id'], 'regular_price' => '0', 'confirm' => $r['confirm_token'] ) );
		$this->assertNotWPError( $ok );
		$this->assertSame( '0', wc_get_product( $c['id'] )->get_regular_price() );
		wp_delete_post( $c['id'], true );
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
