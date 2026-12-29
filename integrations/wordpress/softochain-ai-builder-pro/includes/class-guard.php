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
	const VERSION = '1.2.0';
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
		$code = strtr(
			$tpl,
			array(
				'__GUARD_DIR__'     => addslashes( Snapshot::norm( $dir ) . '/' ),
				'__GUARD_VERSION__' => self::marker(),
				'__GEN_DIR__'       => addslashes( Snapshot::norm( Generator::root() ) . '/' ),
				'__GUARD_KEY__'     => History::mac_key(),
			)
		);
		wp_mkdir_p( WPMU_PLUGIN_DIR );
		return false !== Fs::put_atomic( self::mu_path(), $code );
	}

	/**
	 * Version marker baked into the must-use file: guard version, history folder and a fingerprint of the
	 * sealing key (so a moved history folder or rotated salts trigger a reinstall). The key itself is never
	 * derivable from the marker.
	 *
	 * @return string
	 */
	public static function marker() {
		return self::VERSION . '|' . md5( Snapshot::norm( History::dir() ) ) . '|' . substr( hash( 'sha256', 'm' . History::mac_key() ), 0, 12 );
	}

	/**
	 * Re-install when missing or out of date.
	 *
	 * @return void
	 */
	public static function maybe_reinstall() {
		$f = self::mu_path();
		if ( ! is_readable( $f ) || false === strpos( (string) Fs::get( $f ), self::marker() ) ) {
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
	 * Recovery URL (shown to the owner; keep it private). The key sits after the "#", which browsers never send
	 * to the server, so it does not reach access logs; the page posts it in the request body.
	 *
	 * @return string
	 */
	public static function recovery_url() {
		$key = (string) get_option( self::KEY_OPT, '' );
		return '' === $key ? '' : add_query_arg( 'scaib_recover', '1', home_url( '/' ) ) . '#' . $key;
	}

	/**
	 * Read guard.json. The file is sealed with an HMAC (see History::seal()); an unsigned, tampered or
	 * unreadable file is ignored and the default state is used (install() then writes a fresh secret hash).
	 *
	 * @return array
	 */
	public static function state() {
		$def = array(
			'watch'       => array(),
			'events'      => array(),
			'secret_hash' => '',
		);
		$j   = History::unseal( 'guard', (string) Fs::get( History::dir() . 'guard.json' ) );
		if ( ! is_array( $j ) ) {
			return $def;
		}
		$j = array_merge( $def, $j );
		foreach ( array( 'watch', 'events' ) as $k ) {
			$j[ $k ] = is_array( $j[ $k ] ) ? array_values( array_filter( $j[ $k ], 'is_array' ) ) : array();
		}
		$j['secret_hash'] = is_string( $j['secret_hash'] ) ? $j['secret_hash'] : '';
		return $j;
	}

	/**
	 * Write guard.json (sealed, atomic).
	 *
	 * @param array $s State.
	 * @return void
	 */
	private static function save_state( array $s ) {
		$s['watch']  = array_slice( array_values( (array) $s['watch'] ), -40 );
		$s['events'] = array_slice( array_values( (array) $s['events'] ), -60 );
		Fs::put_atomic( History::dir() . 'guard.json', History::seal( 'guard', $s ) );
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
		self::maybe_reinstall();
		$state = self::state();
		foreach ( $paths as $p ) {
			$p = Snapshot::safe_target( $p );
			if ( is_wp_error( $p ) ) {
				continue; // Never ask the guard to write or delete outside the site.
			}
			$blob = Snapshot::blob_for( $p );
			if ( '' !== $blob && ! History::blob_path( $blob ) ) {
				continue;
			}
			$entry['files'][] = array(
				'path' => $p,
				'blob' => $blob,
			);
		}
		if ( ! $entry['files'] ) {
			return;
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
				if ( ! empty( $ev['entry'] ) && History::valid_id( $ev['entry'] ) ) {
					History::mark_status( $ev['entry'], 'rolled_back' );
				}
				$ev['reconciled'] = true;
				$dirty            = true;
				History::log_event( 'guard-' . sanitize_key( (string) ( $ev['action'] ?? 'event' ) ), $ev );
			}
		}
		unset( $ev );
		if ( $dirty ) {
			self::save_state( $s );
		}
	}
}
