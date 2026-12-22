<?php
/**
 * Small filesystem helper (WP_Filesystem_Direct) used for the history and snapshot store.
 *
 * @package SoftoChain\AIBuilder
 */

namespace SoftoChain\AIBuilder;

defined( 'ABSPATH' ) || exit;

/**
 * Filesystem helper.
 */
class Fs {

	/**
	 * Direct filesystem object.
	 *
	 * @var \WP_Filesystem_Direct|null
	 */
	private static $fs = null;

	/**
	 * Get the filesystem.
	 *
	 * @return \WP_Filesystem_Direct
	 */
	public static function fs() {
		if ( null === self::$fs ) {
			require_once ABSPATH . 'wp-admin/includes/file.php';
			require_once ABSPATH . 'wp-admin/includes/class-wp-filesystem-base.php';
			require_once ABSPATH . 'wp-admin/includes/class-wp-filesystem-direct.php';
			self::$fs = new \WP_Filesystem_Direct( null );
		}
		return self::$fs;
	}

	/**
	 * Write a file, creating folders.
	 *
	 * @param string $path    Absolute path.
	 * @param string $content Content.
	 * @return bool
	 */
	public static function put( $path, $content ) {
		self::fs();
		wp_mkdir_p( dirname( $path ) );
		return false !== self::fs()->put_contents( $path, $content, defined( 'FS_CHMOD_FILE' ) ? FS_CHMOD_FILE : 0644 );
	}

	/**
	 * Read a file.
	 *
	 * @param string $path Absolute path.
	 * @return string|false
	 */
	public static function get( $path ) {
		return self::fs()->exists( $path ) ? self::fs()->get_contents( $path ) : false;
	}

	/**
	 * Delete a file or folder.
	 *
	 * @param string $path Path.
	 * @return bool
	 */
	public static function rm( $path ) {
		return self::fs()->exists( $path ) ? self::fs()->delete( $path, true ) : true;
	}

	/**
	 * Write a file through a temporary file and a rename, so readers never see a half-written file.
	 *
	 * @param string $path    Absolute path.
	 * @param string $content Content.
	 * @return bool
	 */
	public static function put_atomic( $path, $content ) {
		wp_mkdir_p( dirname( $path ) );
		$tmp = $path . '.tmp-' . substr( md5( uniqid( '', true ) ), 0, 8 );
		if ( ! self::put( $tmp, $content ) ) {
			return false;
		}
		if ( @rename( $tmp, $path ) ) { // phpcs:ignore WordPress.WP.AlternativeFunctions, WordPress.PHP.NoSilencedErrors
			return true;
		}
		// Some filesystems refuse to rename over an existing file: fall back to a plain write.
		self::rm( $tmp );
		return self::put( $path, $content );
	}

	/**
	 * Total size in bytes of a folder (symbolic links are not followed).
	 *
	 * @param string $dir Folder.
	 * @return int
	 */
	public static function size( $dir ) {
		$total = 0;
		if ( ! is_dir( $dir ) ) {
			return 0;
		}
		try {
			$it = new \RecursiveIteratorIterator( new \RecursiveDirectoryIterator( $dir, \FilesystemIterator::SKIP_DOTS ) );
			foreach ( $it as $f ) {
				if ( ! $f->isLink() ) {
					$total += (int) $f->getSize();
				}
			}
		} catch ( \Exception $e ) {
			unset( $e ); // Unreadable folder: count what was seen.
		}
		return $total;
	}

	/**
	 * Copy a folder recursively (used to move the history store to a new place).
	 * Symbolic links are skipped so a planted link cannot pull outside files into the store.
	 *
	 * @param string $from      Source folder.
	 * @param string $to        Target folder (created).
	 * @param bool   $overwrite Replace files that already exist at the target.
	 * @return bool True when every file was copied (or already present).
	 */
	public static function copy_dir( $from, $to, $overwrite = true ) {
		$from = rtrim( str_replace( '\\', '/', $from ), '/' );
		$to   = rtrim( str_replace( '\\', '/', $to ), '/' );
		if ( ! is_dir( $from ) || is_link( $from ) || ! wp_mkdir_p( $to ) ) {
			return false;
		}
		$ok = true;
		foreach ( (array) scandir( $from ) as $name ) {
			if ( '.' === $name || '..' === $name || '' === (string) $name ) {
				continue;
			}
			$src = $from . '/' . $name;
			$dst = $to . '/' . $name;
			if ( is_link( $src ) ) {
				continue;
			}
			if ( is_dir( $src ) ) {
				$ok = self::copy_dir( $src, $dst, $overwrite ) && $ok;
			} elseif ( is_file( $src ) && ( $overwrite || ! file_exists( $dst ) ) ) {
				$ok = @copy( $src, $dst ) && $ok; // phpcs:ignore WordPress.WP.AlternativeFunctions, WordPress.PHP.NoSilencedErrors
			}
		}
		return $ok;
	}
}
