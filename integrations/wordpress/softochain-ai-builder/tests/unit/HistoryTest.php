<?php
require_once __DIR__ . '/Base.php';
use SoftoChain\AIBuilder\History;
use SoftoChain\AIBuilder\Tools;

class HistoryTest extends Base {
	private function page( $title ) {
		$r = Tools::run( 'create-page', array( 'title' => $title, 'content' => '<!-- wp:paragraph --><p>' . $title . '</p><!-- /wp:paragraph -->', 'status' => 'publish' ) );
		$this->assertNotWPError( $r );
		return $r;
	}
	public function test_abilities_registered_with_mcp_public_and_schemas() {
		$names = array( 'create-page', 'update-page', 'history-list', 'history-undo', 'history-restore' );
		foreach ( $names as $n ) {
			$a = wp_get_ability( 'softochain-ai-builder/' . $n );
			$this->assertNotNull( $a, $n );
			$meta = $a->get_meta();
			$this->assertTrue( ! empty( $meta['mcp']['public'] ), $n . ' must be mcp.public' );
			$this->assertNotEmpty( $a->get_input_schema(), $n );
			$this->assertNotEmpty( $a->get_output_schema(), $n );
		}
	}
	public function test_abilities_require_manage_options() {
		wp_set_current_user( 0 );
		$a = wp_get_ability( 'softochain-ai-builder/create-page' );
		$r = $a->check_permissions( array( 'title' => 'x' ) );
		$this->assertTrue( false === $r || is_wp_error( $r ) );
	}
	public function test_undo_removes_created_page_exactly() {
		$p = $this->page( 'Undo test page' );
		$this->assertNotNull( get_post( $p['id'] ) );
		$u = History::undo();
		$this->assertNotWPError( $u );
		$this->assertNull( get_post( $p['id'] ) );
	}
	public function test_undo_reverts_update() {
		$p = $this->page( 'Original title' );
		$r = Tools::run( 'update-page', array( 'id' => $p['id'], 'title' => 'Changed title' ) );
		$this->assertNotWPError( $r );
		$this->assertSame( 'Changed title', get_post( $p['id'] )->post_title );
		History::undo();
		$this->assertSame( 'Original title', get_post( $p['id'] )->post_title );
		History::undo();
		$this->assertNull( get_post( $p['id'] ) );
	}
	public function test_restore_to_version_after_three_changes() {
		$a  = $this->page( 'Version A' );
		$id = $a['history_id'];
		$b  = $this->page( 'Version B' );
		$c  = Tools::run( 'update-page', array( 'id' => $a['id'], 'title' => 'Version A2' ) );
		$d  = $this->page( 'Version D' );
		$pre = History::preview_restore( $id );
		$this->assertNotWPError( $pre );
		$this->assertCount( 3, $pre['steps'] );
		$res = History::restore( $id );
		$this->assertNotWPError( $res );
		$this->assertNull( get_post( $b['id'] ) );
		$this->assertNull( get_post( $d['id'] ) );
		$this->assertSame( 'Version A', get_post( $a['id'] )->post_title );
		History::undo();
		$this->assertNull( get_post( $a['id'] ) );
	}
	public function test_only_latest_can_be_undone_alone() {
		$a = $this->page( 'First' );
		$b = $this->page( 'Second' );
		$r = History::undo( $a['history_id'] );
		$this->assertWPError( $r );
		History::undo();
		History::undo();
	}
	public function test_history_files_not_in_database_and_secret_dir() {
		$p = $this->page( 'Persist' );
		$dir = History::dir();
		$this->assertDirectoryExists( $dir );
		$this->assertFileExists( $dir . '/index.json' );
		$this->assertStringContainsString( get_option( 'softochain_aib_history_token' ), $dir );
		History::undo();
	}
	public function test_pruning_keeps_newest() {
		$ids = array();
		$old = History::settings();
		update_option( 'softochain_aib_history_settings', array( 'max_entries' => 5, 'max_mb' => 500 ) );
		for ( $i = 0; $i < 8; $i++ ) {
			$ids[] = $this->page( 'Prune ' . $i );
		}
		$this->assertLessThanOrEqual( 5, count( History::index() ) );
		foreach ( $ids as $p ) {
			wp_delete_post( $p['id'], true );
		}
		update_option( 'softochain_aib_history_settings', $old );
	}
	public function test_failed_tool_leaves_audit_entry() {
		$r = Tools::run( 'update-page', array( 'id' => 999999, 'title' => 'x' ) );
		$this->assertWPError( $r );
		$idx  = History::index();
		$last = end( $idx );
		$this->assertSame( 'update-page', $last['ability'] );
	}
}
