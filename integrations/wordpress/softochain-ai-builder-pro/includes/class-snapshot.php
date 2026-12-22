<?php
/**
 * Snapshots of files and database tables, stored beside the free plugin's history and restored by Undo.
 *
 * Storage: the free plugin's History::dir() (a private folder outside the web root when possible, see
 * softochain-ai-builder/docs/SNAPSHOT-STORAGE.md). Each blob's SHA-256 is kept in the sealed manifest and
 * checked before use. Paths and table names read back from a manifest are validated again before Undo
 * touches anything. Table restores run in a transaction, by primary key, after a backup of the current
 * rows (recorded in the undo's own backup entry, so the restore can be reversed).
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
	 * Bytes written by the last table_before() call.
	 *
	 * @var int
	 */
	private static $last_bytes = 0;

	/**
	 * Folder holding the blobs of a step.
	 *
	 * @param string $id Entry id.
	 * @return string
	 */
	public static function blob_dir( $id ) {
		return History::blob_dir( $id );
	}

	/**
	 * Delete the blobs of a pruned step (History removes them too; kept for older History versions).
	 *
	 * @param string $id Entry id.
	 * @return void
	 */
	public static function drop_blobs( $id ) {
		if ( History::valid_id( (string) $id ) ) {
			Fs::rm( self::blob_dir( $id ) );
		}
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
		if ( ! Fs::put( $dir . $name, $data ) ) {
			return '';
		}
		return 'blobs/' . sanitize_file_name( $id ) . '/' . $name;
	}

	/**
	 * Read a blob named in a manifest and check its hash.
	 *
	 * @param array $c Change record.
	 * @return string|\WP_Error
	 */
	private static function read_blob( array $c ) {
		$path = History::blob_path( $c['blob'] ?? '' );
		if ( '' === $path ) {
			return new \WP_Error( 'softochain_aibp_blob_invalid', __( 'A saved copy has an invalid name, so it was not used.', 'softochain-ai-builder-pro' ), array( 'status' => 409 ) );
		}
		$data = Fs::get( $path );
		if ( false === $data || null === $data ) {
			return new \WP_Error( 'softochain_aibp_blob_missing', __( 'A saved copy is missing, so this step cannot be fully undone.', 'softochain-ai-builder-pro' ), array( 'status' => 410 ) );
		}
		if ( ! empty( $c['sha'] ) && ( ! is_string( $c['sha'] ) || ! hash_equals( $c['sha'], hash( 'sha256', $data ) ) ) ) {
			return new \WP_Error( 'softochain_aibp_blob_tampered', __( 'A saved copy was changed after it was written, so it was not used.', 'softochain-ai-builder-pro' ), array( 'status' => 409 ) );
		}
		return $data;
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
					'sha'  => hash( 'sha256', $data ),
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
	 * Is this a table name of this site that may be snapshotted or restored?
	 *
	 * @param mixed $table Table name.
	 * @return bool
	 */
	public static function valid_table( $table ) {
		global $wpdb;
		return is_string( $table ) && (bool) preg_match( '/^[A-Za-z0-9_$]{1,64}$/', $table ) && 0 === strpos( $table, $wpdb->prefix );
	}

	/**
	 * Is this a safe column name?
	 *
	 * @param mixed $col Column.
	 * @return bool
	 */
	public static function valid_col( $col ) {
		return is_string( $col ) && (bool) preg_match( '/^[A-Za-z0-9_$]{1,64}$/', $col );
	}

	/**
	 * Columns and primary key of a table.
	 *
	 * @param string $table Table name (validated).
	 * @return array { cols: string[], pk: string[] }
	 */
	private static function table_info( $table ) {
		global $wpdb;
		$rows = $wpdb->get_results( 'DESCRIBE `' . esc_sql( $table ) . '`', ARRAY_A ); // phpcs:ignore WordPress.DB
		$cols = array();
		$pk   = array();
		foreach ( (array) $rows as $r ) {
			$name = (string) ( $r['Field'] ?? ( $r['field'] ?? '' ) );
			if ( ! self::valid_col( $name ) ) {
				continue;
			}
			$cols[] = $name;
			if ( 'PRI' === strtoupper( (string) ( $r['Key'] ?? ( $r['key'] ?? '' ) ) ) ) {
				$pk[] = $name;
			}
		}
		return array(
			'cols' => $cols,
			'pk'   => $pk,
		);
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
		self::$last_bytes = 0;
		$key              = History::current_id() . '|db|' . $table;
		if ( isset( self::$seen[ $key ] ) ) {
			return true;
		}
		if ( ! self::valid_table( $table ) ) {
			return new \WP_Error( 'softochain_aibp_bad_table', __( 'That is not a table of this site.', 'softochain-ai-builder-pro' ), array( 'status' => 400 ) );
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
		$info  = self::table_info( $table );
		$order = $info['pk'] ? ' ORDER BY `' . implode( '`,`', $info['pk'] ) . '`' : '';
		$lines = array( wp_json_encode( array( 'table' => $table ) ) );
		$bytes = 0;
		$off   = 0;
		do {
			$rows = $wpdb->get_results( 'SELECT * FROM `' . esc_sql( $table ) . '`' . $order . ' LIMIT 500 OFFSET ' . (int) $off, ARRAY_A ); // phpcs:ignore WordPress.DB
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
		$data = implode( "\n", $lines );
		$blob = self::put_blob( $data );
		if ( '' === $blob && '' !== (string) History::current_id() ) {
			return new \WP_Error( 'softochain_aibp_snapshot_failed', sprintf( /* translators: %s: table name */ __( 'The copy of table %s could not be saved, so it was not changed.', 'softochain-ai-builder-pro' ), $table ), array( 'status' => 500 ) );
		}
		self::$seen[ $key ] = true;
		self::$last_bytes   = $bytes;
		$max_pk             = null;
		if ( 1 === count( $info['pk'] ) ) {
			$max_pk = $wpdb->get_var( 'SELECT MAX(`' . $info['pk'][0] . '`) FROM `' . esc_sql( $table ) . '`' ); // phpcs:ignore WordPress.DB
		}
		History::add_change(
			array(
				't'      => 'db_table',
				'table'  => $table,
				'blob'   => $blob,
				'sha'    => hash( 'sha256', $data ),
				'rows'   => count( $lines ) - 1,
				'cols'   => array_values( $info['cols'] ),
				'pk'     => $info['pk'],
				'max_pk' => $max_pk,
				'time'   => time(),
			)
		);
		return true;
	}

	/**
	 * Save every table of the site (for steps whose effect cannot be predicted). The byte budget covers all
	 * tables together.
	 *
	 * @return true|\WP_Error
	 */
	public static function dump_all() {
		$budget = Power::settings()['db_cap_mb'] * MB_IN_BYTES;
		$used   = 0;
		foreach ( self::site_tables() as $t ) {
			$left = $budget - $used;
			if ( $left <= 0 ) {
				return new \WP_Error( 'softochain_aibp_db_too_big', __( 'The database is larger than the snapshot limit, so nothing was changed. Raise the limit on the Power Mode screen.', 'softochain-ai-builder-pro' ), array( 'status' => 413 ) );
			}
			$r = self::table_before( $t, $left );
			if ( is_wp_error( $r ) ) {
				return $r;
			}
			$used += self::$last_bytes;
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
	 * Saved row back to raw values (strings or NULL).
	 *
	 * @param array $row Row as saved.
	 * @return array
	 */
	private static function decode_row( array $row ) {
		foreach ( $row as $k => $v ) {
			if ( is_array( $v ) && isset( $v['__b64'] ) && is_string( $v['__b64'] ) ) {
				$row[ $k ] = base64_decode( $v['__b64'] ); // phpcs:ignore WordPress.PHP.DiscouragedPHPFunctions.obfuscation_base64_decode
			} elseif ( is_array( $v ) ) {
				$row[ $k ] = null;
			} elseif ( null !== $v && ! is_string( $v ) ) {
				$row[ $k ] = (string) $v;
			}
		}
		return $row;
	}

	/**
	 * Files that the add-on never touches or restores: every place the history lives or lived, .git folders
	 * and the guard.
	 *
	 * @param string $path Absolute path.
	 * @return bool
	 */
	public static function protected_path( $path ) {
		$path = self::norm( $path );
		foreach ( History::protected_roots() as $root ) {
			if ( History::inside( $path, $root ) ) {
				return true;
			}
		}
		foreach ( array( '/.git/', '/mu-plugins/' . Guard::FILE ) as $d ) {
			if ( false !== stripos( $path . '/', $d ) ) {
				return true;
			}
		}
		return false;
	}

	/**
	 * Re-check a path read back from a manifest before writing or deleting it: absolute, no "." or ".."
	 * segments, inside ABSPATH or WP_CONTENT_DIR after resolving links, not a link, not wp-config.php,
	 * not protected.
	 *
	 * @param mixed $path Path from the manifest.
	 * @return string|\WP_Error Normalised path.
	 */
	public static function safe_target( $path ) {
		$bad = new \WP_Error( 'softochain_aibp_bad_path', __( 'A saved file path points outside the site or to a protected file, so it was not restored.', 'softochain-ai-builder-pro' ), array( 'status' => 409 ) );
		if ( ! is_string( $path ) || '' === $path || false !== strpos( $path, "\0" ) ) {
			return $bad;
		}
		$p = self::norm( $path );
		if ( ! preg_match( '#^([A-Za-z]:)?/#', $p ) || preg_match( '#(^|/)\.{1,2}(/|$)#', $p ) ) {
			return $bad;
		}
		$real = History::real( $p );
		$in   = false;
		foreach ( array( ABSPATH, WP_CONTENT_DIR ) as $root ) {
			$r = History::real( $root );
			if ( '' !== $r && History::inside( $real, $r ) && ( History::inside( $p, $r ) || History::inside( $p, self::norm( $root ) ) ) ) {
				$in = true;
			}
		}
		if ( ! $in || is_link( $p ) || 'wp-config.php' === strtolower( basename( $p ) ) || self::protected_path( $p ) || self::protected_path( $real ) ) {
			return $bad;
		}
		return $p;
	}

	/**
	 * Undo handler for file and database records.
	 *
	 * @param mixed $handled Previous result.
	 * @param array $c       Change.
	 * @return mixed
	 */
	public static function undo( $handled, $c ) {
		if ( null !== $handled || ! is_array( $c ) ) {
			return $handled;
		}
		switch ( $c['t'] ?? '' ) {
			case 'note':
				return true;
			case 'file':
				$target = self::safe_target( $c['path'] ?? '' );
				if ( is_wp_error( $target ) ) {
					return $target;
				}
				$data = self::read_blob( $c );
				if ( is_wp_error( $data ) ) {
					return $data;
				}
				self::file_before( $target ); // The current version goes into the undo's backup entry.
				wp_mkdir_p( dirname( $target ) );
				return false !== Fs::put( $target, $data );
			case 'file_created':
				$target = self::safe_target( $c['path'] ?? '' );
				if ( is_wp_error( $target ) ) {
					return $target;
				}
				if ( is_file( $target ) ) {
					self::file_before( $target );
					wp_delete_file( $target );
				}
				self::prune_empty_dirs( dirname( $target ) );
				return true;
			case 'db_table':
				return self::restore_table( $c );
			case 'db_table_created':
				global $wpdb;
				$table = $c['table'] ?? '';
				if ( ! self::valid_table( $table ) ) {
					return new \WP_Error( 'softochain_aibp_bad_table', __( 'A saved table name is not a table of this site, so it was not touched.', 'softochain-ai-builder-pro' ), array( 'status' => 409 ) );
				}
				if ( in_array( $table, self::site_tables(), true ) ) {
					History::warn( sprintf( 'Table %s was created by this step and has been dropped; its rows are not in the undo backup.', $table ) );
					$wpdb->query( 'DROP TABLE IF EXISTS `' . esc_sql( $table ) . '`' ); // phpcs:ignore WordPress.DB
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
	 * Rows the restore never touches, so a rewind can never lock the owner out or erase the history settings:
	 * our own options and users' Application Passwords and sessions.
	 *
	 * @param string $table Table.
	 * @param array  $row   Row.
	 * @return bool
	 */
	private static function keep_row( $table, array $row ) {
		global $wpdb;
		if ( $table === $wpdb->options ) {
			return 0 === strpos( (string) ( $row['option_name'] ?? '' ), 'softochain_aib' );
		}
		if ( $table === $wpdb->usermeta ) {
			return in_array( (string) ( $row['meta_key'] ?? '' ), array( '_application_passwords', 'session_tokens' ), true );
		}
		return false;
	}

	/**
	 * Key of a row by primary key.
	 *
	 * @param array    $row Row.
	 * @param string[] $pk  Primary key columns.
	 * @return string
	 */
	private static function pk_key( array $row, array $pk ) {
		$k = array();
		foreach ( $pk as $col ) {
			$k[] = null === ( $row[ $col ] ?? null ) ? "\0" : (string) $row[ $col ];
		}
		return implode( "\x1f", $k );
	}

	/**
	 * SQL condition matching a set of rows by primary key.
	 *
	 * @param array    $rows Rows (pk values).
	 * @param string[] $pk   Primary key columns (validated names).
	 * @return string
	 */
	private static function pk_where( array $rows, array $pk ) {
		global $wpdb;
		if ( 1 === count( $pk ) ) {
			$vals = array();
			foreach ( $rows as $r ) {
				$vals[] = $wpdb->prepare( '%s', (string) $r[ $pk[0] ] ); // phpcs:ignore WordPress.DB.PreparedSQL
			}
			return '`' . $pk[0] . '` IN (' . implode( ',', $vals ) . ')';
		}
		$ors = array();
		foreach ( $rows as $r ) {
			$and = array();
			foreach ( $pk as $col ) {
				$and[] = '`' . $col . '` = ' . $wpdb->prepare( '%s', (string) $r[ $col ] ); // phpcs:ignore WordPress.DB.PreparedSQL
			}
			$ors[] = '(' . implode( ' AND ', $and ) . ')';
		}
		return implode( ' OR ', $ors );
	}

	/**
	 * Is the database SQLite (the SQLite Database Integration drop-in)?
	 *
	 * @return bool
	 */
	private static function is_sqlite() {
		return ( defined( 'DB_ENGINE' ) && 'sqlite' === DB_ENGINE ) || defined( 'SQLITE_DB_DROPIN_VERSION' );
	}

	/**
	 * Put a table back as saved, inside a transaction:
	 *  - a fresh copy of the current rows is saved first (into the undo's backup entry);
	 *  - rows are matched by primary key: unchanged rows are left alone, changed ones replaced, missing ones
	 *    inserted, and rows added after the snapshot are reported and (by default) removed;
	 *  - any failed statement rolls the whole table back. MyISAM tables cannot roll back: a warning is added.
	 * Our own settings and Application Passwords are kept (see keep_row()).
	 *
	 * @param array $c Change.
	 * @return bool|\WP_Error
	 */
	private static function restore_table( array $c ) {
		global $wpdb;
		$table = $c['table'] ?? '';
		if ( ! self::valid_table( $table ) ) {
			return new \WP_Error( 'softochain_aibp_bad_table', __( 'A saved table name is not a table of this site, so it was not touched.', 'softochain-ai-builder-pro' ), array( 'status' => 409 ) );
		}
		$raw = self::read_blob( $c );
		if ( is_wp_error( $raw ) ) {
			return $raw;
		}
		$lines = explode( "\n", $raw );
		$head  = json_decode( (string) array_shift( $lines ), true );
		if ( ! is_array( $head ) || ( $head['table'] ?? '' ) !== $table ) {
			return new \WP_Error( 'softochain_aibp_blob_tampered', __( 'A saved database copy does not match its table, so it was not used.', 'softochain-ai-builder-pro' ), array( 'status' => 409 ) );
		}
		if ( ! in_array( $table, self::site_tables(), true ) ) {
			return new \WP_Error( 'softochain_aibp_table_missing', sprintf( /* translators: %s: table name */ __( 'The table %s no longer exists, so its saved rows cannot be put back.', 'softochain-ai-builder-pro' ), $table ), array( 'status' => 409 ) );
		}
		$info  = self::table_info( $table );
		$saved = array_values( array_filter( (array) ( $c['cols'] ?? array() ), array( __CLASS__, 'valid_col' ) ) );
		$cols  = array_values( array_intersect( $saved, $info['cols'] ) );
		if ( ! $cols ) {
			return new \WP_Error( 'softochain_aibp_schema', sprintf( /* translators: %s: table name */ __( 'The columns of table %s changed completely since the snapshot, so it was not restored.', 'softochain-ai-builder-pro' ), $table ), array( 'status' => 409 ) );
		}
		if ( count( $cols ) < count( $saved ) || count( $cols ) < count( $info['cols'] ) ) {
			History::warn( sprintf( 'Table %1$s: its columns changed since the snapshot; only the %2$d shared columns were restored.', $table, count( $cols ) ) );
		}
		$pk = ( $info['pk'] && ! array_diff( $info['pk'], $cols ) ) ? $info['pk'] : array();
		if ( ! $pk && in_array( $table, array( $wpdb->options, $wpdb->usermeta ), true ) ) {
			return new \WP_Error( 'softochain_aibp_schema', sprintf( /* translators: %s: table name */ __( 'Table %s has no usable primary key, so it was not restored (a full replace could remove your login and add-on settings).', 'softochain-ai-builder-pro' ), $table ), array( 'status' => 409 ) );
		}

		// 1. Back up the current rows so this restore can itself be undone.
		$backup = self::table_before( $table, 2 * Power::settings()['db_cap_mb'] * MB_IN_BYTES );
		if ( is_wp_error( $backup ) ) {
			return new \WP_Error( 'softochain_aibp_backup_failed', sprintf( /* translators: 1: table name, 2: reason */ __( 'Table %1$s was not restored because its current rows could not be backed up first: %2$s', 'softochain-ai-builder-pro' ), $table, $backup->get_error_message() ), array( 'status' => 507 ) );
		}
		if ( '' === (string) History::current_id() ) {
			History::warn( sprintf( 'Table %s was restored without a backup of its current rows (no history scope was active).', $table ) );
		}

		// 2. Saved rows.
		$snap = array();
		$all  = array();
		foreach ( $lines as $line ) {
			if ( '' === $line ) {
				continue;
			}
			$row = json_decode( $line, true );
			if ( ! is_array( $row ) ) {
				return new \WP_Error( 'softochain_aibp_blob_tampered', __( 'A saved database copy is damaged, so it was not used.', 'softochain-ai-builder-pro' ), array( 'status' => 409 ) );
			}
			$row = self::decode_row( $row );
			if ( self::keep_row( $table, $row ) ) {
				continue;
			}
			if ( $pk ) {
				$snap[ self::pk_key( $row, $pk ) ] = $row;
			} else {
				$all[] = $row;
			}
		}

		// 3. Compare with the current rows.
		$q       = '`' . esc_sql( $table ) . '`';
		$delete  = array();
		$newer   = array();
		$current = 0;
		if ( $pk ) {
			$order = ' ORDER BY `' . implode( '`,`', $pk ) . '`';
			$off   = 0;
			do {
				$rows = $wpdb->get_results( "SELECT * FROM $q$order LIMIT 500 OFFSET " . (int) $off, ARRAY_A ); // phpcs:ignore WordPress.DB
				foreach ( (array) $rows as $row ) {
					if ( self::keep_row( $table, $row ) ) {
						continue;
					}
					++$current;
					$k = self::pk_key( $row, $pk );
					if ( ! isset( $snap[ $k ] ) ) {
						$newer[] = $row;
						continue;
					}
					$same = true;
					foreach ( $cols as $col ) {
						$a = $snap[ $k ][ $col ] ?? null;
						$b = $row[ $col ] ?? null;
						if ( ( null === $a ) !== ( null === $b ) || (string) $a !== (string) $b ) {
							$same = false;
							break;
						}
					}
					if ( $same ) {
						unset( $snap[ $k ] ); // Unchanged: leave it alone.
					} else {
						$delete[] = $row;
					}
				}
				$off += 500;
			} while ( $rows && 500 === count( $rows ) );
		} else {
			$current = (int) $wpdb->get_var( "SELECT COUNT(*) FROM $q" ); // phpcs:ignore WordPress.DB
		}

		// 4. Rows added after the snapshot: report, and remove unless a filter says to keep them.
		$remove_newer = true;
		if ( $newer ) {
			/**
			 * Remove rows that were added after the snapshot (default true: Undo restores the exact saved state;
			 * the removed rows are in the undo's backup entry, so undoing that backup brings them back).
			 *
			 * @param bool   $remove Remove them.
			 * @param string $table  Table.
			 * @param int    $count  Number of rows.
			 */
			$remove_newer = (bool) apply_filters( 'softochain_aib_restore_remove_newer_rows', true, $table, count( $newer ) );
			$newest       = '';
			if ( 1 === count( $pk ) ) {
				$vals   = wp_list_pluck( $newer, $pk[0] );
				$newest = (string) ( is_numeric( reset( $vals ) ) ? max( array_map( 'floatval', $vals ) ) : max( array_map( 'strval', $vals ) ) );
			}
			History::warn(
				sprintf(
					'Table %1$s: %2$d row(s) were added after the snapshot (saved max %3$s = %4$s, newest now %5$s) and %6$s.',
					$table,
					count( $newer ),
					1 === count( $pk ) ? $pk[0] : 'key',
					isset( $c['max_pk'] ) && is_scalar( $c['max_pk'] ) ? (string) $c['max_pk'] : '?',
					'' !== $newest ? $newest : '?',
					$remove_newer ? 'were removed (they are kept in the undo backup)' : 'were kept'
				)
			);
		} elseif ( ! $pk && $current > count( $all ) ) {
			History::warn( sprintf( 'Table %1$s has no primary key: it now holds %2$d rows, %3$d more than the snapshot; all rows were replaced by the saved ones (the current rows are in the undo backup).', $table, $current, $current - count( $all ) ) );
		}

		// 5. Write, inside a transaction.
		if ( ! self::is_sqlite() ) {
			$engine = $wpdb->get_var( $wpdb->prepare( 'SELECT ENGINE FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = %s', $table ) ); // phpcs:ignore WordPress.DB
			if ( $engine && 'innodb' !== strtolower( (string) $engine ) ) {
				History::warn( sprintf( 'Table %1$s uses the %2$s engine, which cannot roll back: if the restore fails halfway the table may be incomplete (undo the backup entry to recover).', $table, $engine ) );
			}
		}
		$names = '`' . implode( '`,`', $cols ) . '`';
		$tx    = false !== $wpdb->query( 'START TRANSACTION' ); // phpcs:ignore WordPress.DB
		$fail  = '';
		$exec  = static function ( $sql ) use ( $wpdb, &$fail ) {
			if ( '' === $fail && false === $wpdb->query( $sql ) ) { // phpcs:ignore WordPress.DB
				$fail = $wpdb->last_error ? $wpdb->last_error : 'query failed';
			}
		};
		if ( $pk ) {
			$gone = $remove_newer ? array_merge( $delete, $newer ) : $delete;
			foreach ( array_chunk( $gone, 100 ) as $chunk ) {
				$exec( "DELETE FROM $q WHERE " . self::pk_where( $chunk, $pk ) );
			}
			$put = array_values( $snap );
		} else {
			$exec( "DELETE FROM $q" );
			$put = $all;
		}
		foreach ( array_chunk( $put, 100 ) as $chunk ) {
			$batch = array();
			foreach ( $chunk as $row ) {
				$vals = array();
				foreach ( $cols as $col ) {
					$v      = $row[ $col ] ?? null;
					$vals[] = null === $v ? 'NULL' : $wpdb->prepare( '%s', $v ); // phpcs:ignore WordPress.DB.PreparedSQL
				}
				$batch[] = '(' . implode( ',', $vals ) . ')';
			}
			$exec( "INSERT INTO $q ($names) VALUES " . implode( ',', $batch ) );
		}
		if ( '' !== $fail ) {
			if ( $tx ) {
				$wpdb->query( 'ROLLBACK' ); // phpcs:ignore WordPress.DB
			}
			wp_cache_flush();
			$msg = $tx
				/* translators: 1: table name, 2: database error */
				? __( 'Table %1$s could not be restored and was left unchanged: %2$s', 'softochain-ai-builder-pro' )
				/* translators: 1: table name, 2: database error */
				: __( 'Table %1$s could not be restored and may be incomplete (no transaction support); undo the backup entry to recover: %2$s', 'softochain-ai-builder-pro' );
			return new \WP_Error( 'softochain_aibp_restore_failed', sprintf( $msg, $table, mb_substr( $fail, 0, 200 ) ), array( 'status' => 500 ) );
		}
		if ( $tx ) {
			$wpdb->query( 'COMMIT' ); // phpcs:ignore WordPress.DB
		} else {
			History::warn( sprintf( 'Table %s was restored without a transaction (the database refused START TRANSACTION).', $table ) );
		}
		wp_cache_flush();
		return true;
	}

	/**
	 * Label (used in the restore preview: shows rows added since the snapshot, which Undo would remove).
	 *
	 * @param string $label Label.
	 * @param array  $c     Change.
	 * @return string
	 */
	public static function describe( $label, $c ) {
		global $wpdb;
		switch ( $c['t'] ?? '' ) {
			case 'file':
				return 'changed file ' . basename( (string) ( $c['path'] ?? '' ) );
			case 'file_created':
				return 'created file ' . basename( (string) ( $c['path'] ?? '' ) );
			case 'db_table':
				$table = $c['table'] ?? '';
				$out   = 'table ' . ( is_string( $table ) ? $table : '' ) . ' (' . (int) ( $c['rows'] ?? 0 ) . ' rows saved';
				if ( self::valid_table( $table ) && in_array( $table, self::site_tables(), true ) ) {
					$now  = (int) $wpdb->get_var( 'SELECT COUNT(*) FROM `' . esc_sql( $table ) . '`' ); // phpcs:ignore WordPress.DB
					$out .= ', ' . $now . ' now';
					$pk   = (array) ( $c['pk'] ?? array() );
					if ( 1 === count( $pk ) && self::valid_col( $pk[0] ) && isset( $c['max_pk'] ) && is_numeric( $c['max_pk'] ) ) {
						$newer = (int) $wpdb->get_var( $wpdb->prepare( 'SELECT COUNT(*) FROM `' . esc_sql( $table ) . '` WHERE `' . $pk[0] . '` > %d', (int) $c['max_pk'] ) ); // phpcs:ignore WordPress.DB
						if ( $newer ) {
							$out .= '; ' . $newer . ' row(s) added since then will be removed';
						}
					}
				}
				return $out . ')';
			case 'db_table_created':
				return 'new table ' . ( is_string( $c['table'] ?? null ) ? $c['table'] : '' );
		}
		return $label;
	}
}
