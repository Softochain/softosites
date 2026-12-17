<?php
/**
 * Small filesystem helper (WP_Filesystem_Direct) used for the history store.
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
	 * Total size in bytes of a folder.
	 *
	 * @param string $dir Folder.
	 * @return int
	 */
	public static function size( $dir ) {
		$total = 0;
		if ( ! is_dir( $dir ) ) {
			return 0;
		}
		$it = new \RecursiveIteratorIterator( new \RecursiveDirectoryIterator( $dir, \FilesystemIterator::SKIP_DOTS ) );
		foreach ( $it as $f ) {
			$total += $f->getSize();
		}
		return $total;
	}
}
