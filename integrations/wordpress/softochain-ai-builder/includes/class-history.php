<?php
/**
 * Change history with undo and restore.
 *
 * Every mutating ability runs inside History::run(). While it runs, WordPress hooks record the
 * "before" state of the posts, post meta, options and terms it touches. The record is written as
 * files under <storage>/softochain-ai-builder/history/<token>/ (not in the database, so a restore of
 * the database can never erase the history). <storage> is a private folder outside the web root when
 * possible (see storage() and docs/SNAPSHOT-STORAGE.md). The index and every manifest are sealed with
 * an HMAC, so files changed outside WordPress are refused. Undo and Restore replay the records
 * backwards; every undo is itself recorded as a "backup" entry so it can be reversed.
 * Add-ons can record extra change types (files, database snapshots) with History::add_change()
 * and undo them through the `softochain_aib_undo_change` filter.
 *
 * @package SoftoChain\AIBuilder
 */

namespace SoftoChain\AIBuilder;

defined( 'ABSPATH' ) || exit;

/**
 * History store and recorder.
 */
class History {

	const SKIP_OPTIONS = '/^(_transient|_site_transient|softochain_aib_|cron$|rewrite_rules$|recently_activated$|action_scheduler|wc_admin|woocommerce_admin|woocommerce_meta_box|widget_|fresh_site|can_compress|auto_core_update|finished_)/';

	/**
	 * Active recorder.
	 *
	 * @var array|null
	 */
	private static $rec = null;

	/**
	 * Hooks.
	 *
	 * @return void
	 */
	public static function init() {
		add_action( 'wp_insert_post', array( __CLASS__, 'on_insert_post' ), 10, 3 );
		add_action( 'pre_post_update', array( __CLASS__, 'on_pre_update' ), 10, 1 );
		add_action( 'before_delete_post', array( __CLASS__, 'on_before_delete' ), 10, 1 );
		add_action( 'add_post_meta', array( __CLASS__, 'on_meta_add' ), 10, 1 );
		add_action( 'update_postmeta', array( __CLASS__, 'on_meta_update' ), 10, 4 );
		add_action( 'delete_post_meta', array( __CLASS__, 'on_meta_delete' ), 10, 2 );
		add_action( 'add_option', array( __CLASS__, 'on_option_add' ), 10, 1 );
		add_action( 'update_option', array( __CLASS__, 'on_option_update' ), 10, 2 );
		add_action( 'delete_option', array( __CLASS__, 'on_option_delete' ), 10, 1 );
		add_action( 'created_term', array( __CLASS__, 'on_term_created' ), 10, 3 );
		add_action( 'edit_term', array( __CLASS__, 'on_term_edit' ), 10, 3 );
		add_action( 'admin_notices', array( __CLASS__, 'storage_notice' ) );
	}

	/* ---------------------------------------------------------------- storage */

	const OPT_TOKEN   = 'softochain_aib_history_token';
	const OPT_STORAGE = 'softochain_aib_history_storage';
	const OPT_SUFFIX  = 'softochain_aib_history_suffix';
	const OPT_FORMAT  = 'softochain_aib_history_format';

	/**
	 * On-disk format: 2 = index, manifests and guard state are sealed with an HMAC.
	 */
	const FORMAT = 2;

	/**
	 * Folder (below the storage root) that holds the history.
	 */
	const SUB = 'softochain-ai-builder/history/';

	/**
	 * Marker written into the deny files so they can be refreshed.
	 */
	const DENY_MARK = 'softochain-aib-deny v2';

	/**
	 * Resolved storage for this request.
	 *
	 * @var array|null
	 */
	private static $storage = null;

	/**
	 * Warnings collected while undoing (rows newer than a snapshot, MyISAM tables, ...).
	 *
	 * @var string[]
	 */
	private static $warnings = array();

	/**
	 * Entries whose saved files failed the integrity check in this request (id => true).
	 *
	 * @var array
	 */
	private static $integrity = array();

	/**
	 * History folder of this site: <storage>/softochain-ai-builder/history/<token>/.
	 *
	 * @return string
	 */
	public static function dir() {
		$s = self::storage();
		return $s['base'] . self::token() . '/';
	}

	/**
	 * Unguessable per-site folder name.
	 *
	 * @return string
	 */
	private static function token() {
		$token = get_option( self::OPT_TOKEN );
		if ( ! is_string( $token ) || ! preg_match( '/^[a-z0-9]{12,64}$/', $token ) ) {
			$token = strtolower( wp_generate_password( 24, false ) );
			update_option( self::OPT_TOKEN, $token, false );
		}
		return $token;
	}

	/**
	 * Forward slashes, no trailing slash.
	 *
	 * @param string $p Path.
	 * @return string
	 */
	public static function norm( $p ) {
		return rtrim( str_replace( '\\', '/', (string) $p ), '/' );
	}

	/**
	 * Where the history lives. Order of preference:
	 *  1. the SOFTOCHAIN_AIB_PRIVATE_DIR constant or the `softochain_aib_private_dir` filter;
	 *  2. the place chosen earlier (kept so entries do not move around);
	 *  3. a private folder outside the web root (next to the WordPress folder);
	 *  4. a folder with a random name under uploads, with deny rules for Apache, IIS (and docs for nginx).
	 * When the place changes, existing entries are moved (the old uploads/softochain-ai-builder/history included).
	 *
	 * @return array { base: string (ends with /), kind: string, public: bool, root: string }
	 */
	public static function storage() {
		if ( null !== self::$storage ) {
			return self::$storage;
		}
		$token  = self::token();
		$stored = get_option( self::OPT_STORAGE, array() );
		$stored = is_array( $stored ) ? $stored : array();
		$legacy = self::uploads_dir() . '/' . self::SUB;

		$want = '';
		$kind = '';
		if ( defined( 'SOFTOCHAIN_AIB_PRIVATE_DIR' ) && is_string( SOFTOCHAIN_AIB_PRIVATE_DIR ) && '' !== SOFTOCHAIN_AIB_PRIVATE_DIR ) {
			$want = SOFTOCHAIN_AIB_PRIVATE_DIR;
			$kind = 'constant';
		}
		/**
		 * Folder for the undo history and Pro snapshots (full database copies). The plugin stores its files in
		 * softochain-ai-builder/history/ below it. Return '' for the automatic choice. Keep it outside the web root.
		 *
		 * @param string $dir Folder from SOFTOCHAIN_AIB_PRIVATE_DIR, or ''.
		 */
		$filtered = apply_filters( 'softochain_aib_private_dir', $want );
		if ( is_string( $filtered ) && '' !== $filtered && $filtered !== $want ) {
			$want = $filtered;
			$kind = 'filter';
		}

		$base = '';
		if ( '' !== $want ) {
			$cand = self::norm( $want ) . '/' . self::SUB;
			if ( self::usable( $cand ) ) {
				$base = $cand;
			}
		}
		if ( '' === $base && ! empty( $stored['base'] ) && in_array( $stored['kind'] ?? '', array( 'private', 'uploads', 'legacy' ), true ) ) {
			$retry = 'legacy' === $stored['kind'] && time() >= (int) ( $stored['retry_after'] ?? 0 );
			if ( ! $retry && self::usable( $stored['base'] ) ) {
				$base = $stored['base'];
				$kind = $stored['kind'];
			}
		}
		if ( '' === $base ) {
			list( $kind, $base ) = self::auto_base();
		}

		// Move entries from the previous place (or the pre-1.x uploads folder) to the new one.
		$from = ! empty( $stored['base'] ) ? (string) $stored['base'] : $legacy;
		$save = empty( $stored['base'] ) || $stored['base'] !== $base || ( $stored['kind'] ?? '' ) !== $kind;
		$fail = false;
		if ( $from !== $base && is_dir( $from . $token ) ) {
			if ( ! self::migrate( $from . $token, $base . $token ) ) {
				// Could not move: keep using the old place for now and try again tomorrow.
				$fail = true;
				$base = $from;
				$kind = $from === $legacy ? 'legacy' : ( $stored['kind'] ?? 'legacy' );
				$save = true;
			}
		}
		if ( ! $fail && $from !== $legacy && is_dir( $legacy . $token ) && $legacy !== $base ) {
			// Leftover copy of the old uploads folder (e.g. restored from a backup): fold it in.
			self::migrate( $legacy . $token, $base . $token );
		}

		$root          = self::norm( dirname( self::norm( $base ) ) ) . '/';
		self::$storage = array(
			'base'   => $base,
			'kind'   => $kind,
			'root'   => $root,
			'public' => self::is_public( $base ),
		);
		if ( $save ) {
			update_option(
				self::OPT_STORAGE,
				array(
					'base'        => $base,
					'kind'        => $kind,
					'retry_after' => $fail ? time() + DAY_IN_SECONDS : 0,
				),
				false
			);
		}
		wp_mkdir_p( $base . $token );
		self::protect( $root );
		self::protect( $base );
		self::protect( $base . $token . '/' );
		if ( is_dir( $legacy ) && $legacy !== $base ) {
			self::protect( self::norm( dirname( self::norm( $legacy ) ) ) . '/' );
			self::protect( $legacy );
		}
		if ( (int) get_option( self::OPT_FORMAT, 1 ) < self::FORMAT ) {
			self::upgrade_format( $base . $token . '/' );
			update_option( self::OPT_FORMAT, self::FORMAT, false );
		}
		return self::$storage;
	}

	/**
	 * Forget the resolved storage (tests, or after changing the constant/filter).
	 *
	 * @return void
	 */
	public static function reset_storage() {
		self::$storage   = null;
		self::$integrity = array();
	}

	/**
	 * Uploads base folder (no trailing slash).
	 *
	 * @return string
	 */
	private static function uploads_dir() {
		$up = wp_upload_dir( null, false );
		return self::norm( $up['basedir'] );
	}

	/**
	 * Automatic place: a private folder outside the web root when possible, else a random folder under uploads.
	 *
	 * @return array [ kind, base ]
	 */
	private static function auto_base() {
		$parent = self::norm( dirname( self::norm( dirname( self::norm( WP_CONTENT_DIR ) ) ) ) );
		$cands  = array();
		if ( is_dir( $parent . '/private' ) ) {
			$cands[] = $parent . '/private/softochain-private'; // Hestia/Vesta keep a per-domain "private" folder here.
		}
		$cands[] = $parent . '/softochain-private';
		/**
		 * Candidate private folders (outside the web root), tried in order.
		 *
		 * @param string[] $cands Folders.
		 */
		$cands = (array) apply_filters( 'softochain_aib_private_dir_candidates', $cands );
		foreach ( $cands as $c ) {
			if ( ! is_string( $c ) || '' === $c ) {
				continue;
			}
			$base = self::norm( $c ) . '/' . self::SUB;
			if ( ! self::is_public( $base ) && self::usable( $base ) ) {
				return array( 'private', $base );
			}
		}
		$suffix = get_option( self::OPT_SUFFIX );
		if ( ! is_string( $suffix ) || ! preg_match( '/^[a-z0-9]{16,40}$/', $suffix ) ) {
			$suffix = strtolower( wp_generate_password( 20, false ) );
			update_option( self::OPT_SUFFIX, $suffix, false );
		}
		$base = self::uploads_dir() . '/softochain-ai-builder-' . $suffix . '/history/';
		wp_mkdir_p( $base );
		return array( 'uploads', $base );
	}

	/**
	 * Can the folder be created and written?
	 *
	 * @param string $dir Folder.
	 * @return bool
	 */
	private static function usable( $dir ) {
		$dir = (string) $dir;
		if ( '' === $dir || false !== strpos( $dir, "\0" ) || preg_match( '#(^|/)\.\.(/|$)#', str_replace( '\\', '/', $dir ) ) ) {
			return false;
		}
		if ( ! @is_dir( $dir ) && ! @wp_mkdir_p( $dir ) ) { // phpcs:ignore WordPress.PHP.NoSilencedErrors -- open_basedir may forbid it.
			return false;
		}
		return @is_dir( $dir ) && wp_is_writable( $dir ); // phpcs:ignore WordPress.PHP.NoSilencedErrors
	}

	/**
	 * Is a folder inside the web root (so a web server could serve it)?
	 *
	 * @param string $dir Folder.
	 * @return bool
	 */
	public static function is_public( $dir ) {
		$dir   = self::real( $dir );
		$roots = array( self::real( ABSPATH ), self::real( WP_CONTENT_DIR ), self::real( self::uploads_dir() ) );
		if ( ! empty( $_SERVER['DOCUMENT_ROOT'] ) && is_string( $_SERVER['DOCUMENT_ROOT'] ) ) {
			$roots[] = self::real( sanitize_text_field( wp_unslash( $_SERVER['DOCUMENT_ROOT'] ) ) );
		}
		foreach ( array_filter( $roots ) as $r ) {
			if ( self::inside( $dir, $r ) ) {
				return true;
			}
		}
		// A folder that holds a front controller is most likely a web root too (checked from the storage root
		// upwards; the plugin's own folders below it hold an index.php on purpose).
		$p   = $dir;
		$sub = '/' . rtrim( self::SUB, '/' );
		if ( strlen( $p ) > strlen( $sub ) && substr( $p, -strlen( $sub ) ) === $sub ) {
			$p = substr( $p, 0, -strlen( $sub ) );
		}
		for ( $i = 0; $i < 3 && '' !== $p; $i++ ) {
			if ( @is_file( $p . '/index.php' ) || @is_file( $p . '/.htaccess' ) ) { // phpcs:ignore WordPress.PHP.NoSilencedErrors
				return true;
			}
			$up = self::norm( dirname( $p ) );
			if ( $up === $p ) {
				break;
			}
			$p = $up;
		}
		return false;
	}

	/**
	 * Real path of a folder, or of its nearest existing parent plus the rest.
	 *
	 * @param string $p Path.
	 * @return string
	 */
	public static function real( $p ) {
		$p    = self::norm( $p );
		$tail = '';
		for ( $i = 0; $i < 64 && '' !== $p; $i++ ) {
			$r = @realpath( $p ); // phpcs:ignore WordPress.PHP.NoSilencedErrors
			if ( false !== $r ) {
				return self::norm( $r ) . $tail;
			}
			$tail = '/' . basename( $p ) . $tail;
			$up   = self::norm( dirname( $p ) );
			if ( $up === $p ) {
				break;
			}
			$p = $up;
		}
		return self::norm( $p ) . $tail;
	}

	/**
	 * Is a path equal to or below a folder (case-insensitive on Windows)?
	 *
	 * @param string $path Path.
	 * @param string $dir  Folder.
	 * @return bool
	 */
	public static function inside( $path, $dir ) {
		$path = self::norm( $path ) . '/';
		$dir  = self::norm( $dir ) . '/';
		if ( '/' === $dir ) {
			return false;
		}
		if ( 'Windows' === PHP_OS_FAMILY ) {
			$path = strtolower( $path );
			$dir  = strtolower( $dir );
		}
		return 0 === strpos( $path, $dir );
	}

	/**
	 * Folders that agents must never read or write (all places the history lives or lived).
	 *
	 * @return string[]
	 */
	public static function protected_roots() {
		$s     = self::storage();
		$roots = array( $s['root'], self::uploads_dir() . '/softochain-ai-builder/' );
		$st    = get_option( self::OPT_STORAGE, array() );
		if ( is_array( $st ) && ! empty( $st['base'] ) ) {
			$roots[] = self::norm( dirname( self::norm( $st['base'] ) ) ) . '/';
		}
		$out = array();
		foreach ( $roots as $r ) {
			$out[] = self::norm( $r ) . '/';
			$out[] = self::real( $r ) . '/';
		}
		return array_values( array_unique( $out ) );
	}

	/**
	 * Put deny files in a folder: index.php, .htaccess (Apache 2.2 and 2.4) and web.config (IIS). nginx ignores
	 * them; see docs/SNAPSHOT-STORAGE.md for the nginx rule.
	 *
	 * @param string $dir Folder.
	 * @return void
	 */
	private static function protect( $dir ) {
		$dir = self::norm( $dir ) . '/';
		if ( ! @is_dir( $dir ) ) { // phpcs:ignore WordPress.PHP.NoSilencedErrors
			return;
		}
		if ( ! is_file( $dir . 'index.php' ) ) {
			Fs::put( $dir . 'index.php', "<?php\n// Silence is golden.\n" );
		}
		$ht = is_file( $dir . '.htaccess' ) ? (string) Fs::get( $dir . '.htaccess' ) : '';
		if ( false === strpos( $ht, self::DENY_MARK ) ) {
			Fs::put(
				$dir . '.htaccess',
				'# ' . self::DENY_MARK . "\n"
				. "<IfModule mod_authz_core.c>\n\tRequire all denied\n</IfModule>\n"
				. "<IfModule !mod_authz_core.c>\n\tOrder allow,deny\n\tDeny from all\n</IfModule>\n"
			);
		}
		if ( ! is_file( $dir . 'web.config' ) ) {
			Fs::put(
				$dir . 'web.config',
				'<?xml version="1.0" encoding="UTF-8"?>' . "\n<!-- " . self::DENY_MARK . " -->\n<configuration>\n\t<system.webServer>\n"
				. "\t\t<security>\n\t\t\t<authorization>\n\t\t\t\t<remove users=\"*\" roles=\"\" verbs=\"\" />\n\t\t\t\t<add accessType=\"Deny\" users=\"*\" />\n\t\t\t</authorization>\n"
				. "\t\t\t<requestFiltering>\n\t\t\t\t<fileExtensions allowUnlisted=\"false\" />\n\t\t\t</requestFiltering>\n\t\t</security>\n"
				. "\t</system.webServer>\n</configuration>\n"
			);
		}
	}

	/**
	 * Move a history folder. Tries a rename first, then a copy (existing files at the target are kept).
	 *
	 * @param string $from Old token folder.
	 * @param string $to   New token folder.
	 * @return bool
	 */
	private static function migrate( $from, $to ) {
		$from = self::norm( $from );
		$to   = self::norm( $to );
		if ( ! is_dir( $from ) || self::norm( self::real( $from ) ) === self::norm( self::real( $to ) ) ) {
			return true;
		}
		$old_raw = Fs::get( $from . '/index.json' );
		if ( ! file_exists( $to ) ) {
			wp_mkdir_p( dirname( $to ) );
			if ( @rename( $from, $to ) ) { // phpcs:ignore WordPress.WP.AlternativeFunctions, WordPress.PHP.NoSilencedErrors
				return true;
			}
		}
		$new_raw = Fs::get( $to . '/index.json' );
		if ( ! Fs::copy_dir( $from, $to, false ) ) {
			return false;
		}
		// Both places had entries: merge the two indexes (by id, oldest first).
		if ( $old_raw && $new_raw ) {
			$a    = self::unseal( 'index', $old_raw, true );
			$b    = self::unseal( 'index', $new_raw, true );
			$byid = array();
			foreach ( array_merge( is_array( $a ) ? $a : array(), is_array( $b ) ? $b : array() ) as $e ) {
				if ( is_array( $e ) && isset( $e['id'] ) ) {
					$byid[ (string) $e['id'] ] = $e;
				}
			}
			uasort(
				$byid,
				static function ( $x, $y ) {
					return (int) ( $x['time'] ?? 0 ) <=> (int) ( $y['time'] ?? 0 );
				}
			);
			// Unsigned (legacy) entries are re-sealed by upgrade_format(); signed ones keep their seal.
			Fs::put_atomic( $to . '/index.json', self::seal( 'index', array_values( $byid ) ) );
		}
		Fs::rm( $from );
		return true;
	}

	/**
	 * One-time upgrade of a format-1 folder: seal the index and every manifest. Files that were written before the
	 * upgrade are trusted once (they lived where the plugin put them); anything unsigned after that is refused.
	 *
	 * @param string $dir Token folder.
	 * @return void
	 */
	private static function upgrade_format( $dir ) {
		if ( ! is_dir( $dir ) ) {
			return;
		}
		$raw = Fs::get( $dir . 'index.json' );
		if ( $raw ) {
			$list = self::unseal( 'index', $raw, true );
			if ( is_array( $list ) ) {
				Fs::put_atomic( $dir . 'index.json', self::seal( 'index', array_values( $list ) ) );
			}
		}
		foreach ( (array) scandir( $dir ) as $name ) {
			if ( ! self::valid_id( $name ) || ! is_file( $dir . $name . '/manifest.json' ) ) {
				continue;
			}
			$m = self::unseal( 'manifest:' . $name, (string) Fs::get( $dir . $name . '/manifest.json' ), true );
			if ( is_array( $m ) ) {
				Fs::put_atomic( $dir . $name . '/manifest.json', self::seal( 'manifest:' . $name, $m ) );
			}
		}
	}

	/**
	 * Key for sealing history files (derived from the site's AUTH salt; changing the salts invalidates the seals).
	 *
	 * @return string
	 */
	public static function mac_key() {
		return hash_hmac( 'sha256', 'softochain-aib-history-v2', wp_salt( 'auth' ) );
	}

	/**
	 * HMAC of a named body.
	 *
	 * @param string $name Name the body is bound to (e.g. "manifest:<id>").
	 * @param string $body Body.
	 * @return string
	 */
	public static function mac( $name, $body ) {
		return hash_hmac( 'sha256', $name . "\n" . $body, self::mac_key() );
	}

	/**
	 * Seal data: {"v":2,"sig":HMAC,"body":"<json>"}.
	 *
	 * @param string $name Name.
	 * @param mixed  $data Data.
	 * @return string
	 */
	public static function seal( $name, $data ) {
		$body = (string) wp_json_encode( $data );
		return (string) wp_json_encode(
			array(
				'v'    => self::FORMAT,
				'sig'  => self::mac( $name, $body ),
				'body' => $body,
			)
		);
	}

	/**
	 * Read sealed data.
	 *
	 * @param string $name         Name.
	 * @param string $raw          File content.
	 * @param bool   $allow_legacy Accept unsigned format-1 JSON (only during the one-time upgrade).
	 * @return array|null|false Data, null when empty, false when the seal is wrong or missing.
	 */
	public static function unseal( $name, $raw, $allow_legacy = false ) {
		if ( ! is_string( $raw ) || '' === $raw ) {
			return null;
		}
		$w = json_decode( $raw, true );
		if ( is_array( $w ) && isset( $w['sig'], $w['body'] ) && is_string( $w['sig'] ) && is_string( $w['body'] ) ) {
			if ( ! hash_equals( self::mac( $name, $w['body'] ), $w['sig'] ) ) {
				return false;
			}
			$d = json_decode( $w['body'], true );
			return is_array( $d ) ? $d : false;
		}
		return ( $allow_legacy && is_array( $w ) ) ? $w : false;
	}

	/**
	 * Is this an entry id (Ymd-His-xxxxxx)?
	 *
	 * @param string $id Id.
	 * @return bool
	 */
	public static function valid_id( $id ) {
		return is_string( $id ) && (bool) preg_match( '/^\d{8}-\d{6}-[a-z0-9]{4,12}$/', $id );
	}

	/**
	 * Entry folder.
	 *
	 * @param string $id Entry id.
	 * @return string
	 */
	public static function entry_dir( $id ) {
		return self::dir() . sanitize_file_name( $id ) . '/';
	}

	/**
	 * Folder holding the snapshot blobs of an entry (written by the Pro add-on).
	 *
	 * @param string $id Entry id.
	 * @return string
	 */
	public static function blob_dir( $id ) {
		return self::dir() . 'blobs/' . sanitize_file_name( $id ) . '/';
	}

	/**
	 * Absolute path of a blob named in a manifest, or '' when the name is not a blob of this store.
	 *
	 * @param string $rel Relative name ("blobs/<id>/<name>.bin").
	 * @return string
	 */
	public static function blob_path( $rel ) {
		if ( ! is_string( $rel ) || ! preg_match( '#^blobs/[A-Za-z0-9-]{1,40}/[A-Za-z0-9]{6,40}\.bin$#', $rel ) ) {
			return '';
		}
		return self::dir() . $rel;
	}

	/**
	 * Bytes used by an entry, snapshot blobs included.
	 *
	 * @param string $id Entry id.
	 * @return int
	 */
	public static function entry_bytes( $id ) {
		return Fs::size( self::entry_dir( $id ) ) + Fs::size( self::blob_dir( $id ) );
	}

	/**
	 * Index (summaries, oldest first).
	 *
	 * @return array
	 */
	public static function index() {
		$file = self::dir() . 'index.json';
		$list = self::unseal( 'index', Fs::get( $file ) );
		if ( false === $list ) {
			// Changed outside WordPress (or the salts changed): do not trust it. Keep it aside for inspection.
			self::$integrity['index'] = true;
			@rename( $file, $file . '.untrusted-' . time() ); // phpcs:ignore WordPress.WP.AlternativeFunctions, WordPress.PHP.NoSilencedErrors
			return array();
		}
		return is_array( $list ) ? array_values( array_filter( $list, 'is_array' ) ) : array();
	}

	/**
	 * Save the index.
	 *
	 * @param array $list Entries.
	 * @return void
	 */
	private static function save_index( array $list ) {
		Fs::put_atomic( self::dir() . 'index.json', self::seal( 'index', array_values( $list ) ) );
	}

	/**
	 * Load an entry manifest (only when its seal is valid).
	 *
	 * @param string $id Entry id.
	 * @return array|null
	 */
	public static function manifest( $id ) {
		if ( ! self::valid_id( $id ) ) {
			return null;
		}
		$m = self::unseal( 'manifest:' . $id, Fs::get( self::entry_dir( $id ) . 'manifest.json' ) );
		if ( false === $m ) {
			self::$integrity[ $id ] = true;
			return null;
		}
		return is_array( $m ) ? $m : null;
	}

	/**
	 * Settings. Constants SOFTOCHAIN_AIB_HISTORY_MAX_MB, SOFTOCHAIN_AIB_HISTORY_MAX_ENTRIES and
	 * SOFTOCHAIN_AIB_HISTORY_MAX_DAYS override the saved values.
	 *
	 * @return array { max_entries: int, max_mb: int (total, blobs included), max_days: int (0 = no age limit) }
	 */
	public static function settings() {
		$s = get_option( 'softochain_aib_history_settings', array() );
		$s = wp_parse_args(
			is_array( $s ) ? $s : array(),
			array(
				'max_entries' => 200,
				'max_mb'      => 500,
				'max_days'    => 90,
			)
		);
		foreach ( array(
			'max_mb'      => 'SOFTOCHAIN_AIB_HISTORY_MAX_MB',
			'max_entries' => 'SOFTOCHAIN_AIB_HISTORY_MAX_ENTRIES',
			'max_days'    => 'SOFTOCHAIN_AIB_HISTORY_MAX_DAYS',
		) as $k => $const ) {
			if ( defined( $const ) ) {
				$s[ $k ] = (int) constant( $const );
			}
		}
		/**
		 * History limits.
		 *
		 * @param array $s Limits.
		 */
		$s                = (array) apply_filters( 'softochain_aib_history_limits', $s );
		$s['max_entries'] = max( 5, min( 5000, (int) ( $s['max_entries'] ?? 200 ) ) );
		$s['max_mb']      = max( 10, min( 20000, (int) ( $s['max_mb'] ?? 500 ) ) );
		$s['max_days']    = max( 0, min( 3650, (int) ( $s['max_days'] ?? 90 ) ) );
		return $s;
	}

	/**
	 * Admin notice when the history (which can hold full database copies) sits inside the web root.
	 *
	 * @return void
	 */
	public static function storage_notice() {
		if ( ! current_user_can( 'manage_options' ) || ! function_exists( 'get_current_screen' ) ) {
			return;
		}
		$screen = get_current_screen();
		if ( ! $screen || false === strpos( (string) $screen->id, 'softochain' ) ) {
			return;
		}
		$s = self::storage();
		if ( empty( $s['public'] ) ) {
			return;
		}
		$rule = self::nginx_rule();
		echo '<div class="notice notice-warning"><p><strong>' . esc_html__( 'SoftoChain AI Builder: the undo history is stored inside the web root.', 'softochain-ai-builder' ) . '</strong> '
			. esc_html__( 'It can hold full copies of your database. Apache and IIS are blocked by the files the plugin writes, but nginx ignores them. Add this rule to the server block (before the PHP location), or set SOFTOCHAIN_AIB_PRIVATE_DIR in wp-config.php to a folder outside the web root:', 'softochain-ai-builder' )
			. '</p><p><code>' . esc_html( $rule ) . '</code></p></div>';
	}

	/**
	 * The nginx rule that blocks the storage folder (when it is under the web root).
	 *
	 * @return string
	 */
	public static function nginx_rule() {
		$s    = self::storage();
		$up   = wp_upload_dir( null, false );
		$path = '/wp-content/uploads/softochain-ai-builder/';
		$root = self::norm( $s['root'] );
		$upd  = self::uploads_dir();
		if ( self::inside( $root, $upd ) ) {
			$url  = (string) wp_parse_url( $up['baseurl'], PHP_URL_PATH );
			$path = rtrim( $url, '/' ) . '/' . ltrim( substr( $root, strlen( $upd ) ), '/' ) . '/';
		}
		return 'location ^~ ' . $path . ' { deny all; return 404; }';
	}

	/**
	 * Add a warning to the result of the running undo.
	 *
	 * @param string $msg Message.
	 * @return void
	 */
	public static function warn( $msg ) {
		self::$warnings[] = (string) $msg;
	}

	/**
	 * Did a saved file of this entry fail its integrity check?
	 *
	 * @param string $id Entry id.
	 * @return bool
	 */
	public static function integrity_failed( $id ) {
		return ! empty( self::$integrity[ $id ] );
	}

	/* ---------------------------------------------------------------- running */

	/**
	 * Run a callback inside a history scope.
	 *
	 * @param string   $ability Ability name.
	 * @param array    $input   Input (secrets are scrubbed before saving).
	 * @param callable $fn      Callback.
	 * @param string   $mode    "write" (record changes) or "read" (audit only).
	 * @return mixed
	 */
	public static function run( $ability, array $input, callable $fn, $mode = 'write' ) {
		if ( null !== self::$rec ) {
			return call_user_func( $fn ); // Nested call: the outer scope records it.
		}
		$id        = gmdate( 'Ymd-His' ) . '-' . strtolower( wp_generate_password( 6, false ) );
		self::$rec = array(
			'changes' => array(),
			'seen'    => array(),
			'id'      => $id,
			'ability' => $ability,
			'input'   => $input,
		);
		self::arm_crash_save();
		$error     = null;
		try {
			$result = call_user_func( $fn );
		} catch ( \Throwable $e ) {
			$error  = $e->getMessage();
			$result = new \WP_Error( 'softochain_aib_exception', $error, array( 'status' => 500 ) );
		}
		$rec       = self::$rec;
		self::$rec = null;

		$failed = is_wp_error( $result );
		if ( 'write' === $mode && ! empty( $rec['changes'] ) ) {
			self::save_entry( $id, $ability, $input, $rec['changes'], $failed ? 'partial' : 'done' );
			if ( is_array( $result ) ) {
				$result['history_id'] = $id;
			} elseif ( is_wp_error( $result ) ) {
				$data               = (array) $result->get_error_data();
				$data['history_id'] = $id;
				$result->add_data( $data );
			}
		} else {
			self::save_audit( $id, $ability, $input, $failed ? 'error' : 'ok', $failed ? $result->get_error_message() : '' );
		}
		return $result;
	}

	/**
	 * Add a change to the active recorder (used by add-ons).
	 *
	 * @param array $change Change record with at least a "t" (type) key.
	 * @return bool False when no recorder is active.
	 */
	public static function add_change( array $change ) {
		if ( null === self::$rec ) {
			return false;
		}
		self::$rec['changes'][] = $change;
		return true;
	}

	/**
	 * If a step dies without returning (fatal error, exit), keep what it changed so it can still be undone.
	 *
	 * @return void
	 */
	private static function arm_crash_save() {
		static $armed = false;
		if ( $armed ) {
			return;
		}
		$armed = true;
		register_shutdown_function(
			static function () {
				if ( null !== self::$rec && ! empty( self::$rec['changes'] ) ) {
					$rec       = self::$rec;
					self::$rec = null;
					self::save_entry( $rec['id'], $rec['ability'], $rec['input'], $rec['changes'], 'partial' );
				}
			}
		);
	}

	/**
	 * Write an audit-only line for something that happened outside a tool call (e.g. an automatic rollback).
	 *
	 * @param string $name Short name.
	 * @param array  $data Details (secrets are scrubbed).
	 * @return void
	 */
	public static function log_event( $name, array $data = array() ) {
		$id = gmdate( 'Ymd-His' ) . '-' . strtolower( wp_generate_password( 6, false ) );
		self::save_audit( $id, sanitize_key( $name ), $data, 'ok', isset( $data['error'] ) ? (string) $data['error'] : '' );
	}

	/**
	 * Change the status of an entry (used by add-on safety nets, e.g. after an automatic rollback).
	 *
	 * @param string $id     Entry id.
	 * @param string $status New status.
	 * @return bool
	 */
	public static function mark_status( $id, $status ) {
		$list = self::index();
		foreach ( $list as $i => $e ) {
			if ( $e['id'] === $id ) {
				$list[ $i ]['status'] = sanitize_key( $status );
				self::save_index( $list );
				return true;
			}
		}
		return false;
	}

	/**
	 * Id of the running scope.
	 *
	 * @return string
	 */
	public static function current_id() {
		return self::$rec ? self::$rec['id'] : '';
	}

	/**
	 * Scrub secrets and shorten.
	 *
	 * @param array $input Input.
	 * @return string
	 */
	private static function summarize( array $input ) {
		$clean = array();
		foreach ( $input as $k => $v ) {
			if ( preg_match( '/key|secret|password|token/i', (string) $k ) ) {
				$clean[ $k ] = '***';
			} else {
				$clean[ $k ] = $v;
			}
		}
		$json = wp_json_encode( $clean );
		return is_string( $json ) ? mb_substr( $json, 0, 1500 ) : '';
	}

	/**
	 * Who is acting.
	 *
	 * @return array
	 */
	private static function actor() {
		$user  = wp_get_current_user();
		$agent = '';
		if ( isset( $_SERVER['HTTP_USER_AGENT'] ) ) {
			$agent = mb_substr( sanitize_text_field( wp_unslash( $_SERVER['HTTP_USER_AGENT'] ) ), 0, 80 );
		}
		if ( defined( 'WP_CLI' ) && WP_CLI ) {
			$agent = 'wp-cli';
		}
		return array(
			'user_id' => (int) $user->ID,
			'user'    => $user->ID ? $user->user_login : '',
			'agent'   => (string) apply_filters( 'softochain_aib_actor_label', $agent ),
		);
	}

	/**
	 * Write an undoable entry.
	 *
	 * @param string $id      Id.
	 * @param string $ability Ability.
	 * @param array  $input   Input.
	 * @param array  $changes Changes.
	 * @param string $status  Status.
	 * @param array  $extra   Extra summary fields (e.g. undo_of for backup entries).
	 * @return void
	 */
	private static function save_entry( $id, $ability, array $input, array $changes, $status, array $extra = array() ) {
		$kinds = array();
		foreach ( $changes as $c ) {
			$kinds[ $c['t'] ] = ( $kinds[ $c['t'] ] ?? 0 ) + 1;
		}
		$entry = array_merge(
			array(
				'id'       => $id,
				'time'     => time(),
				'ability'  => $ability,
				'input'    => self::summarize( $input ),
				'status'   => $status,
				'undoable' => true,
				'kinds'    => $kinds,
				'changes'  => count( $changes ),
			),
			self::actor(),
			$extra
		);
		Fs::put_atomic( self::entry_dir( $id ) . 'manifest.json', self::seal( 'manifest:' . $id, array_merge( $entry, array( 'items' => $changes ) ) ) );
		// Count the snapshot blobs too (they hold full table dumps and are the bulk of the store).
		$entry['bytes'] = self::entry_bytes( $id );
		$entry['bv']    = 2;
		$list           = self::index();
		$list[]         = $entry;
		self::save_index( $list );
		self::prune();
		do_action( 'softochain_aib_history_saved', $entry );
	}

	/**
	 * Write an audit-only entry (no changes to undo).
	 *
	 * @param string $id      Id.
	 * @param string $ability Ability.
	 * @param array  $input   Input.
	 * @param string $status  Status.
	 * @param string $message Message.
	 * @return void
	 */
	private static function save_audit( $id, $ability, array $input, $status, $message = '' ) {
		$entry  = array_merge(
			array(
				'id'       => $id,
				'time'     => time(),
				'ability'  => $ability,
				'input'    => self::summarize( $input ),
				'status'   => $status,
				'message'  => mb_substr( (string) $message, 0, 300 ),
				'undoable' => false,
				'kinds'    => array(),
				'changes'  => 0,
				'bytes'    => 0,
			),
			self::actor()
		);
		$list   = self::index();
		$list[] = $entry;
		if ( count( $list ) > 1000 ) {
			foreach ( array_slice( $list, 0, count( $list ) - 1000 ) as $old ) {
				self::remove_entry_files( (string) ( $old['id'] ?? '' ) );
			}
			$list = array_slice( $list, -1000 );
		}
		self::save_index( $list );
	}

	/**
	 * Delete the files of an entry (manifest and snapshot blobs).
	 *
	 * @param string $id Entry id.
	 * @return void
	 */
	private static function remove_entry_files( $id ) {
		if ( ! self::valid_id( $id ) ) {
			return;
		}
		Fs::rm( self::entry_dir( $id ) );
		Fs::rm( self::blob_dir( $id ) );
		/** Add-ons can free their own files for a pruned entry. */
		do_action( 'softochain_aib_history_entry_removed', $id );
	}

	/**
	 * Prune the oldest entries past the retention limits: number of entries, total bytes (snapshot blobs
	 * included) and age. The newest undoable entry is always kept so the last step can be undone.
	 * Blob and entry folders that no index entry points to are removed too.
	 *
	 * @return int Number of entries removed.
	 */
	public static function prune() {
		$s       = self::settings();
		$list    = self::index();
		$removed = 0;
		$dirty   = false;
		$bytes   = 0;
		$cap     = $s['max_mb'] * MB_IN_BYTES;
		$cut     = $s['max_days'] ? time() - $s['max_days'] * DAY_IN_SECONDS : 0;
		$keep    = '';
		foreach ( $list as $i => $e ) {
			if ( ! empty( $e['undoable'] ) && empty( $e['bv'] ) ) {
				// Entries written before 2.x did not count their blobs.
				$list[ $i ]['bytes'] = self::entry_bytes( (string) $e['id'] );
				$list[ $i ]['bv']    = 2;
				$dirty               = true;
			}
			$bytes += (int) ( $list[ $i ]['bytes'] ?? 0 );
			if ( ! empty( $e['undoable'] ) && in_array( $e['status'] ?? '', array( 'done', 'partial' ), true ) ) {
				$keep = (string) $e['id'];
			}
		}
		// Backups made by an undo or restore are pruned first (oldest first), so a restore does not push
		// the steps it went back to out of the history. Then the oldest normal entries go.
		$count = count( $list );
		foreach ( array( true, false ) as $backups_pass ) {
			foreach ( $list as $i => $e ) {
				if ( (string) ( $e['id'] ?? '' ) === $keep || ( 'backup' === ( $e['status'] ?? '' ) ) !== $backups_pass ) {
					continue;
				}
				$too_old = $cut && (int) ( $e['time'] ?? 0 ) < $cut;
				if ( $count <= $s['max_entries'] && $bytes <= $cap && ! $too_old ) {
					if ( $backups_pass ) {
						continue; // A later backup may still be too old.
					}
					break;
				}
				self::remove_entry_files( (string) ( $e['id'] ?? '' ) );
				$bytes -= (int) ( $e['bytes'] ?? 0 );
				--$count;
				++$removed;
				unset( $list[ $i ] );
			}
		}
		if ( $removed || $dirty ) {
			self::save_index( $list );
		}
		self::sweep_orphans( $list );
		return $removed;
	}

	/**
	 * Remove blob and entry folders older than a few hours that no index entry refers to (left by a crashed
	 * step, or by an index trimmed in an older version).
	 *
	 * @param array $list Index.
	 * @return void
	 */
	private static function sweep_orphans( array $list ) {
		$ids = array();
		foreach ( $list as $e ) {
			$ids[ (string) ( $e['id'] ?? '' ) ] = true;
		}
		$ids[ self::current_id() ] = true;
		$old                       = time() - 6 * HOUR_IN_SECONDS;
		$dir                       = self::dir();
		foreach ( array( $dir . 'blobs/', $dir ) as $base ) {
			if ( ! is_dir( $base ) ) {
				continue;
			}
			foreach ( (array) scandir( $base ) as $name ) {
				if ( ! self::valid_id( $name ) || isset( $ids[ $name ] ) || ! is_dir( $base . $name ) ) {
					continue;
				}
				if ( (int) @filemtime( $base . $name ) < $old ) { // phpcs:ignore WordPress.PHP.NoSilencedErrors
					Fs::rm( $base . $name );
				}
			}
		}
	}

	/* ---------------------------------------------------------------- recorder hooks */

	/**
	 * Remember a change once per object.
	 *
	 * @param string $key    Identity.
	 * @param array  $change Change.
	 * @return void
	 */
	private static function remember( $key, array $change ) {
		if ( null === self::$rec || isset( self::$rec['seen'][ $key ] ) ) {
			return;
		}
		self::$rec['seen'][ $key ] = true;
		self::$rec['changes'][]    = $change;
	}

	/**
	 * Snapshot a post and its meta.
	 *
	 * @param int    $post_id Post id.
	 * @param string $type    Change type.
	 * @return void
	 */
	private static function snapshot_post( $post_id, $type ) {
		$post = get_post( $post_id, ARRAY_A );
		if ( ! $post || in_array( $post['post_type'], array( 'revision', 'auto-draft' ), true ) || 'auto-draft' === $post['post_status'] ) {
			return;
		}
		$meta = array();
		foreach ( get_post_meta( $post_id ) as $k => $vals ) {
			if ( in_array( $k, array( '_edit_lock', '_edit_last' ), true ) ) {
				continue;
			}
			foreach ( $vals as $v ) {
				$meta[] = array( $k, $v );
			}
		}
		self::remember(
			'post:' . $post_id,
			array(
				't'    => $type,
				'id'   => (int) $post_id,
				'post' => $post,
				'meta' => $meta,
			)
		);
	}

	/**
	 * New post.
	 *
	 * @param int      $post_id Post id.
	 * @param \WP_Post $post    Post.
	 * @param bool     $update  Is update.
	 * @return void
	 */
	public static function on_insert_post( $post_id, $post, $update ) {
		if ( null === self::$rec || $update || in_array( $post->post_type, array( 'revision', 'auto-draft' ), true ) ) {
			return;
		}
		self::remember(
			'post:' . $post_id,
			array(
				't'     => 'post_created',
				'id'    => (int) $post_id,
				'type'  => $post->post_type,
				'title' => mb_substr( $post->post_title, 0, 80 ),
			)
		);
	}

	/**
	 * Before an update.
	 *
	 * @param int $post_id Post id.
	 * @return void
	 */
	public static function on_pre_update( $post_id ) {
		if ( null !== self::$rec ) {
			self::snapshot_post( $post_id, 'post_updated' );
		}
	}

	/**
	 * Before a hard delete.
	 *
	 * @param int $post_id Post id.
	 * @return void
	 */
	public static function on_before_delete( $post_id ) {
		if ( null !== self::$rec ) {
			self::snapshot_post( $post_id, 'post_deleted' );
		}
	}

	/**
	 * Meta added.
	 *
	 * @param int $post_id Post id.
	 * @return void
	 */
	public static function on_meta_add( $post_id ) {
		if ( null !== self::$rec ) {
			self::snapshot_post( $post_id, 'post_updated' );
		}
	}

	/**
	 * Meta updated.
	 *
	 * @param int $meta_id Meta id.
	 * @param int $post_id Post id.
	 * @return void
	 */
	public static function on_meta_update( $meta_id, $post_id ) {
		unset( $meta_id );
		if ( null !== self::$rec ) {
			self::snapshot_post( $post_id, 'post_updated' );
		}
	}

	/**
	 * Meta deleted.
	 *
	 * @param array $meta_ids Ids.
	 * @param int   $post_id  Post id.
	 * @return void
	 */
	public static function on_meta_delete( $meta_ids, $post_id ) {
		unset( $meta_ids );
		if ( null !== self::$rec ) {
			self::snapshot_post( $post_id, 'post_updated' );
		}
	}

	/**
	 * Option about to be added.
	 *
	 * @param string $name Option.
	 * @return void
	 */
	public static function on_option_add( $name ) {
		if ( null === self::$rec || preg_match( self::SKIP_OPTIONS, $name ) ) {
			return;
		}
		self::remember(
			'opt:' . $name,
			array(
				't'      => 'option',
				'name'   => $name,
				'exists' => false,
			)
		);
	}

	/**
	 * Option about to change.
	 *
	 * @param string $name Option.
	 * @param mixed  $old  Old value.
	 * @return void
	 */
	public static function on_option_update( $name, $old ) {
		if ( null === self::$rec || preg_match( self::SKIP_OPTIONS, $name ) ) {
			return;
		}
		self::remember(
			'opt:' . $name,
			array(
				't'      => 'option',
				'name'   => $name,
				'exists' => true,
				'old'    => maybe_serialize( $old ),
			)
		);
	}

	/**
	 * Option about to be deleted.
	 *
	 * @param string $name Option.
	 * @return void
	 */
	public static function on_option_delete( $name ) {
		if ( null === self::$rec || preg_match( self::SKIP_OPTIONS, $name ) ) {
			return;
		}
		self::remember(
			'opt:' . $name,
			array(
				't'      => 'option',
				'name'   => $name,
				'exists' => true,
				'old'    => maybe_serialize( get_option( $name ) ),
			)
		);
	}

	/**
	 * Term created.
	 *
	 * @param int    $term_id  Term id.
	 * @param int    $tt_id    Taxonomy id.
	 * @param string $taxonomy Taxonomy.
	 * @return void
	 */
	public static function on_term_created( $term_id, $tt_id, $taxonomy ) {
		unset( $tt_id );
		self::remember(
			'term:' . $term_id,
			array(
				't'        => 'term_created',
				'id'       => (int) $term_id,
				'taxonomy' => $taxonomy,
			)
		);
	}

	/**
	 * Term about to be edited.
	 *
	 * @param int    $term_id  Term id.
	 * @param int    $tt_id    Taxonomy id.
	 * @param string $taxonomy Taxonomy.
	 * @return void
	 */
	public static function on_term_edit( $term_id, $tt_id, $taxonomy ) {
		unset( $tt_id );
		if ( null === self::$rec ) {
			return;
		}
		$term = get_term( $term_id, $taxonomy, ARRAY_A );
		if ( is_array( $term ) ) {
			self::remember(
				'term:' . $term_id,
				array(
					't'        => 'term_updated',
					'id'       => (int) $term_id,
					'taxonomy' => $taxonomy,
					'term'     => $term,
				)
			);
		}
	}

	/* ---------------------------------------------------------------- undo / restore */

	/**
	 * Undoable entries that are still "done", newest first.
	 *
	 * @return array
	 */
	public static function open_entries() {
		$out = array();
		foreach ( array_reverse( self::index() ) as $e ) {
			if ( ! empty( $e['undoable'] ) && in_array( $e['status'], array( 'done', 'partial' ), true ) ) {
				$out[] = $e;
			}
		}
		return $out;
	}

	/**
	 * Undo one entry (the newest open entry unless an id is given and nothing newer is open).
	 *
	 * @param string $id Entry id or empty for the last.
	 * @return array|\WP_Error
	 */
	public static function undo( $id = '' ) {
		if ( $id ) {
			foreach ( self::index() as $e ) {
				if ( ( $e['id'] ?? '' ) === $id && 'backup' === ( $e['status'] ?? '' ) ) {
					return self::undo_backup( $e );
				}
			}
		}
		$open = self::open_entries();
		if ( ! $open ) {
			return new \WP_Error( 'softochain_aib_nothing_to_undo', __( 'There is nothing to undo.', 'softochain-ai-builder' ), array( 'status' => 404 ) );
		}
		if ( $id && $open[0]['id'] !== $id ) {
			return new \WP_Error( 'softochain_aib_not_latest', __( 'Only the latest step can be undone on its own. Use Restore to go back further.', 'softochain-ai-builder' ), array( 'status' => 409 ) );
		}
		return self::undo_entry( $open[0]['id'] );
	}

	/**
	 * What a restore to a point would undo.
	 *
	 * @param string $id Entry id to go back to (state right after it).
	 * @return array|\WP_Error
	 */
	public static function preview_restore( $id ) {
		$steps = array();
		$found = false;
		foreach ( self::open_entries() as $e ) {
			if ( $e['id'] === $id ) {
				$found = true;
				break;
			}
			$steps[] = array(
				'id'      => $e['id'],
				'ability' => $e['ability'],
				'time'    => $e['time'],
				'kinds'   => $e['kinds'],
				'items'   => self::describe( $e['id'] ),
			);
		}
		if ( ! $found ) {
			return new \WP_Error( 'softochain_aib_unknown_version', __( 'That version is not available (it may have been pruned or already undone).', 'softochain-ai-builder' ), array( 'status' => 404 ) );
		}
		return array(
			'target' => $id,
			'steps'  => $steps,
		);
	}

	/**
	 * Short human description of what an entry changed.
	 *
	 * @param string $id Entry id.
	 * @return array
	 */
	public static function describe( $id ) {
		$m   = self::manifest( $id );
		$out = array();
		foreach ( (array) ( $m['items'] ?? array() ) as $c ) {
			$label = $c['t'];
			switch ( $c['t'] ) {
				case 'post_created':
					$label = sprintf( 'created %s "%s" (#%d)', $c['type'] ?? 'post', $c['title'] ?? '', $c['id'] );
					break;
				case 'post_updated':
				case 'post_deleted':
					$label = sprintf( '%s "%s" (#%d)', 'post_updated' === $c['t'] ? 'changed' : 'deleted', $c['post']['post_title'] ?? '', $c['id'] );
					break;
				case 'option':
					$label = 'option ' . $c['name'];
					break;
				case 'term_created':
				case 'term_updated':
					$label = $c['t'] . ' #' . $c['id'];
					break;
				default:
					$label = (string) apply_filters( 'softochain_aib_describe_change', $c['t'], $c );
			}
			$out[] = $label;
		}
		return array_slice( $out, 0, 60 );
	}

	/**
	 * Restore the site to the state right after a given entry.
	 *
	 * @param string $id Entry id.
	 * @return array|\WP_Error
	 */
	public static function restore( $id ) {
		$preview = self::preview_restore( $id );
		if ( is_wp_error( $preview ) ) {
			return $preview;
		}
		$done     = array();
		$backups  = array();
		$warnings = array();
		foreach ( $preview['steps'] as $step ) {
			$r = self::undo_entry( $step['id'] );
			if ( is_wp_error( $r ) ) {
				return $r;
			}
			$done[] = $step['id'];
			if ( ! empty( $r['backup'] ) ) {
				$backups[] = $r['backup'];
			}
			$warnings = array_merge( $warnings, (array) ( $r['warnings'] ?? array() ) );
		}
		return array(
			'restored_to' => $id,
			'undone'      => $done,
			'backups'     => $backups,
			'warnings'    => $warnings,
		);
	}

	/**
	 * Reverse an undo: replay the "backup" entry recorded while that undo ran. Only allowed while nothing newer
	 * has been done (or undone) since.
	 *
	 * @param array $e Backup index entry.
	 * @return array|\WP_Error
	 */
	private static function undo_backup( array $e ) {
		foreach ( array_reverse( self::index() ) as $x ) {
			if ( ( $x['id'] ?? '' ) === $e['id'] ) {
				break;
			}
			if ( ! empty( $x['undoable'] ) && in_array( $x['status'] ?? '', array( 'done', 'partial', 'backup' ), true ) ) {
				return new \WP_Error( 'softochain_aib_not_latest', __( 'Newer changes were made after that undo, so it cannot be reversed on its own.', 'softochain-ai-builder' ), array( 'status' => 409 ) );
			}
		}
		$r = self::undo_entry( $e['id'] );
		if ( ! is_wp_error( $r ) && ! empty( $e['undo_of'] ) && self::valid_id( (string) $e['undo_of'] ) ) {
			self::mark_status( (string) $e['undo_of'], 'done' );
		}
		return $r;
	}

	/**
	 * Replay one entry backwards. Everything the undo changes is recorded in a new "backup" entry first
	 * (Pro: a fresh copy of every table and file it is about to overwrite), so the undo itself can be
	 * reversed with history-undo and the backup id. If the undo fails halfway, the backup is saved as
	 * "partial" so a plain Undo puts the site back to where it was before the failed undo.
	 *
	 * @param string $id Entry id.
	 * @return array|\WP_Error
	 */
	private static function undo_entry( $id ) {
		$m = self::manifest( $id );
		if ( ! $m ) {
			if ( self::integrity_failed( $id ) ) {
				return new \WP_Error( 'softochain_aib_integrity', __( 'The saved state for that step failed its integrity check (it was changed outside WordPress, or the security keys in wp-config.php changed), so it will not be used.', 'softochain-ai-builder' ), array( 'status' => 409 ) );
			}
			return new \WP_Error( 'softochain_aib_missing_manifest', __( 'The saved state for that step is missing.', 'softochain-ai-builder' ), array( 'status' => 410 ) );
		}
		$outer          = self::$rec;
		$bid            = gmdate( 'Ymd-His' ) . '-' . strtolower( wp_generate_password( 6, false ) );
		self::$rec      = array(
			'changes' => array(),
			'seen'    => array(),
			'id'      => $bid,
			'ability' => 'undo-backup',
			'input'   => array( 'undo' => $id ),
		);
		self::$warnings = array();
		self::arm_crash_save();
		$items = array_reverse( (array) ( $m['items'] ?? array() ) );
		$count = 0;
		$error = null;
		try {
			foreach ( $items as $c ) {
				if ( ! is_array( $c ) || ! isset( $c['t'] ) ) {
					continue;
				}
				$handled = apply_filters( 'softochain_aib_undo_change', null, $c, $m );
				if ( null !== $handled ) {
					if ( is_wp_error( $handled ) ) {
						$error = $handled;
						break;
					}
					$count += (int) (bool) $handled;
					continue;
				}
				$count += (int) self::undo_change( $c );
			}
		} catch ( \Throwable $t ) {
			$error = new \WP_Error( 'softochain_aib_exception', $t->getMessage(), array( 'status' => 500 ) );
		}
		$rec       = self::$rec;
		self::$rec = $outer;
		$backup    = '';
		if ( ! empty( $rec['changes'] ) ) {
			$backup = $bid;
			self::save_entry( $bid, 'undo-backup', array( 'undo' => $id ), $rec['changes'], $error ? 'partial' : 'backup', array( 'undo_of' => $id ) );
		}
		$warnings       = self::$warnings;
		self::$warnings = array();
		if ( $error ) {
			if ( $backup ) {
				$error->add_data( array_merge( (array) $error->get_error_data(), array( 'backup' => $backup ) ) );
			}
			return $error;
		}
		$list = self::index();
		foreach ( $list as &$e ) {
			if ( $e['id'] === $id ) {
				$e['status']    = 'undone';
				$e['undone_at'] = time();
				if ( $backup ) {
					$e['backup'] = $backup;
				}
			}
		}
		unset( $e );
		self::save_index( $list );
		do_action( 'softochain_aib_history_undone', $id );
		return array(
			'undone'   => $id,
			'changes'  => $count,
			'backup'   => $backup,
			'warnings' => $warnings,
		);
	}

	/**
	 * Undo a built-in change record.
	 *
	 * @param array $c Change.
	 * @return bool
	 */
	private static function undo_change( array $c ) {
		switch ( $c['t'] ) {
			case 'post_created':
				if ( get_post( $c['id'] ) ) {
					if ( 'attachment' === ( $c['type'] ?? '' ) ) {
						wp_delete_attachment( $c['id'], true );
					} else {
						wp_delete_post( $c['id'], true );
					}
				}
				return true;
			case 'post_updated':
				return self::restore_post( $c, false );
			case 'post_deleted':
				return self::restore_post( $c, true );
			case 'option':
				if ( ! empty( $c['exists'] ) ) {
					update_option( $c['name'], self::safe_unserialize( $c['old'] ?? '' ) );
				} else {
					delete_option( $c['name'] );
				}
				return true;
			case 'term_created':
				if ( get_term( $c['id'], $c['taxonomy'] ) ) {
					wp_delete_term( $c['id'], $c['taxonomy'] );
				}
				return true;
			case 'term_updated':
				$t = $c['term'];
				wp_update_term(
					$c['id'],
					$c['taxonomy'],
					array(
						'name'        => $t['name'],
						'slug'        => $t['slug'],
						'description' => $t['description'],
						'parent'      => $t['parent'],
					)
				);
				return true;
		}
		return false;
	}

	/**
	 * Put a post and its meta back.
	 *
	 * @param array $c       Change.
	 * @param bool  $deleted Was it deleted.
	 * @return bool
	 */
	private static function restore_post( array $c, $deleted ) {
		$post = $c['post'];
		if ( $deleted ) {
			$post['import_id'] = $c['id'];
			$new               = wp_insert_post( wp_slash( $post ), true );
		} else {
			$new = wp_update_post( wp_slash( $post ), true );
		}
		if ( is_wp_error( $new ) || ! $new ) {
			return false;
		}
		foreach ( array_keys( get_post_meta( $new ) ) as $k ) {
			if ( ! in_array( $k, array( '_edit_lock', '_edit_last' ), true ) ) {
				delete_post_meta( $new, $k );
			}
		}
		foreach ( (array) $c['meta'] as $pair ) {
			if ( is_array( $pair ) && isset( $pair[0] ) && is_string( $pair[0] ) ) {
				add_post_meta( $new, $pair[0], wp_slash( self::safe_unserialize( $pair[1] ?? '' ) ) );
			}
		}
		clean_post_cache( $new );
		return true;
	}

	/**
	 * Unserialize a stored value without creating objects of arbitrary classes (only stdClass is allowed).
	 * Other objects come back as __PHP_Incomplete_Class, which serializes back to the same bytes, so the
	 * value is still stored unchanged but no class code (__wakeup, __destruct) can run.
	 *
	 * @param mixed $v Stored value.
	 * @return mixed
	 */
	public static function safe_unserialize( $v ) {
		if ( ! is_string( $v ) || ! is_serialized( $v ) ) {
			return $v;
		}
		$t = trim( $v );
		$r = @unserialize( $t, array( 'allowed_classes' => array( 'stdClass' ) ) ); // phpcs:ignore WordPress.PHP.DiscouragedPHPFunctions.serialize_unserialize, WordPress.PHP.NoSilencedErrors
		if ( false === $r && 'b:0;' !== $t ) {
			return $v;
		}
		return $r;
	}
}
