<?php
/**
 * Snapshots of files and database tables, stored beside the free plugin's history and restored by Undo.
 *
 * @package SoftoChain\AIBuilderPro
 */

namespace SoftoChain\AIBuilderPro;

use SoftoChain\AIBuilder\History;
use SoftoChain\AIBuilder\Fs;

defined( 'ABSPATH' ) || exit;

/**
 * Snapshot engine.
 */
class Snapshot {

	/**
	 * Seen in this step (path => true).
	 *
	 * @var array
	 */
	private static $seen = array();

	/**
	 * Saved copies of this step (step|path => blob).
	 *
	 * @var array
	 */
	private static $blobs = array();

	/**
	 * Blob holding the pre-change copy of a file in the running step ('' for a new file).
	 *
	 * @param string $path Absolute path.
	 * @return string
	 */
	public static function blob_for( $path ) {
		$k = History::current_id() . '|' . self::norm( $path );
		return self::$blobs[ $k ] ?? '';
	}

	/**
	 * Hooks.
	 *
	 * @return void
	 */
	public static function init() {
		add_filter( 'softochain_aib_undo_change', array( __CLASS__, 'undo' ), 20, 3 );
		add_filter( 'softochain_aib_describe_change', array( __CLASS__, 'describe' ), 20, 2 );
		add_action( 'softochain_aib_history_entry_removed', array( __CLASS__, 'drop_blobs' ) );
	}

	/**
	 * Folder holding the blobs of a step.
	 *
	 * @param string $id Entry id.
	 * @return string
	 */
	public static function blob_dir( $id ) {
		return History::dir() . 'blobs/' . sanitize_file_name( $id ) . '/';
	}

	/**
	 * Delete the blobs of a pruned step.
	 *
	 * @param string $id Entry id.
	 * @return void
	 */
	public static function drop_blobs( $id ) {
		Fs::rm( self::blob_dir( $id ) );
	}

	/**
	 * Normalise a path (forward slashes).
	 *
	 * @param string $p Path.
	 * @return string
	 */
	public static function norm( $p ) {
		return rtrim( str_replace( '\\', '/', (string) $p ), '/' );
	}

	/**
	 * Store a blob for the running step.
	 *
	 * @param string $data Data.
	 * @return string Path relative to the history folder.
	 */
	private static function put_blob( $data ) {
		$id = History::current_id();
		if ( '' === (string) $id ) {
			return '';
		}
		$dir = self::blob_dir( $id );
		wp_mkdir_p( $dir );
		$name = substr( md5( uniqid( '', true ) ), 0, 12 ) . '.bin';
		Fs::put( $dir . $name, $data );
		return 'blobs/' . sanitize_file_name( $id ) . '/' . $name;
	}

	/**
	 * Remember a file as it is now, before it changes. Call once before writing or deleting it.
	 *
	 * @param string $path Absolute path.
	 * @return bool True when recorded (or already recorded).
	 */
	public static function file_before( $path ) {
		$path = self::norm( $path );
		$key  = History::current_id() . '|' . $path;
		if ( isset( self::$seen[ $key ] ) ) {
			return true;
		}
		self::$seen[ $key ] = true;
		if ( is_file( $path ) ) {
			$data = Fs::get( $path );
			if ( false === $data || null === $data ) {
				return false;
			}
			$blob                = self::put_blob( $data );
			self::$blobs[ $key ] = $blob;
			return $blob && History::add_change(
				array(
					't'    => 'file',
					'path' => $path,
					'blob' => $blob,
					'size' => strlen( $data ),
				)
			);
		}
		return History::add_change(
			array(
				't'    => 'file_created',
				'path' => $path,
			)
		);
	}

	/**
	 * Tables of this site.
	 *
	 * @return string[]
	 */
	public static function site_tables() {
		global $wpdb;
		$like = $wpdb->esc_like( $wpdb->prefix ) . '%';
		$rows = $wpdb->get_col( $wpdb->prepare( 'SHOW TABLES LIKE %s', $like ) ); // phpcs:ignore WordPress.DB.DirectDatabaseQuery
		return is_array( $rows ) ? $rows : array();
	}

	/**
	 * Save one table (all rows) before it changes.
	 *
	 * @param string $table Table name.
	 * @param int    $cap   Byte cap.
	 * @return true|\WP_Error
	 */
	public static function table_before( $table, $cap = 0 ) {
		global $wpdb;
		$key = History::current_id() . '|db|' . $table;
		if ( isset( self::$seen[ $key ] ) ) {
			return true;
		}
		if ( ! in_array( $table, self::site_tables(), true ) ) {
			self::$seen[ $key ] = true;
			History::add_change(
				array(
					't'     => 'db_table_created',
					'table' => $table,
				)
			);
			return true;
		}
		$cap   = $cap ? $cap : Power::settings()['db_cap_mb'] * MB_IN_BYTES;
		$cols  = $wpdb->get_col( 'DESCRIBE `' . esc_sql( $table ) . '`' ); // phpcs:ignore WordPress.DB
		$lines = array( wp_json_encode( array( 'table' => $table ) ) );
		$bytes = 0;
		$off   = 0;
		$pk    = '';
		do {
			$rows = $wpdb->get_results( 'SELECT * FROM `' . esc_sql( $table ) . '` LIMIT 500 OFFSET ' . (int) $off, ARRAY_A ); // phpcs:ignore WordPress.DB
			foreach ( (array) $rows as $row ) {
				$line   = wp_json_encode( self::encode_row( $row ) );
				$bytes += strlen( $line );
				if ( $bytes > $cap ) {
					return new \WP_Error( 'softochain_aibp_db_too_big', sprintf( /* translators: %s: table name */ __( 'The table %s is larger than the snapshot limit, so it was not changed. Raise the limit on the Power Mode screen.', 'softochain-ai-builder-pro' ), $table ), array( 'status' => 413 ) );
				}
				$lines[] = $line;
			}
			$off += 500;
		} while ( $rows && 500 === count( $rows ) );
		self::$seen[ $key ] = true;
		$blob               = self::put_blob( implode( "\n", $lines ) );
		History::add_change(
			array(
				't'     => 'db_table',
				'table' => $table,
				'blob'  => $blob,
				'rows'  => count( $lines ) - 1,
				'cols'  => array_values( (array) $cols ),
			)
		);
		return true;
	}

	/**
	 * Save every table of the site (for steps whose effect cannot be predicted).
	 *
	 * @return true|\WP_Error
	 */
	public static function dump_all() {
		$budget = Power::settings()['db_cap_mb'] * MB_IN_BYTES;
		foreach ( self::site_tables() as $t ) {
			$r = self::table_before( $t, $budget );
			if ( is_wp_error( $r ) ) {
				return $r;
			}
		}
		return true;
	}

	/**
	 * Row to JSON-safe form (non UTF-8 values are base64 encoded).
	 *
	 * @param array $row Row.
	 * @return array
	 */
	private static function encode_row( array $row ) {
		foreach ( $row as $k => $v ) {
			if ( is_string( $v ) && ! mb_check_encoding( $v, 'UTF-8' ) ) {
				$row[ $k ] = array( '__b64' => base64_encode( $v ) ); // phpcs:ignore WordPress.PHP.DiscouragedPHPFunctions.obfuscation_base64_encode
			}
		}
		return $row;
	}

	/**
	 * Files that the add-on never touches or restores.
	 *
	 * @param string $path Absolute path.
	 * @return bool
	 */
	public static function protected_path( $path ) {
		$path = self::norm( $path );
		$hist = self::norm( dirname( dirname( rtrim( History::dir(), '/' ) ) ) );
		$deny = array( $hist . '/', '/.git/', '/mu-plugins/' . Guard::FILE );
		foreach ( $deny as $d ) {
			if ( false !== strpos( $path . '/', $d ) ) {
				return true;
			}
		}
		return false;
	}

	/**
	 * Undo handler for file and database records.
	 *
	 * @param mixed $handled Previous result.
	 * @param array $c       Change.
	 * @return mixed
	 */
	public static function undo( $handled, $c ) {
		if ( null !== $handled ) {
			return $handled;
		}
		switch ( $c['t'] ) {
			case 'note':
				return true;
			case 'file':
				$data = Fs::get( History::dir() . $c['blob'] );
				if ( false === $data || null === $data ) {
					return new \WP_Error( 'softochain_aibp_blob_missing', __( 'A saved file copy is missing, so this step cannot be fully undone.', 'softochain-ai-builder-pro' ) );
				}
				wp_mkdir_p( dirname( $c['path'] ) );
				return false !== Fs::put( $c['path'], $data );
			case 'file_created':
				if ( is_file( $c['path'] ) ) {
					wp_delete_file( $c['path'] );
				}
				self::prune_empty_dirs( dirname( $c['path'] ) );
				return true;
			case 'db_table':
				return self::restore_table( $c );
			case 'db_table_created':
				global $wpdb;
				if ( 0 === strpos( $c['table'], $wpdb->prefix ) ) {
					$wpdb->query( 'DROP TABLE IF EXISTS `' . esc_sql( $c['table'] ) . '`' ); // phpcs:ignore WordPress.DB
				}
				return true;
		}
		return null;
	}

	/**
	 * Remove empty folders inside generated-plugin space.
	 *
	 * @param string $dir Folder.
	 * @return void
	 */
	private static function prune_empty_dirs( $dir ) {
		$root = self::norm( Generator::root() );
		$dir  = self::norm( $dir );
		while ( 0 === strpos( $dir, $root . '/' ) && is_dir( $dir ) && ! array_diff( (array) scandir( $dir ), array( '.', '..' ) ) ) {
			Fs::rm( $dir );
			$dir = self::norm( dirname( $dir ) );
		}
	}

	/**
	 * Put a table back exactly as saved. Our own settings and Application Passwords are kept so a rewind
	 * can never lock the owner out or erase the history.
	 *
	 * @param array $c Change.
	 * @return bool|\WP_Error
	 */
	private static function restore_table( array $c ) {
		global $wpdb;
		$raw = Fs::get( History::dir() . $c['blob'] );
		if ( ! $raw ) {
			return new \WP_Error( 'softochain_aibp_blob_missing', __( 'A saved database copy is missing, so this step cannot be fully undone.', 'softochain-ai-builder-pro' ) );
		}
		$table = $c['table'];
		if ( 0 !== strpos( $table, $wpdb->prefix ) ) {
			return false;
		}
		$q    = '`' . esc_sql( $table ) . '`';
		$keep = array();
		if ( $table === $wpdb->options ) {
			$keep = (array) $wpdb->get_results( "SELECT option_name, option_value, autoload FROM $q WHERE option_name LIKE 'softochain\\_aib%'", ARRAY_A ); // phpcs:ignore WordPress.DB
		} elseif ( $table === $wpdb->usermeta ) {
			$keep = (array) $wpdb->get_results( "SELECT user_id, meta_key, meta_value FROM $q WHERE meta_key IN ('_application_passwords','session_tokens')", ARRAY_A ); // phpcs:ignore WordPress.DB
		}
		$wpdb->query( "DELETE FROM $q" ); // phpcs:ignore WordPress.DB
		$lines = explode( "\n", $raw );
		array_shift( $lines );
		$cols  = (array) $c['cols'];
		$batch = array();
		$flush = static function () use ( &$batch, $wpdb, $q, $cols ) {
			if ( ! $batch ) {
				return;
			}
			$names = '`' . implode( '`,`', array_map( 'esc_sql', $cols ) ) . '`';
			$wpdb->query( "INSERT INTO $q ($names) VALUES " . implode( ',', $batch ) ); // phpcs:ignore WordPress.DB
			$batch = array();
		};
		foreach ( $lines as $line ) {
			if ( '' === $line ) {
				continue;
			}
			$row  = json_decode( $line, true );
			$vals = array();
			foreach ( $cols as $col ) {
				$v = $row[ $col ] ?? null;
				if ( is_array( $v ) && isset( $v['__b64'] ) ) {
					$v = base64_decode( $v['__b64'] ); // phpcs:ignore WordPress.PHP.DiscouragedPHPFunctions.obfuscation_base64_decode
				}
				$vals[] = null === $v ? 'NULL' : $wpdb->prepare( '%s', $v ); // phpcs:ignore WordPress.DB.PreparedSQL
			}
			$batch[] = '(' . implode( ',', $vals ) . ')';
			if ( count( $batch ) >= 100 ) {
				$flush();
			}
		}
		$flush();
		if ( $keep && $table === $wpdb->options ) {
			$wpdb->query( "DELETE FROM $q WHERE option_name LIKE 'softochain\\_aib%'" ); // phpcs:ignore WordPress.DB
			foreach ( $keep as $r ) {
				$wpdb->insert( $table, $r ); // phpcs:ignore WordPress.DB
			}
		} elseif ( $keep && $table === $wpdb->usermeta ) {
			$wpdb->query( "DELETE FROM $q WHERE meta_key IN ('_application_passwords','session_tokens')" ); // phpcs:ignore WordPress.DB
			foreach ( $keep as $r ) {
				$wpdb->insert( $table, $r ); // phpcs:ignore WordPress.DB
			}
		}
		wp_cache_flush();
		return true;
	}

	/**
	 * Label.
	 *
	 * @param string $label Label.
	 * @param array  $c     Change.
	 * @return string
	 */
	public static function describe( $label, $c ) {
		switch ( $c['t'] ) {
			case 'file':
				return 'changed file ' . basename( $c['path'] );
			case 'file_created':
				return 'created file ' . basename( $c['path'] );
			case 'db_table':
				return 'table ' . $c['table'] . ' (' . (int) ( $c['rows'] ?? 0 ) . ' rows saved)';
			case 'db_table_created':
				return 'new table ' . $c['table'];
		}
		return $label;
	}
}
