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

// phpcs:disable Squiz.Commenting.FunctionComment, Squiz.Commenting.FunctionComment.MissingParamTag, Generic.Strings.UnnecessaryStringConcat -- generated runtime file; the concat keeps the placeholder from being replaced.
if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

if ( ! defined( 'SCAIBP_GUARD_DIR' ) ) {
	define( 'SCAIBP_GUARD_DIR', '__GUARD_DIR__' );
	define( 'SCAIBP_GUARD_VERSION', '__GUARD_VERSION__' );
	define( 'SCAIBP_GEN_DIR', '__GEN_DIR__' );
	// Sealing key for guard.json (derived from the site's AUTH salt by the add-on; treat this file like wp-config.php).
	define( 'SCAIBP_GUARD_KEY', '__GUARD_KEY__' );
}

if ( ! function_exists( 'scaibp_guard_read' ) ) {

	/** HMAC used to seal guard.json (same format as the add-on's History::seal()). */
	function scaibp_guard_mac( $body ) {
		return hash_hmac( 'sha256', "guard\n" . $body, SCAIBP_GUARD_KEY );
	}

	/** Read guard.json; an unsigned or tampered file is ignored (default state). */
	function scaibp_guard_read() {
		$def = array(
			'watch'       => array(),
			'events'      => array(),
			'secret_hash' => '',
		);
		$f   = SCAIBP_GUARD_DIR . 'guard.json';
		$w   = is_readable( $f ) ? json_decode( (string) file_get_contents( $f ), true ) : null; // phpcs:ignore WordPress.WP.AlternativeFunctions
		if ( ! is_array( $w ) || ! isset( $w['sig'], $w['body'] ) || ! is_string( $w['sig'] ) || ! is_string( $w['body'] ) || '__GUARD_' . 'KEY__' === SCAIBP_GUARD_KEY ) {
			return $def;
		}
		if ( ! hash_equals( scaibp_guard_mac( $w['body'] ), $w['sig'] ) ) {
			return $def;
		}
		$j = json_decode( $w['body'], true );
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

	function scaibp_guard_write( array $s ) {
		$s['watch']  = array_slice( array_values( $s['watch'] ), -40 );
		$s['events'] = array_slice( array_values( $s['events'] ), -60 );
		$body        = (string) wp_json_encode( $s );
		$raw         = (string) wp_json_encode(
			array(
				'v'    => 2,
				'sig'  => scaibp_guard_mac( $body ),
				'body' => $body,
			)
		);
		$f           = SCAIBP_GUARD_DIR . 'guard.json';
		$tmp         = $f . '.' . substr( md5( uniqid( '', true ) ), 0, 8 ) . '.tmp';
		if ( false !== @file_put_contents( $tmp, $raw, LOCK_EX ) && @rename( $tmp, $f ) ) { // phpcs:ignore WordPress.WP.AlternativeFunctions, WordPress.PHP.NoSilencedErrors
			return;
		}
		@unlink( $tmp ); // phpcs:ignore WordPress.WP.AlternativeFunctions, WordPress.PHP.NoSilencedErrors
		@file_put_contents( $f, $raw, LOCK_EX ); // phpcs:ignore WordPress.WP.AlternativeFunctions, WordPress.PHP.NoSilencedErrors
	}

	/** Normalise a path (forward slashes, no trailing slash). */
	function scaibp_guard_norm( $p ) {
		return rtrim( str_replace( '\\', '/', (string) $p ), '/' );
	}

	/** Real path of the nearest existing parent, plus the part that does not exist yet. */
	function scaibp_guard_real( $p ) {
		$p    = scaibp_guard_norm( $p );
		$tail = '';
		for ( $i = 0; $i < 64 && '' !== $p; $i++ ) {
			$r = @realpath( $p ); // phpcs:ignore WordPress.PHP.NoSilencedErrors
			if ( false !== $r ) {
				return scaibp_guard_norm( $r ) . $tail;
			}
			$tail = '/' . basename( $p ) . $tail;
			$up   = scaibp_guard_norm( dirname( $p ) );
			if ( $up === $p ) {
				break;
			}
			$p = $up;
		}
		return $p . $tail;
	}

	/** Is $path equal to or below $dir (case-insensitive on Windows)? */
	function scaibp_guard_inside( $path, $dir ) {
		$path = scaibp_guard_norm( $path ) . '/';
		$dir  = scaibp_guard_norm( $dir ) . '/';
		if ( '/' === $dir ) {
			return false;
		}
		return '\\' === DIRECTORY_SEPARATOR ? 0 === stripos( $path, $dir ) : 0 === strpos( $path, $dir );
	}

	/**
	 * May the guard write or delete this path? Absolute, no "." or ".." segments, inside the WordPress
	 * folder or wp-content after resolving links, not a link, not wp-config.php, not the history store,
	 * not this guard, not inside .git.
	 */
	function scaibp_guard_safe_path( $p ) {
		if ( ! is_string( $p ) || '' === $p || false !== strpos( $p, "\0" ) ) {
			return false;
		}
		$p = scaibp_guard_norm( $p );
		if ( ! preg_match( '#^([A-Za-z]:)?/#', $p ) || preg_match( '#(^|/)\.{1,2}(/|$)#', $p ) ) {
			return false;
		}
		$real = scaibp_guard_real( $p );
		$in   = false;
		foreach ( array( ABSPATH, WP_CONTENT_DIR ) as $root ) {
			$r = @realpath( $root ); // phpcs:ignore WordPress.PHP.NoSilencedErrors
			if ( false !== $r && scaibp_guard_inside( $real, $r ) && ( scaibp_guard_inside( $p, $r ) || scaibp_guard_inside( $p, $root ) ) ) {
				$in = true;
			}
		}
		if ( ! $in || is_link( $p ) || 'wp-config.php' === strtolower( basename( $p ) ) ) {
			return false;
		}
		$store = dirname( scaibp_guard_norm( SCAIBP_GUARD_DIR ) );
		foreach ( array( $p, $real ) as $x ) {
			if ( scaibp_guard_inside( $x, $store ) || scaibp_guard_inside( $x, scaibp_guard_real( $store ) ) || false !== stripos( $x . '/', '/.git/' ) || 0 === strcasecmp( basename( $x ), basename( __FILE__ ) ) ) {
				return false;
			}
		}
		return true;
	}

	/** Blob name from guard.json, resolved inside the history folder (or '' when invalid). */
	function scaibp_guard_blob( $rel ) {
		if ( ! is_string( $rel ) || ! preg_match( '#^blobs/[A-Za-z0-9-]{1,40}/[A-Za-z0-9]{6,40}\.bin$#', $rel ) ) {
			return '';
		}
		return SCAIBP_GUARD_DIR . $rel;
	}

	/** Put an entry's files back (plain file copies). Paths and blob names are re-checked first. */
	function scaibp_guard_revert_entry( array &$entry ) {
		$ok = 0;
		foreach ( (array) ( $entry['files'] ?? array() ) as $f ) {
			if ( ! is_array( $f ) || ! scaibp_guard_safe_path( $f['path'] ?? '' ) ) {
				continue;
			}
			if ( ! empty( $f['blob'] ) ) {
				$src = scaibp_guard_blob( $f['blob'] );
				if ( '' !== $src && is_readable( $src ) && ! is_link( $src ) ) {
					@mkdir( dirname( $f['path'] ), 0755, true ); // phpcs:ignore WordPress.WP.AlternativeFunctions, WordPress.PHP.NoSilencedErrors
					if ( @copy( $src, $f['path'] ) ) { // phpcs:ignore WordPress.WP.AlternativeFunctions, WordPress.PHP.NoSilencedErrors
						++$ok;
					}
				}
			} elseif ( is_file( $f['path'] ) && ! is_link( $f['path'] ) ) {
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
				$m['enabled']     = false;
				$m['disabled_by'] = 'guard';
				$m['disabled_at'] = time();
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
		$done  = true;
		$e     = error_get_last();
		$s     = scaibp_guard_read();
		$fatal = $e && in_array( $e['type'], array( E_ERROR, E_PARSE, E_CORE_ERROR, E_COMPILE_ERROR, E_RECOVERABLE_ERROR ), true );
		$now   = time();
		if ( ! $fatal ) {
			$dirty = false;
			foreach ( $s['watch'] as &$w ) {
				if ( empty( $w['confirmed'] ) && empty( $w['rolled_back'] ) && scaibp_guard_req() !== $w['req'] && $now - (int) $w['time'] >= 30 ) {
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
				$n             = scaibp_guard_revert_entry( $w );
				$s['events'][] = array(
					'time'       => $now,
					'entry'      => $w['id'],
					'action'     => 'rolled_back',
					'files'      => $n,
					'error'      => substr( $e['message'], 0, 300 ),
					'file'       => $file,
					'reconciled' => false,
				);
				$hit           = true;
			}
		}
		unset( $w );
		// A failing generated plugin is switched off even if no tracked step caused it.
		$gen = str_replace( '\\', '/', SCAIBP_GEN_DIR );
		if ( 0 === strpos( $file, $gen ) ) {
			$slug = explode( '/', substr( $file, strlen( $gen ) ) )[0];
			if ( scaibp_guard_disable_generated( $slug ) ) {
				$s['events'][] = array(
					'time'       => $now,
					'entry'      => '',
					'action'     => 'generated_disabled',
					'slug'       => $slug,
					'error'      => substr( $e['message'], 0, 300 ),
					'file'       => $file,
					'reconciled' => false,
				);
				$hit           = true;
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
				$files        += scaibp_guard_revert_entry( $s['watch'][ $k ] );
				$s['events'][] = array(
					'time'       => time(),
					'entry'      => $s['watch'][ $k ]['id'],
					'action'     => 'recovered',
					'files'      => 0,
					'reconciled' => false,
				);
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

	// Recovery: the link is ?scaib_recover=1#KEY. The key after "#" is never sent to the server; this page copies it
	// into a POST body, so it stays out of access logs. A key in the query string (old links) is still accepted.
	if ( isset( $_GET['scaib_recover'] ) && is_string( $_GET['scaib_recover'] ) ) { // phpcs:ignore WordPress.Security.NonceVerification
		$k = '';
		if ( isset( $_POST['scaib_recover_key'] ) && is_string( $_POST['scaib_recover_key'] ) ) { // phpcs:ignore WordPress.Security.NonceVerification
			$k = preg_replace( '/[^A-Za-z0-9]/', '', wp_unslash( $_POST['scaib_recover_key'] ) ); // phpcs:ignore WordPress.Security.NonceVerification, WordPress.Security.ValidatedSanitizedInput
		} elseif ( strlen( wp_unslash( $_GET['scaib_recover'] ) ) > 1 ) { // phpcs:ignore WordPress.Security.NonceVerification, WordPress.Security.ValidatedSanitizedInput
			$k = preg_replace( '/[^A-Za-z0-9]/', '', wp_unslash( $_GET['scaib_recover'] ) ); // phpcs:ignore WordPress.Security.NonceVerification, WordPress.Security.ValidatedSanitizedInput
		}
		if ( '' === $k ) {
			header( 'Content-Type: text/html; charset=utf-8' );
			header( 'X-Robots-Tag: noindex' );
			header( 'Referrer-Policy: no-referrer' );
			header( 'Cache-Control: no-store' );
			echo '<!doctype html><meta charset="utf-8"><title>Recovery</title><body style="font:16px system-ui;max-width:640px;margin:60px auto"><h1>Recover this site</h1><form method="post" action="?scaib_recover=1"><p><label>Recovery key <input name="scaib_recover_key" id="k" autocomplete="off" size="40"></label></p><p><button>Restore the last 2 days of AI changes</button></p></form><script>var h=location.hash.slice(1);if(h){document.getElementById("k").value=h;history.replaceState(null,"",location.pathname+location.search);}</script></body>';
			exit;
		}
		if ( scaibp_guard_recover_page( $k ) ) {
			exit;
		}
		status_header( 403 );
		exit( 'Invalid recovery key.' );
	}
}
