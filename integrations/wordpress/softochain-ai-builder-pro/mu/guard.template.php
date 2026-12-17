<?php
/**
 * SoftoChain AI Builder Pro: safety guard (must-use plugin, generated, do not edit).
 *
 * Runs before every other plugin. It rolls back file changes made by an AI agent when they cause a fatal error,
 * turns off a failing generated plugin, and serves a recovery link that works even when the site is broken.
 * It uses plain files only (no database, no other plugin code), so it keeps working when everything else fails.
 *
 * @package SoftoChain\AIBuilderPro
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

if ( ! defined( 'SCAIBP_GUARD_DIR' ) ) {
	define( 'SCAIBP_GUARD_DIR', '__GUARD_DIR__' );
	define( 'SCAIBP_GUARD_VERSION', '__GUARD_VERSION__' );
	define( 'SCAIBP_GEN_DIR', '__GEN_DIR__' );
}

if ( ! function_exists( 'scaibp_guard_read' ) ) {

	function scaibp_guard_read() {
		$f = SCAIBP_GUARD_DIR . 'guard.json';
		$j = is_readable( $f ) ? json_decode( (string) file_get_contents( $f ), true ) : null; // phpcs:ignore WordPress.WP.AlternativeFunctions
		return is_array( $j ) ? $j : array( 'watch' => array(), 'events' => array(), 'secret_hash' => '' );
	}

	function scaibp_guard_write( array $s ) {
		$s['watch']  = array_slice( array_values( $s['watch'] ), -40 );
		$s['events'] = array_slice( array_values( $s['events'] ), -60 );
		@file_put_contents( SCAIBP_GUARD_DIR . 'guard.json', wp_json_encode( $s ), LOCK_EX ); // phpcs:ignore WordPress.WP.AlternativeFunctions, WordPress.PHP.NoSilencedErrors
	}

	/** Put an entry's files back (plain file copies). */
	function scaibp_guard_revert_entry( array &$entry ) {
		$ok = 0;
		foreach ( (array) $entry['files'] as $f ) {
			if ( ! empty( $f['blob'] ) ) {
				$src = SCAIBP_GUARD_DIR . $f['blob'];
				if ( is_readable( $src ) ) {
					@mkdir( dirname( $f['path'] ), 0755, true ); // phpcs:ignore WordPress.WP.AlternativeFunctions, WordPress.PHP.NoSilencedErrors
					if ( @copy( $src, $f['path'] ) ) { // phpcs:ignore WordPress.WP.AlternativeFunctions, WordPress.PHP.NoSilencedErrors
						++$ok;
					}
				}
			} elseif ( is_file( $f['path'] ) ) {
				@unlink( $f['path'] ); // phpcs:ignore WordPress.WP.AlternativeFunctions, WordPress.PHP.NoSilencedErrors
				++$ok;
			}
		}
		$entry['rolled_back'] = time();
		return $ok;
	}

	/** Turn off generated plugins (their manifest says enabled:false). */
	function scaibp_guard_disable_generated( $only_slug = '' ) {
		$n = 0;
		foreach ( (array) glob( SCAIBP_GEN_DIR . '*/manifest.json' ) as $mf ) {
			$slug = basename( dirname( $mf ) );
			if ( '' !== $only_slug && $slug !== $only_slug ) {
				continue;
			}
			$m = json_decode( (string) file_get_contents( $mf ), true ); // phpcs:ignore WordPress.WP.AlternativeFunctions
			if ( is_array( $m ) && ! empty( $m['enabled'] ) ) {
				$m['enabled']        = false;
				$m['disabled_by']    = 'guard';
				$m['disabled_at']    = time();
				@file_put_contents( $mf, wp_json_encode( $m ) ); // phpcs:ignore WordPress.WP.AlternativeFunctions, WordPress.PHP.NoSilencedErrors
				++$n;
			}
		}
		return $n;
	}

	function scaibp_guard_req() {
		static $id = null;
		if ( null === $id ) {
			$id = substr( md5( uniqid( '', true ) ), 0, 10 );
		}
		return $id;
	}

	function scaibp_guard_on_shutdown() {
		static $done = false;
		if ( $done ) {
			return;
		}
		$done = true;
		$e = error_get_last();
		$s = scaibp_guard_read();
		$fatal = $e && in_array( $e['type'], array( E_ERROR, E_PARSE, E_CORE_ERROR, E_COMPILE_ERROR, E_RECOVERABLE_ERROR ), true );
		$now   = time();
		if ( ! $fatal ) {
			$dirty = false;
			foreach ( $s['watch'] as &$w ) {
				if ( empty( $w['confirmed'] ) && empty( $w['rolled_back'] ) && $w['req'] !== scaibp_guard_req() && $now - (int) $w['time'] >= 30 ) {
					$w['confirmed'] = $now;
					$dirty          = true;
				}
			}
			unset( $w );
			if ( $dirty ) {
				scaibp_guard_write( $s );
			}
			return;
		}
		$file = str_replace( '\\', '/', (string) $e['file'] );
		$hit  = false;
		foreach ( $s['watch'] as &$w ) {
			if ( ! empty( $w['rolled_back'] ) || $now - (int) $w['time'] > 86400 ) {
				continue;
			}
			$match = false;
			foreach ( (array) $w['files'] as $f ) {
				if ( str_replace( '\\', '/', $f['path'] ) === $file ) {
					$match = true;
				}
			}
			if ( $match || empty( $w['confirmed'] ) ) {
				$n = scaibp_guard_revert_entry( $w );
				$s['events'][] = array( 'time' => $now, 'entry' => $w['id'], 'action' => 'rolled_back', 'files' => $n, 'error' => substr( $e['message'], 0, 300 ), 'file' => $file, 'reconciled' => false );
				$hit = true;
			}
		}
		unset( $w );
		// A failing generated plugin is switched off even if no tracked step caused it.
		$gen = str_replace( '\\', '/', SCAIBP_GEN_DIR );
		if ( 0 === strpos( $file, $gen ) ) {
			$slug = explode( '/', substr( $file, strlen( $gen ) ) )[0];
			if ( scaibp_guard_disable_generated( $slug ) ) {
				$s['events'][] = array( 'time' => $now, 'entry' => '', 'action' => 'generated_disabled', 'slug' => $slug, 'error' => substr( $e['message'], 0, 300 ), 'file' => $file, 'reconciled' => false );
				$hit = true;
			}
		}
		if ( $hit ) {
			scaibp_guard_write( $s );
		}
	}

	function scaibp_guard_recover_page( $secret ) {
		$s = scaibp_guard_read();
		if ( empty( $s['secret_hash'] ) || ! is_string( $secret ) || ! hash_equals( $s['secret_hash'], hash( 'sha256', $secret ) ) ) {
			return false;
		}
		$files = 0;
		$gen   = scaibp_guard_disable_generated();
		foreach ( array_reverse( array_keys( $s['watch'] ) ) as $k ) {
			if ( empty( $s['watch'][ $k ]['rolled_back'] ) && time() - (int) $s['watch'][ $k ]['time'] <= 86400 * 2 ) {
				$files += scaibp_guard_revert_entry( $s['watch'][ $k ] );
				$s['events'][] = array( 'time' => time(), 'entry' => $s['watch'][ $k ]['id'], 'action' => 'recovered', 'files' => 0, 'reconciled' => false );
			}
		}
		scaibp_guard_write( $s );
		header( 'Content-Type: text/html; charset=utf-8' );
		header( 'X-Robots-Tag: noindex' );
		echo '<!doctype html><meta charset="utf-8"><title>Recovery</title><body style="font:16px system-ui;max-width:640px;margin:60px auto"><h1>Recovery done</h1><p>Restored ' . (int) $files . ' file(s) changed by AI agents in the last 2 days and turned off ' . (int) $gen . ' generated plugin(s).</p><p><a href="' . esc_url( admin_url() ) . '">Open the dashboard</a></p></body>';
		return true;
	}

	register_shutdown_function( 'scaibp_guard_on_shutdown' );

	// WordPress's own fatal-error handler ends the request with wp_die() and can stop later shutdown functions.
	// Its first step asks the 'enable_maintenance_mode' filter, so also run the guard from there when a fatal error is pending.
	add_filter(
		'enable_maintenance_mode',
		function ( $enable ) {
			$e = error_get_last();
			if ( $e && in_array( $e['type'], array( E_ERROR, E_PARSE, E_CORE_ERROR, E_COMPILE_ERROR, E_RECOVERABLE_ERROR ), true ) ) {
				scaibp_guard_on_shutdown();
			}
			return $enable;
		},
		1
	);

	if ( isset( $_GET['scaib_recover'] ) && is_string( $_GET['scaib_recover'] ) ) { // phpcs:ignore WordPress.Security.NonceVerification
		$k = preg_replace( '/[^A-Za-z0-9]/', '', wp_unslash( $_GET['scaib_recover'] ) ); // phpcs:ignore WordPress.Security.NonceVerification, WordPress.Security.ValidatedSanitizedInput
		if ( scaibp_guard_recover_page( $k ) ) {
			exit;
		}
		status_header( 403 );
		exit( 'Invalid recovery key.' );
	}
}
