<?php
/**
 * Media Library helpers: generated placeholder images and safe URL import.
 *
 * @package SoftoChain\AIBuilder
 */

namespace SoftoChain\AIBuilder;

defined( 'ABSPATH' ) || exit;

/**
 * Media helper.
 */
class Media {

	const KEY_META = '_softochain_aib_media_key';

	/**
	 * Create (or reuse) a gradient placeholder image for a plan slot.
	 *
	 * @param string $key    Stable slot key, e.g. "home:0".
	 * @param string $prompt Image prompt (becomes alt text and is stored for later AI image generation).
	 * @param array  $colors Plan colours.
	 * @return array|null array( id, url, alt ) or null when GD is unavailable.
	 */
	public static function placeholder( $key, $prompt, array $colors ) {
		$existing = get_posts(
			array(
				'post_type'      => 'attachment',
				'post_status'    => 'inherit',
				'meta_key'       => self::KEY_META, // phpcs:ignore WordPress.DB.SlowDBQuery.slow_db_query_meta_key
				'meta_value'     => $key, // phpcs:ignore WordPress.DB.SlowDBQuery.slow_db_query_meta_value
				'posts_per_page' => 1,
				'fields'         => 'ids',
			)
		);
		$alt      = Site_Plan::text( $prompt, 200 );
		if ( $existing ) {
			$id  = (int) $existing[0];
			$url = wp_get_attachment_url( $id );
			if ( $url ) {
				update_post_meta( $id, '_wp_attachment_image_alt', $alt );
				update_post_meta( $id, '_softochain_aib_prompt', $alt );
				return array(
					'id'  => $id,
					'url' => $url,
					'alt' => $alt,
				);
			}
		}
		if ( ! function_exists( 'imagecreatetruecolor' ) ) {
			return null;
		}
		$w  = 1200;
		$h  = 800;
		$im = imagecreatetruecolor( $w, $h );
		$c1 = self::rgb( isset( $colors['primary'] ) ? $colors['primary'] : '#1d4ed8' );
		$c2 = self::rgb( isset( $colors['accent'] ) ? $colors['accent'] : '#f59e0b' );
		for ( $y = 0; $y < $h; $y++ ) {
			$t   = $y / $h;
			$col = imagecolorallocate(
				$im,
				(int) ( $c1[0] + ( $c2[0] - $c1[0] ) * $t ),
				(int) ( $c1[1] + ( $c2[1] - $c1[1] ) * $t ),
				(int) ( $c1[2] + ( $c2[2] - $c1[2] ) * $t )
			);
			imageline( $im, 0, $y, $w, $y, $col );
		}
		$overlay = imagecolorallocatealpha( $im, 255, 255, 255, 100 );
		imagefilledellipse( $im, (int) ( $w * 0.7 ), (int) ( $h * 0.35 ), 520, 520, $overlay );
		imagefilledellipse( $im, (int) ( $w * 0.25 ), (int) ( $h * 0.75 ), 360, 360, $overlay );
		ob_start();
		imagepng( $im, null, 6 );
		$png = (string) ob_get_clean();
		imagedestroy( $im );

		$name   = 'softochain-placeholder-' . sanitize_file_name( str_replace( ':', '-', $key ) ) . '.png';
		$upload = wp_upload_bits( $name, null, $png );
		if ( ! empty( $upload['error'] ) ) {
			return null;
		}
		return self::attach( $upload['file'], $upload['url'], 'image/png', $alt, $key );
	}

	/**
	 * Create the attachment record for a file already in uploads.
	 *
	 * @param string $file Path.
	 * @param string $url  URL.
	 * @param string $mime Mime.
	 * @param string $alt  Alt text.
	 * @param string $key  Slot key.
	 * @return array|null
	 */
	private static function attach( $file, $url, $mime, $alt, $key ) {
		require_once ABSPATH . 'wp-admin/includes/image.php';
		$id = wp_insert_attachment(
			array(
				'post_mime_type' => $mime,
				'post_title'     => '' !== $alt ? mb_substr( $alt, 0, 80 ) : basename( $file ),
				'post_status'    => 'inherit',
			),
			$file
		);
		if ( ! $id || is_wp_error( $id ) ) {
			return null;
		}
		wp_update_attachment_metadata( $id, wp_generate_attachment_metadata( $id, $file ) );
		update_post_meta( $id, '_wp_attachment_image_alt', $alt );
		update_post_meta( $id, self::KEY_META, $key );
		update_post_meta( $id, '_softochain_aib_prompt', $alt );
		return array(
			'id'  => (int) $id,
			'url' => $url,
			'alt' => $alt,
		);
	}

	/**
	 * Import an image from a URL into the Media Library. SSRF-safe (wp_safe_remote_get), images only.
	 *
	 * @param string $url URL.
	 * @param string $alt Alt text.
	 * @return array|\WP_Error array( id, url, alt )
	 */
	public static function import_url( $url, $alt = '' ) {
		$url = esc_url_raw( (string) $url, array( 'http', 'https' ) );
		if ( '' === $url ) {
			return new \WP_Error( 'softochain_aib_bad_url', __( 'Invalid image URL.', 'softochain-ai-builder' ), array( 'status' => 400 ) );
		}
		require_once ABSPATH . 'wp-admin/includes/file.php';
		require_once ABSPATH . 'wp-admin/includes/media.php';
		require_once ABSPATH . 'wp-admin/includes/image.php';
		$tmp = download_url( $url, 30 ); // Uses wp_safe_remote_get: blocks private/loopback hosts.
		if ( is_wp_error( $tmp ) ) {
			return $tmp;
		}
		$check = wp_check_filetype_and_ext( $tmp, basename( wp_parse_url( $url, PHP_URL_PATH ) ? wp_parse_url( $url, PHP_URL_PATH ) : 'image.jpg' ) );
		$info  = @getimagesize( $tmp ); // phpcs:ignore WordPress.PHP.NoSilencedErrors.Discouraged
		if ( false === $info || empty( $info['mime'] ) || 0 !== strpos( $info['mime'], 'image/' ) || 'image/svg+xml' === $info['mime'] ) {
			wp_delete_file( $tmp );
			return new \WP_Error( 'softochain_aib_not_image', __( 'The URL did not return a supported image.', 'softochain-ai-builder' ), array( 'status' => 400 ) );
		}
		$ext  = ( ! empty( $check['ext'] ) ? $check['ext'] : ( 'image/png' === $info['mime'] ? 'png' : ( 'image/gif' === $info['mime'] ? 'gif' : ( 'image/webp' === $info['mime'] ? 'webp' : 'jpg' ) ) ) );
		$file = array(
			'name'     => 'softochain-import-' . wp_generate_password( 8, false ) . '.' . $ext,
			'tmp_name' => $tmp,
		);
		$id   = media_handle_sideload( $file, 0, Site_Plan::text( $alt, 80 ) );
		if ( is_wp_error( $id ) ) {
			wp_delete_file( $tmp );
			return $id;
		}
		update_post_meta( $id, '_wp_attachment_image_alt', Site_Plan::text( $alt, 200 ) );
		return array(
			'id'  => (int) $id,
			'url' => wp_get_attachment_url( $id ),
			'alt' => Site_Plan::text( $alt, 200 ),
		);
	}

	/**
	 * Hex to rgb ints.
	 *
	 * @param string $hex Colour.
	 * @return int[]
	 */
	private static function rgb( $hex ) {
		$hex = ltrim( $hex, '#' );
		return array( hexdec( substr( $hex, 0, 2 ) ), hexdec( substr( $hex, 2, 2 ) ), hexdec( substr( $hex, 4, 2 ) ) );
	}
}
