<?php
/**
 * Safety guard: installs the must-use guard and tracks which files each agent step changed.
 *
 * @package SoftoChain\AIBuilderPro
 */

namespace SoftoChain\AIBuilderPro;

use SoftoChain\AIBuilder\History;
use SoftoChain\AIBuilder\Fs;

defined( 'ABSPATH' ) || exit;

/**
 * Guard management.
 */
class Guard {

	const FILE    = '0-softochain-aib-guard.php';
	const VERSION = '1.0.1';
	const KEY_OPT = 'softochain_aibp_recovery_key';

	/**
	 * Hooks.
	 *
	 * @return void
	 */
	public static function init() {
		add_action( 'admin_init', array( __CLASS__, 'maybe_reinstall' ) );
		add_action( 'init', array( __CLASS__, 'reconcile' ), 30 );
	}

	/**
	 * Path of the must-use file.
	 *
	 * @return string
	 */
	public static function mu_path() {
		return trailingslashit( WPMU_PLUGIN_DIR ) . self::FILE;
	}

	/**
	 * Install (or refresh) the guard and the recovery key.
	 *
	 * @return bool
	 */
	public static function install() {
		if ( ! class_exists( 'SoftoChain\\AIBuilder\\History' ) ) {
			return false;
		}
		$dir = History::dir();
		wp_mkdir_p( $dir );
		$key = (string) get_option( self::KEY_OPT, '' );
		if ( '' === $key ) {
			$key = wp_generate_password( 32, false );
			update_option( self::KEY_OPT, $key, false );
		}
		$state = self::state();
		if ( empty( $state['secret_hash'] ) || ! hash_equals( $state['secret_hash'], hash( 'sha256', $key ) ) ) {
			$state['secret_hash'] = hash( 'sha256', $key );
			self::save_state( $state );
		}
		$tpl = Fs::get( SOFTOCHAIN_AIBP_DIR . 'mu/guard.template.php' );
		if ( ! $tpl ) {
			return false;
		}
		$code = str_replace(
			array( '__GUARD_DIR__', '__GUARD_VERSION__', '__GEN_DIR__' ),
			array( addslashes( Snapshot::norm( $dir ) . '/' ), self::VERSION . '|' . md5( Snapshot::norm( $dir ) ), addslashes( Snapshot::norm( Generator::root() ) . '/' ) ),
			$tpl
		);
		wp_mkdir_p( WPMU_PLUGIN_DIR );
		return false !== Fs::put( self::mu_path(), $code );
	}

	/**
	 * Re-install when missing or out of date.
	 *
	 * @return void
	 */
	public static function maybe_reinstall() {
		$f = self::mu_path();
		if ( ! is_readable( $f ) || false === strpos( (string) Fs::get( $f ), self::VERSION . '|' . md5( Snapshot::norm( History::dir() ) ) ) ) {
			self::install();
		}
	}

	/**
	 * Is the guard active?
	 *
	 * @return bool
	 */
	public static function active() {
		return is_readable( self::mu_path() ) && defined( 'SCAIBP_GUARD_DIR' );
	}

	/**
	 * Recovery URL (shown to the owner; keep it private).
	 *
	 * @return string
	 */
	public static function recovery_url() {
		$key = (string) get_option( self::KEY_OPT, '' );
		return '' === $key ? '' : add_query_arg( 'scaib_recover', $key, home_url( '/' ) );
	}

	/**
	 * Read guard.json.
	 *
	 * @return array
	 */
	public static function state() {
		$raw = Fs::get( History::dir() . 'guard.json' );
		$j   = $raw ? json_decode( $raw, true ) : null;
		return is_array( $j ) ? $j : array(
			'watch'       => array(),
			'events'      => array(),
			'secret_hash' => '',
		);
	}

	/**
	 * Write guard.json.
	 *
	 * @param array $s State.
	 * @return void
	 */
	private static function save_state( array $s ) {
		Fs::put( History::dir() . 'guard.json', wp_json_encode( $s ) );
	}

	/**
	 * Tell the guard which files the running step changed (so they can be rolled back on a fatal error).
	 *
	 * @param string[] $paths Absolute paths.
	 * @return void
	 */
	public static function watch( array $paths ) {
		$id = History::current_id();
		if ( '' === (string) $id || ! $paths ) {
			return;
		}
		$entry = array(
			'id'    => $id,
			'time'  => time(),
			'req'   => self::req(),
			'files' => array(),
		);
		$state = self::state();
		foreach ( $paths as $p ) {
			$p    = Snapshot::norm( $p );
			$blob = Snapshot::blob_for( $p );
			$entry['files'][] = array(
				'path' => $p,
				'blob' => $blob,
			);
		}
		$state['watch'][] = $entry;
		self::save_state( $state );
	}

	/**
	 * Request id (a changed step is "confirmed" only by a later request).
	 *
	 * @return string
	 */
	private static function req() {
		static $id = null;
		if ( null === $id ) {
			$id = defined( 'SCAIBP_GUARD_DIR' ) && function_exists( 'scaibp_guard_req' ) ? scaibp_guard_req() : substr( md5( uniqid( '', true ) ), 0, 10 );
		}
		return $id;
	}

	/**
	 * Copy guard events into the history (entries rolled back by the guard stop being undoable).
	 *
	 * @return void
	 */
	public static function reconcile() {
		$s     = self::state();
		$dirty = false;
		foreach ( $s['events'] as &$ev ) {
			if ( empty( $ev['reconciled'] ) ) {
				if ( ! empty( $ev['entry'] ) ) {
					History::mark_status( $ev['entry'], 'rolled_back' );
				}
				$ev['reconciled'] = true;
				$dirty            = true;
				History::log_event( 'guard-' . $ev['action'], $ev );
			}
		}
		unset( $ev );
		if ( $dirty ) {
			self::save_state( $s );
		}
	}
}
