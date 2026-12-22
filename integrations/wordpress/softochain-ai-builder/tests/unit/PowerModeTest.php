<?php
use SoftoChain\AIBuilderPro\Power;

class PowerModeTest extends Base {
	private $saved_power;
	protected function set_up() {
		parent::set_up();
		if ( ! class_exists( 'SoftoChain\\AIBuilderPro\\Power' ) ) {
			$this->markTestSkipped( 'Pro add-on not active.' );
		}
		$this->saved_power = get_option( Power::OPTION, null );
	}
	protected function tear_down() {
		if ( class_exists( 'SoftoChain\\AIBuilderPro\\Power' ) ) {
			null === $this->saved_power ? delete_option( Power::OPTION ) : update_option( Power::OPTION, $this->saved_power );
		}
		parent::tear_down();
	}
	public function test_off_by_default_and_legacy_on_is_ignored() {
		delete_option( Power::OPTION );
		$this->assertFalse( Power::settings()['enabled'] );
		update_option( Power::OPTION, array( 'enabled' => true ) ); // Pre-1.1 "on".
		$this->assertFalse( Power::settings()['enabled'] );
		$this->assertFalse( Power::enabled() );
	}
	public function test_switching_on_needs_typed_confirmation() {
		delete_option( Power::OPTION );
		$r = Power::save_settings( array( 'enabled' => true, 'confirm' => 'yes' ) );
		$this->assertWPError( $r );
		$this->assertFalse( Power::settings()['enabled'] );
		$r = Power::save_settings( array( 'enabled' => true, 'confirm' => Power::CONFIRM_PHRASE ) );
		if ( '' !== Power::blocked_reason() ) {
			$this->assertWPError( $r );
			return;
		}
		$this->assertNotWPError( $r );
		$s = Power::settings();
		$this->assertTrue( $s['enabled'] );
		$this->assertContains( get_current_user_id(), $s['users'] );
		$this->assertSame( 'power-on', Power::audit_log( 1 )[0]['tool'] );
	}
	public function test_capability_needs_allow_list() {
		if ( is_multisite() || '' !== Power::blocked_reason() ) {
			$this->markTestSkipped( 'Single-site test.' );
		}
		update_option( Power::OPTION, array( 'enabled' => true, 'format' => Power::FORMAT, 'enabled_by' => 999999, 'users' => array() ) );
		$this->assertTrue( current_user_can( 'manage_options' ) );
		$this->assertFalse( current_user_can( Power::CAP ), 'An admin who is not on the list must not get Power Mode.' );
		$this->assertWPError( Power::check() );
		update_option( Power::OPTION, array( 'enabled' => true, 'format' => Power::FORMAT, 'enabled_by' => get_current_user_id(), 'users' => array( get_current_user_id() ) ) );
		$this->assertTrue( current_user_can( Power::CAP ) );
		$editor = wp_insert_user( array( 'user_login' => 'scaib_pm_ed_' . wp_generate_password( 6, false ), 'user_pass' => wp_generate_password(), 'role' => 'editor' ) );
		update_option( Power::OPTION, array( 'enabled' => true, 'format' => Power::FORMAT, 'enabled_by' => get_current_user_id(), 'users' => array( (int) $editor ) ) );
		$this->assertFalse( user_can( $editor, Power::CAP ), 'A non-admin on the list still needs manage_options.' );
		require_once ABSPATH . 'wp-admin/includes/user.php';
		wp_delete_user( $editor );
	}
	public function test_tools_hidden_when_off_and_audited_when_refused() {
		delete_option( Power::OPTION );
		$tools = apply_filters( 'softochain_aib_tools', array() );
		$this->assertArrayNotHasKey( 'power-run-php', $tools );
		update_option( Power::OPTION, array( 'enabled' => true, 'format' => Power::FORMAT, 'enabled_by' => 999999, 'users' => array() ) );
		if ( '' !== Power::blocked_reason() ) {
			return;
		}
		$tools = Power::add_tools( array() );
		$this->assertArrayHasKey( 'power-run-php', $tools );
		$this->assertSame( Power::CAP, $tools['power-run-php']['cap'] );
		$r = call_user_func( $tools['power-db-query']['callback'], array( 'sql' => 'SELECT 1 /* password=hunter2 */' ) );
		$this->assertWPError( $r );
		$row = Power::audit_log( 1 )[0];
		$this->assertFalse( $row['ok'] );
		$this->assertStringNotContainsString( 'hunter2', $row['what'] );
	}
}
