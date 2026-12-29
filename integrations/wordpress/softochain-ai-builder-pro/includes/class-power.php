<?php
/**
 * Power Mode: PHP, WP-CLI, database and file abilities. Every step that changes something is snapshotted first.
 *
 * @package SoftoChain\AIBuilderPro
 */

namespace SoftoChain\AIBuilderPro;

use SoftoChain\AIBuilder\History;
use SoftoChain\AIBuilder\Fs;

defined( 'ABSPATH' ) || exit;

/**
 * Power Mode tools.
 */
class Power {

	const OPTION = 'softochain_aibp_power';

	/** Dedicated capability for every Power Mode tool and setting. */
	const CAP = 'softochain_aibp_power';

	/** Text an admin must type to switch Power Mode on. */
	const CONFIRM_PHRASE = 'ENABLE POWER MODE';

	/** Audit log option and its size. */
	const AUDIT_OPTION = 'softochain_aibp_power_audit';
	const AUDIT_MAX    = 200;

	/** Settings format; older stored "enabled" values without it are ignored (off by default). */
	const FORMAT = 2;

	/**
	 * Hooks.
	 *
	 * @return void
	 */
	public static function init() {
		add_filter( 'softochain_aib_tools', array( __CLASS__, 'add_tools' ) );
		add_filter( 'map_meta_cap', array( __CLASS__, 'map_cap' ), 10, 4 );
	}

	/**
	 * Map the dedicated capability.
	 *
	 * Multisite: only super admins. Single site: administrators (manage_options) who are on the
	 * Power Mode allow-list, which holds the admin who switched it on and anyone they add.
	 * Sites can also grant the capability directly to a role or user with a role manager.
	 *
	 * @param string[] $caps    Primitive caps.
	 * @param string   $cap     Requested cap.
	 * @param int      $user_id User.
	 * @param array    $args    Extra args.
	 * @return string[]
	 */
	public static function map_cap( $caps, $cap, $user_id, $args ) {
		unset( $args );
		if ( self::CAP !== $cap ) {
			return $caps;
		}
		$user_id = (int) $user_id;
		if ( ! $user_id ) {
			return array( 'do_not_allow' );
		}
		if ( is_multisite() ) {
			return is_super_admin( $user_id ) ? array( 'manage_network_options' ) : array( 'do_not_allow' );
		}
		$user = get_userdata( $user_id );
		if ( $user && ! empty( $user->allcaps[ self::CAP ] ) ) {
			return array( 'manage_options' ); // Granted explicitly with a role manager.
		}
		return in_array( $user_id, self::settings()['users'], true ) ? array( 'manage_options' ) : array( 'do_not_allow' );
	}

	/**
	 * May this user change Power Mode settings (switch it on, add users)?
	 *
	 * @param int $user_id User (default current).
	 * @return bool
	 */
	public static function can_manage( $user_id = 0 ) {
		$user_id = $user_id ? (int) $user_id : get_current_user_id();
		if ( ! $user_id ) {
			return false;
		}
		return is_multisite() ? is_super_admin( $user_id ) : user_can( $user_id, 'manage_options' );
	}

	/**
	 * Why Power Mode cannot be switched on here, if a site-wide constant blocks it.
	 *
	 * @return string Empty when nothing blocks it.
	 */
	public static function blocked_reason() {
		if ( defined( 'SOFTOCHAIN_AIBP_DISABLE_POWER' ) && SOFTOCHAIN_AIBP_DISABLE_POWER ) {
			return __( 'Power Mode is turned off by SOFTOCHAIN_AIBP_DISABLE_POWER in wp-config.php.', 'softochain-ai-builder-pro' );
		}
		if ( defined( 'DISALLOW_FILE_MODS' ) && DISALLOW_FILE_MODS ) {
			return __( 'Power Mode is unavailable because DISALLOW_FILE_MODS is set in wp-config.php.', 'softochain-ai-builder-pro' );
		}
		if ( defined( 'DISALLOW_FILE_EDIT' ) && DISALLOW_FILE_EDIT ) {
			return __( 'Power Mode is unavailable because DISALLOW_FILE_EDIT is set in wp-config.php.', 'softochain-ai-builder-pro' );
		}
		if ( is_multisite() && ! ( defined( 'SOFTOCHAIN_AIBP_ALLOW_POWER_MULTISITE' ) && SOFTOCHAIN_AIBP_ALLOW_POWER_MULTISITE ) ) {
			return __( 'On a multisite network, Power Mode also needs define( \'SOFTOCHAIN_AIBP_ALLOW_POWER_MULTISITE\', true ); in wp-config.php.', 'softochain-ai-builder-pro' );
		}
		return '';
	}

	/**
	 * Settings.
	 *
	 * @return array
	 */
	public static function settings() {
		$raw = get_option( self::OPTION, array() );
		$raw = is_array( $raw ) ? $raw : array();
		$s   = wp_parse_args(
			$raw,
			array(
				'enabled'     => false,
				'db_cap_mb'   => 100,
				'wp_cli_path' => 'wp',
				'timeout'     => 60,
				'users'       => array(),
				'enabled_by'  => 0,
				'enabled_at'  => 0,
				'format'      => 0,
			)
		);
		// Off by default: a stored "on" from before the typed confirmation existed does not count.
		$s['enabled']   = ! empty( $s['enabled'] ) && (int) $s['format'] >= self::FORMAT && (int) $s['enabled_by'] > 0;
		$s['db_cap_mb'] = max( 5, min( 2000, (int) $s['db_cap_mb'] ) );
		$s['timeout']   = max( 5, min( 300, (int) $s['timeout'] ) );
		$s['users']     = array_values( array_unique( array_filter( array_map( 'intval', (array) $s['users'] ) ) ) );
		return $s;
	}

	/**
	 * Is Power Mode on right now (setting on and nothing in wp-config blocks it)?
	 *
	 * @return bool
	 */
	public static function enabled() {
		return self::settings()['enabled'] && '' === self::blocked_reason();
	}

	/**
	 * Save settings from the admin screen. Switching on needs the typed confirmation phrase.
	 *
	 * @param array $in Input: enabled, confirm, db_cap_mb, wp_cli_path, timeout, users (logins or ids).
	 * @return true|\WP_Error
	 */
	public static function save_settings( array $in ) {
		if ( ! self::can_manage() ) {
			return new \WP_Error( 'softochain_aibp_forbidden', __( 'Only an administrator (a super admin on multisite) can change Power Mode.', 'softochain-ai-builder-pro' ), array( 'status' => 403 ) );
		}
		$old  = self::settings();
		$want = ! empty( $in['enabled'] );
		$new  = array(
			'enabled'     => $old['enabled'],
			'db_cap_mb'   => isset( $in['db_cap_mb'] ) ? absint( $in['db_cap_mb'] ) : $old['db_cap_mb'],
			'wp_cli_path' => isset( $in['wp_cli_path'] ) ? sanitize_text_field( (string) $in['wp_cli_path'] ) : $old['wp_cli_path'],
			'timeout'     => isset( $in['timeout'] ) ? absint( $in['timeout'] ) : $old['timeout'],
			'users'       => $old['users'],
			'enabled_by'  => $old['enabled_by'],
			'enabled_at'  => $old['enabled_at'],
			'format'      => self::FORMAT,
		);
		if ( isset( $in['users'] ) ) {
			$ids = array();
			foreach ( preg_split( '/[\s,]+/', (string) $in['users'], -1, PREG_SPLIT_NO_EMPTY ) as $who ) {
				$u = ctype_digit( $who ) ? get_userdata( (int) $who ) : get_user_by( 'login', $who );
				if ( $u && user_can( $u, is_multisite() ? 'manage_network_options' : 'manage_options' ) ) {
					$ids[] = (int) $u->ID;
				}
			}
			$new['users'] = $ids;
		}
		if ( $want && ! $old['enabled'] ) {
			$blocked = self::blocked_reason();
			if ( '' !== $blocked ) {
				return new \WP_Error( 'softochain_aibp_blocked', $blocked, array( 'status' => 403 ) );
			}
			if ( self::CONFIRM_PHRASE !== trim( (string) ( $in['confirm'] ?? '' ) ) ) {
				/* translators: %s: confirmation phrase */
				return new \WP_Error( 'softochain_aibp_confirm', sprintf( __( 'To switch Power Mode on, type %s in the confirmation box.', 'softochain-ai-builder-pro' ), self::CONFIRM_PHRASE ), array( 'status' => 400 ) );
			}
			$new['enabled']    = true;
			$new['enabled_by'] = get_current_user_id();
			$new['enabled_at'] = time();
			$new['users'][]    = get_current_user_id();
		} elseif ( ! $want ) {
			$new['enabled'] = false;
		}
		$new['users'] = array_values( array_unique( array_map( 'intval', $new['users'] ) ) );
		update_option( self::OPTION, $new, false );
		if ( $want !== $old['enabled'] ) {
			self::audit( $want ? 'power-on' : 'power-off', array(), true );
		}
		return true;
	}

	/**
	 * May a Power tool run now?
	 *
	 * @param bool $readonly Whether the tool only reads.
	 * @return true|\WP_Error
	 */
	public static function check( $readonly = false ) {
		unset( $readonly ); // Read-only tools can still read secrets from files and the database, so they get the same gate.
		if ( ! Entitlement::has( 'power' ) ) {
			return new \WP_Error( 'softochain_aibp_not_licensed', __( 'Power Mode needs SoftoChain AI Builder Pro (a Pro licence).', 'softochain-ai-builder-pro' ), array( 'status' => 402 ) );
		}
		$blocked = self::blocked_reason();
		if ( '' !== $blocked ) {
			return new \WP_Error( 'softochain_aibp_power_blocked', $blocked, array( 'status' => 403 ) );
		}
		if ( ! self::settings()['enabled'] ) {
			return new \WP_Error( 'softochain_aibp_power_off', __( 'Power Mode is switched off on this site.', 'softochain-ai-builder-pro' ), array( 'status' => 403 ) );
		}
		if ( ! current_user_can( self::CAP ) ) {
			return new \WP_Error( 'softochain_aibp_forbidden', __( 'Your account is not allowed to use Power Mode. An administrator can add you on the Power Mode screen.', 'softochain-ai-builder-pro' ), array( 'status' => 403 ) );
		}
		return true;
	}

	/**
	 * Record one Power Mode action in the audit log (never the full code or SQL, only a hash and a short preview).
	 *
	 * @param string $tool  Tool or event.
	 * @param array  $in    Input.
	 * @param bool   $ok    Whether it succeeded.
	 * @param string $error Error code, if any.
	 * @return void
	 */
	public static function audit( $tool, array $in, $ok, $error = '' ) {
		$main = '';
		foreach ( array( 'code', 'command', 'sql', 'path' ) as $k ) {
			if ( isset( $in[ $k ] ) && is_scalar( $in[ $k ] ) ) {
				$main = (string) $in[ $k ];
				break;
			}
		}
		$preview = preg_replace( '/\s+/', ' ', mb_substr( $main, 0, 120 ) );
		$preview = preg_replace( '/((?:pass(?:word)?|secret|token|api_?key|key)[\'"]?\s*(?:=>|[=:])\s*)(?:\'[^\']*\'|"[^"]*"|\S+)/i', '$1***', (string) $preview );
		$preview = preg_replace( '/(\bBearer\s+)\S+/i', '$1***', (string) $preview );
		$row     = array(
			't'     => time(),
			'user'  => get_current_user_id(),
			'tool'  => sanitize_key( $tool ),
			'ok'    => (bool) $ok,
			'error' => sanitize_key( $error ),
			'hash'  => '' === $main ? '' : substr( hash( 'sha256', $main ), 0, 16 ),
			'what'  => $preview,
			'ip'    => isset( $_SERVER['REMOTE_ADDR'] ) ? sanitize_text_field( wp_unslash( $_SERVER['REMOTE_ADDR'] ) ) : '',
			'via'   => ( defined( 'REST_REQUEST' ) && REST_REQUEST ) ? 'rest' : ( wp_doing_ajax() ? 'ajax' : 'php' ),
		);
		$log     = get_option( self::AUDIT_OPTION, array() );
		$log     = is_array( $log ) ? $log : array();
		array_unshift( $log, $row );
		update_option( self::AUDIT_OPTION, array_slice( $log, 0, self::AUDIT_MAX ), false );
		/**
		 * Fires after every Power Mode action, so a site can forward it to its own log.
		 *
		 * @param array $row Audit row.
		 */
		do_action( 'softochain_aibp_power_audit', $row );
	}

	/**
	 * The audit log, newest first.
	 *
	 * @param int $limit Rows.
	 * @return array
	 */
	public static function audit_log( $limit = 50 ) {
		$log = get_option( self::AUDIT_OPTION, array() );
		return array_slice( is_array( $log ) ? $log : array(), 0, max( 1, (int) $limit ) );
	}

	/**
	 * Tool definitions.
	 *
	 * @param array $tools Tools.
	 * @return array
	 */
	public static function add_tools( $tools ) {
		$str = array( 'type' => 'string' );
		if ( ! self::enabled() ) {
			return $tools; // Not even listed to agents while Power Mode is off or blocked.
		}
		$def                        = static function ( $label, $desc, $props, $required, $cb, $readonly = false, $destructive = false ) {
			return array(
				'label'       => $label,
				'description' => $desc,
				'schema'      => array(
					'type'                 => 'object',
					'properties'           => $props ? $props : new \stdClass(),
					'required'             => $required,
					'additionalProperties' => false,
				),
				'cap'         => self::CAP,
				'readonly'    => $readonly,
				'destructive' => $destructive,
				'callback'    => static function ( $in ) use ( $cb, $readonly ) {
					$in   = is_array( $in ) ? $in : array();
					$tool = is_array( $cb ) ? (string) $cb[1] : 'power';
					$ok   = self::check( $readonly );
					if ( is_wp_error( $ok ) ) {
						self::audit( $tool, $in, false, $ok->get_error_code() );
						return $ok;
					}
					$res = call_user_func( $cb, $in );
					self::audit( $tool, $in, ! is_wp_error( $res ), is_wp_error( $res ) ? $res->get_error_code() : '' );
					return $res;
				},
			);
		};
		$tools['power-run-php']     = $def(
			'Run PHP (Power Mode)',
			'Run PHP code inside WordPress (no opening tag). The database is saved first and new files are tracked, so the step can be undone. Returns the output and the return value.',
			array(
				'code'        => $str,
				'touch_files' => array(
					'type'        => 'array',
					'items'       => $str,
					'description' => 'Files the code will modify or delete (absolute or relative to the WordPress root). They are copied first so Undo restores them.',
				),
			),
			array( 'code' ),
			array( __CLASS__, 'run_php' ),
			false,
			true
		);
		$tools['power-run-wp-cli']  = $def(
			'Run a WP-CLI command (Power Mode)',
			'Run a WP-CLI command, for example "option get blogname" or "plugin list --format=json". The database is saved first and new files are tracked.',
			array(
				'command'     => $str,
				'touch_files' => array(
					'type'  => 'array',
					'items' => $str,
				),
			),
			array( 'command' ),
			array( __CLASS__, 'run_wp_cli' ),
			false,
			true
		);
		$tools['power-db-query']    = $def(
			'Run an SQL statement (Power Mode)',
			'Run ONE SQL statement on this site\'s database. SELECT/SHOW return rows. Anything that changes a table saves that table first so Undo can put it back.',
			array( 'sql' => $str ),
			array( 'sql' ),
			array( __CLASS__, 'db_query' ),
			false,
			true
		);
		$tools['power-read-file']   = $def( 'Read a file (Power Mode)', 'Read a text file inside the WordPress folders (max 512 KB).', array( 'path' => $str ), array( 'path' ), array( __CLASS__, 'read_file' ), true );
		$tools['power-list-dir']    = $def( 'List a folder (Power Mode)', 'List files and folders in a directory inside the WordPress folders.', array( 'path' => $str ), array(), array( __CLASS__, 'list_dir' ), true );
		$tools['power-write-file']  = $def(
			'Write a file (Power Mode)',
			'Create or replace a file. The old content is saved first. PHP files are syntax-checked before they are written, and a safety guard rolls back a file that crashes the site.',
			array(
				'path'    => $str,
				'content' => $str,
				'lint'    => array( 'type' => 'boolean' ),
			),
			array( 'path', 'content' ),
			array( __CLASS__, 'write_file' ),
			false,
			true
		);
		$tools['power-delete-file'] = $def( 'Delete a file (Power Mode)', 'Delete a file. A copy is saved first so Undo can bring it back.', array( 'path' => $str ), array( 'path' ), array( __CLASS__, 'delete_file' ), false, true );
		return $tools;
	}

	/**
	 * Resolve a path inside the allowed roots.
	 *
	 * @param string $path    Path.
	 * @param bool   $writing Whether it will be changed.
	 * @return string|\WP_Error
	 */
	public static function resolve( $path, $writing = false ) {
		$path = trim( (string) $path );
		if ( '' === $path || false !== strpos( $path, "\0" ) ) {
			return new \WP_Error( 'softochain_aibp_path', __( 'A path is required.', 'softochain-ai-builder-pro' ), array( 'status' => 400 ) );
		}
		$norm = Snapshot::norm( $path );
		$abs  = preg_match( '#^([A-Za-z]:)?/#', $norm ) ? $norm : Snapshot::norm( ABSPATH ) . '/' . ltrim( $norm, '/' );
		// Resolve ".." without needing the file to exist.
		$parts = array();
		foreach ( explode( '/', $abs ) as $seg ) {
			if ( '..' === $seg ) {
				array_pop( $parts );
			} elseif ( '.' !== $seg ) {
				$parts[] = $seg;
			}
		}
		$abs   = implode( '/', $parts );
		$real  = History::real( $abs );
		$roots = array_unique( array( History::real( ABSPATH ), History::real( WP_CONTENT_DIR ) ) );
		$in    = false;
		foreach ( $roots as $r ) {
			if ( '' !== $r && History::inside( $real, $r ) ) {
				$in = true;
			}
		}
		if ( ! $in ) {
			return new \WP_Error( 'softochain_aibp_outside', __( 'That path is outside this WordPress installation.', 'softochain-ai-builder-pro' ), array( 'status' => 403 ) );
		}
		if ( $writing ) {
			$deny = is_link( $abs ) || Snapshot::protected_path( $abs ) || Snapshot::protected_path( $real ) || 'wp-config.php' === strtolower( basename( $abs ) ) || 'wp-config.php' === strtolower( basename( $real ) );
			if ( apply_filters( 'softochain_aibp_deny_write', $deny, $real ) ) {
				return new \WP_Error( 'softochain_aibp_protected', __( 'That file is protected (history, the safety guard, wp-config.php).', 'softochain-ai-builder-pro' ), array( 'status' => 403 ) );
			}
		}
		return $real;
	}

	/**
	 * Check PHP syntax with the real parser.
	 *
	 * @param string $code PHP source including the opening tag.
	 * @return true|\WP_Error
	 */
	public static function lint( $code ) {
		try {
			token_get_all( $code, TOKEN_PARSE );
		} catch ( \ParseError $e ) {
			return new \WP_Error( 'softochain_aibp_syntax', sprintf( /* translators: 1: message, 2: line */ __( 'PHP syntax error: %1$s (line %2$d). Nothing was changed.', 'softochain-ai-builder-pro' ), $e->getMessage(), $e->getLine() ), array( 'status' => 422 ) );
		}
		return true;
	}

	/**
	 * Code folders whose files are tracked for changes made by PHP or WP-CLI.
	 *
	 * @return array path => "size:mtime".
	 */
	private static function file_map() {
		$roots = array( WP_PLUGIN_DIR, WPMU_PLUGIN_DIR, get_theme_root(), Generator::root() );
		$map   = array();
		$n     = 0;
		foreach ( $roots as $r ) {
			if ( ! is_dir( $r ) ) {
				continue;
			}
			$it = new \RecursiveIteratorIterator( new \RecursiveDirectoryIterator( $r, \FilesystemIterator::SKIP_DOTS ), \RecursiveIteratorIterator::LEAVES_ONLY, \RecursiveIteratorIterator::CATCH_GET_CHILD );
			foreach ( $it as $f ) {
				if ( ++$n > 40000 ) {
					break 2;
				}
				if ( $f->isFile() && preg_match( '/\.(php|js|css|json|html|txt)$/i', $f->getFilename() ) && false === strpos( $f->getPathname(), 'node_modules' ) ) {
					$map[ Snapshot::norm( $f->getPathname() ) ] = $f->getSize() . ':' . $f->getMTime();
				}
			}
		}
		return $map;
	}

	/**
	 * Before an unpredictable step: save the database and the declared files, remember the code tree.
	 *
	 * @param array $in Input.
	 * @return array|\WP_Error Map for after().
	 */
	private static function before( array $in ) {
		$r = Snapshot::dump_all();
		if ( is_wp_error( $r ) ) {
			return $r;
		}
		$touched = array();
		foreach ( (array) ( $in['touch_files'] ?? array() ) as $p ) {
			$abs = self::resolve( $p, true );
			if ( is_wp_error( $abs ) ) {
				return $abs;
			}
			Snapshot::file_before( $abs );
			$touched[] = $abs;
		}
		return array(
			'map'     => self::file_map(),
			'touched' => $touched,
		);
	}

	/**
	 * After an unpredictable step: record new files, report changes we could not save in advance.
	 *
	 * @param array $ctx Result of before().
	 * @return array Warnings.
	 */
	private static function after( array $ctx ) {
		$now      = self::file_map();
		$watch    = $ctx['touched'];
		$warnings = array();
		foreach ( $now as $path => $sig ) {
			if ( ! isset( $ctx['map'][ $path ] ) ) {
				Snapshot::file_before( $path ); // New file: recorded as "created", Undo deletes it.
				$watch[] = $path;
			} elseif ( $ctx['map'][ $path ] !== $sig && ! in_array( $path, $ctx['touched'], true ) ) {
				$warnings[] = 'Modified without a saved copy (declare it in touch_files next time): ' . $path;
				$watch[]    = $path;
			}
		}
		foreach ( $ctx['map'] as $path => $sig ) {
			if ( ! isset( $now[ $path ] ) && ! in_array( $path, $ctx['touched'], true ) ) {
				$warnings[] = 'Deleted without a saved copy: ' . $path;
			}
		}
		Guard::watch( $watch );
		if ( $warnings ) {
			History::add_change(
				array(
					't'     => 'note',
					'notes' => array_slice( $warnings, 0, 30 ),
				)
			);
		}
		return $warnings;
	}

	/**
	 * Run PHP.
	 *
	 * @param array $in Input.
	 * @return array|\WP_Error
	 */
	public static function run_php( array $in ) {
		$code = (string) $in['code'];
		$code = preg_replace( '/^\s*<\?php\s*/i', '', $code );
		$lint = self::lint( "<?php\n" . $code );
		if ( is_wp_error( $lint ) ) {
			return $lint;
		}
		$ctx = self::before( $in );
		if ( is_wp_error( $ctx ) ) {
			return $ctx;
		}
		$dir = History::dir() . 'tmp/';
		wp_mkdir_p( $dir );
		$file = $dir . 'run-' . wp_generate_password( 10, false ) . '.php';
		if ( false === Fs::put( $file, "<?php\nreturn (function () {\n" . $code . "\n})();\n" ) ) {
			return new \WP_Error( 'softochain_aibp_write', __( 'Could not write the temporary PHP file.', 'softochain-ai-builder-pro' ), array( 'status' => 500 ) );
		}
		ob_start();
		$err = '';
		$ret = null;
		try {
			$ret = include $file; // phpcs:ignore WordPressVIPMinimum.Files.IncludingFile
		} catch ( \Throwable $e ) {
			$err = get_class( $e ) . ': ' . $e->getMessage() . ' (line ' . max( 0, $e->getLine() - 2 ) . ')';
		}
		$out = ob_get_clean();
		wp_delete_file( $file );
		$warnings = self::after( $ctx );
		$res      = array(
			'output'   => mb_substr( (string) $out, 0, 20000 ),
			'return'   => self::jsonable( $ret ),
			'warnings' => $warnings,
		);
		if ( '' !== $err ) {
			$res['error'] = $err;
		}
		return $res;
	}

	/**
	 * Make a value safe to return as JSON.
	 *
	 * @param mixed $v Value.
	 * @return mixed
	 */
	private static function jsonable( $v ) {
		$j = wp_json_encode( $v, JSON_PARTIAL_OUTPUT_ON_ERROR );
		return false === $j ? null : json_decode( $j, true );
	}

	/**
	 * Split a command line (quotes respected).
	 *
	 * @param string $line Command line.
	 * @return string[]
	 */
	public static function split_args( $line ) {
		preg_match_all( '/"((?:[^"\\\\]|\\\\.)*)"|\'([^\']*)\'|(\S+)/', (string) $line, $m, PREG_SET_ORDER );
		$out = array();
		foreach ( $m as $x ) {
			$out[] = isset( $x[3] ) && '' !== $x[3] ? $x[3] : ( isset( $x[2] ) && '' !== $x[2] ? $x[2] : stripcslashes( $x[1] ) );
		}
		return $out;
	}

	/**
	 * Run WP-CLI.
	 *
	 * @param array $in Input.
	 * @return array|\WP_Error
	 */
	public static function run_wp_cli( array $in ) {
		if ( ! function_exists( 'proc_open' ) ) {
			return new \WP_Error( 'softochain_aibp_no_proc', __( 'This server does not allow running programs (proc_open is disabled).', 'softochain-ai-builder-pro' ), array( 'status' => 501 ) );
		}
		$args = self::split_args( (string) $in['command'] );
		if ( ! $args || in_array( $args[0], array( 'shell', 'cli' ), true ) ) {
			return new \WP_Error( 'softochain_aibp_cli', __( 'That WP-CLI command is not allowed here.', 'softochain-ai-builder-pro' ), array( 'status' => 400 ) );
		}
		$bin = self::split_args( self::settings()['wp_cli_path'] );
		if ( ! $bin ) {
			return new \WP_Error( 'softochain_aibp_cli', __( 'WP-CLI is not configured.', 'softochain-ai-builder-pro' ), array( 'status' => 501 ) );
		}
		$ctx = self::before( $in );
		if ( is_wp_error( $ctx ) ) {
			return $ctx;
		}
		$cmd  = array_merge( $bin, array( '--path=' . Snapshot::norm( ABSPATH ), '--no-color' ), $args );
		$proc = proc_open(
			$cmd,
			array(
				1 => array( 'pipe', 'w' ),
				2 => array( 'pipe', 'w' ),
			),
			$pipes,
			ABSPATH
		); // phpcs:ignore WordPress.PHP.DiscouragedPHPFunctions
		if ( ! is_resource( $proc ) ) {
			return new \WP_Error( 'softochain_aibp_cli', __( 'Could not start WP-CLI. Check the WP-CLI path on the Power Mode screen.', 'softochain-ai-builder-pro' ), array( 'status' => 501 ) );
		}
		stream_set_blocking( $pipes[1], false );
		stream_set_blocking( $pipes[2], false );
		$out   = '';
		$err   = '';
		$until = time() + self::settings()['timeout'];
		$timed = false;
		while ( true ) {
			$out   .= (string) stream_get_contents( $pipes[1] );
			$err   .= (string) stream_get_contents( $pipes[2] );
			$status = proc_get_status( $proc );
			if ( ! $status['running'] ) {
				break;
			}
			if ( time() > $until ) {
				proc_terminate( $proc );
				$timed = true;
				break;
			}
			usleep( 50000 );
		}
		$out .= (string) stream_get_contents( $pipes[1] );
		$err .= (string) stream_get_contents( $pipes[2] );
		fclose( $pipes[1] ); // phpcs:ignore WordPress.WP.AlternativeFunctions
		fclose( $pipes[2] ); // phpcs:ignore WordPress.WP.AlternativeFunctions
		$code     = proc_close( $proc );
		$warnings = self::after( $ctx );
		wp_cache_flush();
		return array(
			'exit_code' => $timed ? -1 : $code,
			'stdout'    => mb_substr( $out, 0, 20000 ),
			'stderr'    => mb_substr( $err, 0, 5000 ),
			'timed_out' => $timed,
			'warnings'  => $warnings,
		);
	}

	/**
	 * SQL.
	 *
	 * @param array $in Input.
	 * @return array|\WP_Error
	 */
	public static function db_query( array $in ) {
		global $wpdb;
		$sql = trim( (string) $in['sql'] );
		$sql = rtrim( $sql, "; \t\n\r" );
		if ( '' === $sql || preg_match( '/;(?=(?:[^\'"`]|\'[^\']*\'|"[^"]*"|`[^`]*`)*$)/', $sql ) ) {
			return new \WP_Error( 'softochain_aibp_sql', __( 'Send exactly one SQL statement.', 'softochain-ai-builder-pro' ), array( 'status' => 400 ) );
		}
		if ( preg_match( '/^\s*(select|show|describe|desc|explain)\b/i', $sql ) ) {
			if ( preg_match( '/\binto\s+(outfile|dumpfile)\b|\bload_file\s*\(/i', $sql ) ) {
				return new \WP_Error( 'softochain_aibp_sql', __( 'That statement is not allowed.', 'softochain-ai-builder-pro' ), array( 'status' => 403 ) );
			}
			$rows = $wpdb->get_results( $sql, ARRAY_A ); // phpcs:ignore WordPress.DB
			if ( $wpdb->last_error ) {
				return new \WP_Error( 'softochain_aibp_sql', $wpdb->last_error, array( 'status' => 400 ) );
			}
			return array(
				'rows'      => array_slice( (array) $rows, 0, 500 ),
				'row_count' => count( (array) $rows ),
			);
		}
		if ( preg_match( '/\b(outfile|dumpfile|load_file|load\s+data|grant|create\s+user|drop\s+database|drop\s+user)\b/i', $sql ) ) {
			return new \WP_Error( 'softochain_aibp_sql', __( 'That statement is not allowed.', 'softochain-ai-builder-pro' ), array( 'status' => 403 ) );
		}
		$unquoted = (string) preg_replace( "/'(?:\\\\.|''|[^'\\\\])*'|\"(?:\\\\.|\"\"|[^\"\\\\])*\"/", "''", $sql );
		$scan_sql = (string) preg_replace( '/\bon\s+duplicate\s+key\s+update\b/i', '', $unquoted );
		if ( preg_match( '/\b(?:insert\s+(?:ignore\s+)?into|replace\s+into|update(?:\s+ignore)?|delete\s+from|truncate(?:\s+table)?|drop\s+table(?:\s+if\s+exists)?|alter\s+table|create\s+table(?:\s+if\s+not\s+exists)?|rename\s+table|join|to)\s+`?[A-Za-z0-9_]+`?\s*\./i', $scan_sql ) ) {
			return new \WP_Error( 'softochain_aibp_sql', __( 'Schema-qualified table names are not allowed.', 'softochain-ai-builder-pro' ), array( 'status' => 403 ) );
		}
		if ( preg_match( '/\b(?:drop\s+table(?:\s+if\s+exists)?|truncate(?:\s+table)?|rename\s+table)\s+[^;]*,/i', $scan_sql ) ) {
			return new \WP_Error( 'softochain_aibp_sql', __( 'Run one table change per statement.', 'softochain-ai-builder-pro' ), array( 'status' => 400 ) );
		}
		if ( preg_match( '/^\s*update(?:\s+ignore)?\s+`?[A-Za-z0-9_]+`?(?:\s+(?:as\s+)?`?[A-Za-z0-9_]+`?)?\s*,/i', $scan_sql ) ) {
			return new \WP_Error( 'softochain_aibp_sql', __( 'Comma-join UPDATE statements are not allowed; use explicit JOIN syntax.', 'softochain-ai-builder-pro' ), array( 'status' => 400 ) );
		}
		if ( preg_match( '/^\s*delete\b/i', $scan_sql ) && ( ! preg_match( '/^\s*delete\s+(?:(?:low_priority|quick|ignore)\s+)*from\b/i', $scan_sql ) || preg_match( '/\busing\b/i', $scan_sql ) ) ) {
			return new \WP_Error( 'softochain_aibp_sql', __( 'Use single-table DELETE FROM syntax.', 'softochain-ai-builder-pro' ), array( 'status' => 400 ) );
		}
		preg_match_all( '/\b(?:insert\s+(?:ignore\s+)?into|replace\s+into|update(?:\s+ignore)?|delete\s+from|truncate(?:\s+table)?|drop\s+table(?:\s+if\s+exists)?|alter\s+table|create\s+table(?:\s+if\s+not\s+exists)?|rename\s+table|join)\s+`?([A-Za-z0-9_]+)`?/i', $scan_sql, $m );
		$tables = $m[1];
		if ( preg_match( '/^\s*rename\s+table\b/i', $scan_sql ) && preg_match_all( '/\bto\s+`?([A-Za-z0-9_]+)`?/i', $scan_sql, $rm ) ) {
			$tables = array_merge( $tables, $rm[1] );
		}
		$tables = array_unique( $tables );
		if ( ! $tables ) {
			return new \WP_Error( 'softochain_aibp_sql', __( 'Could not tell which table this statement changes, so it was not run.', 'softochain-ai-builder-pro' ), array( 'status' => 400 ) );
		}
		foreach ( $tables as $t ) {
			if ( 0 !== strpos( $t, $wpdb->prefix ) ) {
				return new \WP_Error( 'softochain_aibp_sql', sprintf( /* translators: %s: table */ __( 'Only tables starting with %s can be changed.', 'softochain-ai-builder-pro' ), $wpdb->prefix ), array( 'status' => 403 ) );
			}
			$r = Snapshot::table_before( $t );
			if ( is_wp_error( $r ) ) {
				return $r;
			}
		}
		$affected = $wpdb->query( $sql ); // phpcs:ignore WordPress.DB
		if ( false === $affected || $wpdb->last_error ) {
			return new \WP_Error( 'softochain_aibp_sql', $wpdb->last_error ? $wpdb->last_error : 'SQL error', array( 'status' => 400 ) );
		}
		wp_cache_flush();
		return array(
			'affected' => (int) $affected,
			'tables'   => array_values( $tables ),
		);
	}

	/**
	 * Read a file.
	 *
	 * @param array $in Input.
	 * @return array|\WP_Error
	 */
	public static function read_file( array $in ) {
		$abs = self::resolve( $in['path'] );
		if ( is_wp_error( $abs ) ) {
			return $abs;
		}
		if ( ! is_file( $abs ) ) {
			return new \WP_Error( 'softochain_aibp_missing', __( 'File not found.', 'softochain-ai-builder-pro' ), array( 'status' => 404 ) );
		}
		if ( 'wp-config.php' === strtolower( basename( $abs ) ) || Snapshot::protected_path( $abs ) ) {
			return new \WP_Error( 'softochain_aibp_protected', __( 'That file is protected.', 'softochain-ai-builder-pro' ), array( 'status' => 403 ) );
		}
		$size = filesize( $abs );
		return array(
			'path'      => $abs,
			'size'      => $size,
			'truncated' => $size > 524288,
			'content'   => (string) file_get_contents( $abs, false, null, 0, 524288 ), // phpcs:ignore WordPress.WP.AlternativeFunctions
		);
	}

	/**
	 * List a folder.
	 *
	 * @param array $in Input.
	 * @return array|\WP_Error
	 */
	public static function list_dir( array $in ) {
		$abs = self::resolve( '' === (string) ( $in['path'] ?? '' ) ? '.' : $in['path'] );
		if ( is_wp_error( $abs ) ) {
			return $abs;
		}
		if ( ! is_dir( $abs ) ) {
			return new \WP_Error( 'softochain_aibp_missing', __( 'Folder not found.', 'softochain-ai-builder-pro' ), array( 'status' => 404 ) );
		}
		if ( Snapshot::protected_path( $abs ) ) {
			return new \WP_Error( 'softochain_aibp_protected', __( 'That folder is protected.', 'softochain-ai-builder-pro' ), array( 'status' => 403 ) );
		}
		$out = array();
		foreach ( array_slice( array_diff( (array) scandir( $abs ), array( '.', '..' ) ), 0, 500 ) as $n ) {
			$out[] = array(
				'name' => $n,
				'type' => is_dir( $abs . '/' . $n ) ? 'dir' : 'file',
				'size' => is_file( $abs . '/' . $n ) ? filesize( $abs . '/' . $n ) : null,
			);
		}
		return array(
			'path'    => $abs,
			'entries' => $out,
		);
	}

	/**
	 * Write a file.
	 *
	 * @param array $in Input.
	 * @return array|\WP_Error
	 */
	public static function write_file( array $in ) {
		$abs = self::resolve( $in['path'], true );
		if ( is_wp_error( $abs ) ) {
			return $abs;
		}
		$content = (string) $in['content'];
		if ( preg_match( '/\.php$/i', $abs ) && ( ! isset( $in['lint'] ) || $in['lint'] ) ) {
			$l = self::lint( $content );
			if ( is_wp_error( $l ) ) {
				return $l;
			}
		}
		$ok = Snapshot::file_before( $abs );
		if ( ! $ok ) {
			return new \WP_Error( 'softochain_aibp_snapshot', __( 'Could not save the current file first, so nothing was written.', 'softochain-ai-builder-pro' ), array( 'status' => 500 ) );
		}
		wp_mkdir_p( dirname( $abs ) );
		if ( false === Fs::put( $abs, $content ) ) {
			return new \WP_Error( 'softochain_aibp_write', __( 'Could not write the file.', 'softochain-ai-builder-pro' ), array( 'status' => 500 ) );
		}
		Guard::watch( array( $abs ) );
		if ( function_exists( 'opcache_invalidate' ) ) {
			@opcache_invalidate( $abs, true ); // phpcs:ignore WordPress.PHP.NoSilencedErrors
		}
		return array(
			'path'  => $abs,
			'bytes' => strlen( $content ),
		);
	}

	/**
	 * Delete a file.
	 *
	 * @param array $in Input.
	 * @return array|\WP_Error
	 */
	public static function delete_file( array $in ) {
		$abs = self::resolve( $in['path'], true );
		if ( is_wp_error( $abs ) ) {
			return $abs;
		}
		if ( ! is_file( $abs ) ) {
			return new \WP_Error( 'softochain_aibp_missing', __( 'File not found.', 'softochain-ai-builder-pro' ), array( 'status' => 404 ) );
		}
		if ( ! Snapshot::file_before( $abs ) ) {
			return new \WP_Error( 'softochain_aibp_snapshot', __( 'Could not save the current file first, so nothing was deleted.', 'softochain-ai-builder-pro' ), array( 'status' => 500 ) );
		}
		Guard::watch( array( $abs ) );
		wp_delete_file( $abs );
		return array(
			'deleted' => $abs,
		);
	}
}
