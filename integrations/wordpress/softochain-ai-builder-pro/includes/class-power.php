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

	/**
	 * Hooks.
	 *
	 * @return void
	 */
	public static function init() {
		add_filter( 'softochain_aib_tools', array( __CLASS__, 'add_tools' ) );
	}

	/**
	 * Settings.
	 *
	 * @return array
	 */
	public static function settings() {
		$s = get_option( self::OPTION, array() );
		$s = wp_parse_args(
			is_array( $s ) ? $s : array(),
			array(
				'enabled'     => true,
				'db_cap_mb'   => 100,
				'wp_cli_path' => 'wp',
				'timeout'     => 60,
			)
		);
		$s['enabled']   = ! empty( $s['enabled'] );
		$s['db_cap_mb'] = max( 5, min( 2000, (int) $s['db_cap_mb'] ) );
		$s['timeout']   = max( 5, min( 300, (int) $s['timeout'] ) );
		return $s;
	}

	/**
	 * May a Power tool run now?
	 *
	 * @return true|\WP_Error
	 */
	private static function allowed() {
		if ( ! Entitlement::has( 'power' ) ) {
			return new \WP_Error( 'softochain_aibp_not_licensed', __( 'Power Mode needs SoftoChain AI Builder Pro (a Pro licence).', 'softochain-ai-builder-pro' ), array( 'status' => 402 ) );
		}
		if ( ! self::settings()['enabled'] ) {
			return new \WP_Error( 'softochain_aibp_power_off', __( 'Power Mode is switched off on this site.', 'softochain-ai-builder-pro' ), array( 'status' => 403 ) );
		}
		if ( ! current_user_can( 'manage_options' ) ) {
			return new \WP_Error( 'softochain_aibp_forbidden', __( 'You are not allowed to do that.', 'softochain-ai-builder-pro' ), array( 'status' => 403 ) );
		}
		return true;
	}

	/**
	 * Tool definitions.
	 *
	 * @param array $tools Tools.
	 * @return array
	 */
	public static function add_tools( $tools ) {
		$str = array( 'type' => 'string' );
		$def = static function ( $label, $desc, $props, $required, $cb, $readonly = false, $destructive = false ) {
			return array(
				'label'       => $label,
				'description' => $desc,
				'schema'      => array(
					'type'                 => 'object',
					'properties'           => $props ? $props : new \stdClass(),
					'required'             => $required,
					'additionalProperties' => false,
				),
				'cap'         => 'manage_options',
				'readonly'    => $readonly,
				'destructive' => $destructive,
				'callback'    => static function ( $in ) use ( $cb ) {
					$ok = self::allowed();
					return is_wp_error( $ok ) ? $ok : call_user_func( $cb, is_array( $in ) ? $in : array() );
				},
			);
		};
		$tools['power-run-php']      = $def(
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
		$tools['power-run-wp-cli']   = $def(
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
		$tools['power-db-query']     = $def(
			'Run an SQL statement (Power Mode)',
			'Run ONE SQL statement on this site\'s database. SELECT/SHOW return rows. Anything that changes a table saves that table first so Undo can put it back.',
			array( 'sql' => $str ),
			array( 'sql' ),
			array( __CLASS__, 'db_query' ),
			false,
			true
		);
		$tools['power-read-file']    = $def( 'Read a file (Power Mode)', 'Read a text file inside the WordPress folders (max 512 KB).', array( 'path' => $str ), array( 'path' ), array( __CLASS__, 'read_file' ), true );
		$tools['power-list-dir']     = $def( 'List a folder (Power Mode)', 'List files and folders in a directory inside the WordPress folders.', array( 'path' => $str ), array(), array( __CLASS__, 'list_dir' ), true );
		$tools['power-write-file']   = $def(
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
		$tools['power-delete-file']  = $def( 'Delete a file (Power Mode)', 'Delete a file. A copy is saved first so Undo can bring it back.', array( 'path' => $str ), array( 'path' ), array( __CLASS__, 'delete_file' ), false, true );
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
		$real  = file_exists( $abs ) ? Snapshot::norm( realpath( $abs ) ) : $abs;
		$roots = array_unique( array( Snapshot::norm( realpath( ABSPATH ) ), Snapshot::norm( realpath( WP_CONTENT_DIR ) ) ) );
		$in    = false;
		foreach ( $roots as $r ) {
			if ( $r && ( $real === $r || 0 === strpos( strtolower( $real ), strtolower( $r ) . '/' ) ) ) {
				$in = true;
			}
		}
		if ( ! $in ) {
			return new \WP_Error( 'softochain_aibp_outside', __( 'That path is outside this WordPress installation.', 'softochain-ai-builder-pro' ), array( 'status' => 403 ) );
		}
		if ( $writing ) {
			$deny = Snapshot::protected_path( $real ) || 'wp-config.php' === basename( $real );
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
		Fs::put( $file, "<?php\nreturn (function () {\n" . $code . "\n})();\n" );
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
		$proc = proc_open( $cmd, array( 1 => array( 'pipe', 'w' ), 2 => array( 'pipe', 'w' ) ), $pipes, ABSPATH ); // phpcs:ignore WordPress.PHP.DiscouragedPHPFunctions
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
		preg_match_all( '/\b(?:insert\s+(?:ignore\s+)?into|replace\s+into|update(?:\s+ignore)?|delete\s+from|truncate(?:\s+table)?|drop\s+table(?:\s+if\s+exists)?|alter\s+table|create\s+table(?:\s+if\s+not\s+exists)?|rename\s+table)\s+`?([A-Za-z0-9_]+)`?/i', $sql, $m );
		$tables = array_unique( $m[1] );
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
		if ( 'wp-config.php' === basename( $abs ) || Snapshot::protected_path( $abs ) ) {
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
