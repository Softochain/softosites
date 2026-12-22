<?php
require_once __DIR__ . '/Base.php';
use SoftoChain\AIBuilder\History;
use SoftoChain\AIBuilder\Tools;

class SnapshotStorageTest extends Base {
	private function page( $title ) {
		$r = Tools::run( 'create-page', array( 'title' => $title, 'content' => '<!-- wp:paragraph --><p>' . $title . '</p><!-- /wp:paragraph -->', 'status' => 'publish' ) );
		$this->assertNotWPError( $r );
		return $r;
	}
	private function ids() {
		return wp_list_pluck( History::index(), 'id' );
	}
	public function test_storage_folders_hold_deny_files() {
		$s = History::storage();
		$this->assertNotEmpty( $s['base'] );
		foreach ( array( $s['base'], History::dir() ) as $d ) {
			$this->assertFileExists( $d . 'index.php' );
			$this->assertFileExists( $d . 'web.config' );
			$ht = (string) file_get_contents( $d . '.htaccess' );
			$this->assertStringContainsString( 'Require all denied', $ht );
			$this->assertStringContainsString( 'Deny from all', $ht );
		}
		if ( $s['public'] ) {
			$this->assertStringContainsString( 'deny all', History::nginx_rule() );
		}
	}
	public function test_tampered_manifest_is_refused() {
		$p    = $this->page( 'Seal test' );
		$file = History::entry_dir( $p['history_id'] ) . 'manifest.json';
		$orig = (string) file_get_contents( $file );
		$w    = json_decode( $orig, true );
		$this->assertIsArray( $w );
		$this->assertArrayHasKey( 'sig', $w );
		$w['body'] .= ' ';
		file_put_contents( $file, wp_json_encode( $w ) );
		$r = History::undo();
		$this->assertWPError( $r );
		$this->assertSame( 'softochain_aib_integrity', $r->get_error_code() );
		$this->assertNotNull( get_post( $p['id'] ) );
		file_put_contents( $file, $orig );
		$this->assertNotWPError( History::undo() );
		$this->assertNull( get_post( $p['id'] ) );
	}
	public function test_blob_names_cannot_escape_the_store() {
		foreach ( array( '../index.json', 'blobs/../../wp-config.php', 'blobs/x/../../../a.bin', 'blobs/a/b.php', '/etc/passwd', 'blobs/a/abcdef123456.bin/../x', '' ) as $bad ) {
			$this->assertSame( '', History::blob_path( $bad ), $bad );
		}
		$ok = History::blob_path( 'blobs/20260101-000000-abcd12/abcdef123456.bin' );
		$this->assertStringStartsWith( History::dir(), $ok );
	}
	public function test_safe_unserialize_never_builds_objects() {
		$v = History::safe_unserialize( serialize( new ArrayObject( array( 1 ) ) ) ); // phpcs:ignore
		$this->assertNotInstanceOf( 'ArrayObject', $v );
		$this->assertSame( array( 'a' => 1 ), History::safe_unserialize( serialize( array( 'a' => 1 ) ) ) ); // phpcs:ignore
		$this->assertSame( 'plain', History::safe_unserialize( 'plain' ) );
		$this->assertFalse( History::safe_unserialize( 'b:0;' ) );
	}
	public function test_entry_bytes_count_blobs() {
		$p    = $this->page( 'Bytes test' );
		$id   = $p['history_id'];
		$base = History::entry_bytes( $id );
		$dir  = History::blob_dir( $id );
		wp_mkdir_p( $dir );
		file_put_contents( $dir . 'abcdef123456.bin', str_repeat( 'x', 5000 ) );
		$this->assertGreaterThanOrEqual( $base + 5000, History::entry_bytes( $id ) );
		unlink( $dir . 'abcdef123456.bin' );
		History::undo();
	}
	public function test_byte_cap_prunes_oldest_and_keeps_newest() {
		$limits = function ( $s ) {
			$s['max_mb'] = 10;
			return $s;
		};
		$big = function () {
			$id = History::current_id();
			if ( $id ) {
				$d = History::blob_dir( $id );
				wp_mkdir_p( $d );
				if ( ! is_file( $d . 'aaaaaa111111.bin' ) ) {
					$fh = fopen( $d . 'aaaaaa111111.bin', 'wb' );
					$mb = str_repeat( 'b', MB_IN_BYTES );
					for ( $i = 0; $i < 11; $i++ ) {
						fwrite( $fh, $mb );
					}
					fclose( $fh );
				}
			}
		};
		add_filter( 'softochain_aib_history_limits', $limits );
		add_action( 'save_post', $big );
		$a = $this->page( 'Big entry' );
		remove_action( 'save_post', $big );
		// Over the cap on its own, but it is the newest undoable entry: kept.
		$this->assertContains( $a['history_id'], $this->ids() );
		$b = $this->page( 'Small entry' );
		remove_filter( 'softochain_aib_history_limits', $limits );
		$this->assertNotContains( $a['history_id'], $this->ids() );
		$this->assertContains( $b['history_id'], $this->ids() );
		$this->assertDirectoryDoesNotExist( History::blob_dir( $a['history_id'] ) );
		History::undo();
		wp_delete_post( $a['id'], true );
	}
	public function test_undo_is_backed_up_and_can_be_reversed() {
		$p = $this->page( 'Backup original' );
		$this->assertNotWPError( Tools::run( 'update-page', array( 'id' => $p['id'], 'title' => 'Backup changed' ) ) );
		$u = History::undo();
		$this->assertNotWPError( $u );
		$this->assertSame( 'Backup original', get_post( $p['id'] )->post_title );
		$this->assertNotEmpty( $u['backup'] );
		$r = History::undo( $u['backup'] );
		$this->assertNotWPError( $r );
		$this->assertSame( 'Backup changed', get_post( $p['id'] )->post_title );
		$this->assertNotWPError( History::undo() );
		$this->assertNotWPError( History::undo() );
		$this->assertNull( get_post( $p['id'] ) );
	}
	public function test_snapshot_paths_are_confined() {
		if ( ! class_exists( 'SoftoChain\\AIBuilderPro\\Snapshot' ) ) {
			$this->markTestSkipped( 'Pro add-on not active.' );
		}
		$bad = array( '/etc/passwd', 'relative/file.php', ABSPATH . 'wp-config.php', WP_CONTENT_DIR . '/../../outside.php', WP_CONTENT_DIR . '/./x.php', History::dir() . 'index.json', "/tmp/a\0b" );
		foreach ( $bad as $p ) {
			$this->assertWPError( \SoftoChain\AIBuilderPro\Snapshot::safe_target( $p ) );
		}
		$this->assertNotWPError( \SoftoChain\AIBuilderPro\Snapshot::safe_target( WP_CONTENT_DIR . '/uploads/scaib-safe-target-test.txt' ) );
	}
	public function test_unsigned_guard_state_is_ignored() {
		if ( ! class_exists( 'SoftoChain\\AIBuilderPro\\Guard' ) ) {
			$this->markTestSkipped( 'Pro add-on not active.' );
		}
		$file = History::dir() . 'guard.json';
		$orig = is_file( $file ) ? file_get_contents( $file ) : null;
		file_put_contents( $file, wp_json_encode( array( 'watch' => array(), 'events' => array(), 'secret_hash' => hash( 'sha256', 'attacker' ) ) ) );
		$this->assertSame( '', \SoftoChain\AIBuilderPro\Guard::state()['secret_hash'] );
		null === $orig ? unlink( $file ) : file_put_contents( $file, $orig );
	}
}
