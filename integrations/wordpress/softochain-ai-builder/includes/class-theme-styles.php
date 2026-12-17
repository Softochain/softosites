<?php
/**
 * Applies plan colours and fonts to Global Styles (block themes) with a CSS fallback for classic themes.
 *
 * @package SoftoChain\AIBuilder
 */

namespace SoftoChain\AIBuilder;

defined( 'ABSPATH' ) || exit;

/**
 * Theme settings.
 */
class Theme_Styles {

	const OPTION = 'softochain_aib_theme';

	/**
	 * Palette entries from plan colours (+ derived surface tint).
	 *
	 * @param array $colors Colours.
	 * @return array
	 */
	public static function palette( array $colors ) {
		$surface = self::tint( $colors['primary'], 0.92 );
		$labels  = array(
			'primary'    => 'SoftoChain Primary',
			'secondary'  => 'SoftoChain Secondary',
			'accent'     => 'SoftoChain Accent',
			'background' => 'SoftoChain Background',
			'text'       => 'SoftoChain Text',
		);
		$out     = array();
		foreach ( $labels as $k => $label ) {
			$out[] = array(
				'slug'  => 'sc-' . $k,
				'name'  => $label,
				'color' => $colors[ $k ],
			);
		}
		$out[] = array(
			'slug'  => 'sc-surface',
			'name'  => 'SoftoChain Surface',
			'color' => $surface,
		);
		return $out;
	}

	/**
	 * Mix a colour with white.
	 *
	 * @param string $hex   Colour.
	 * @param float  $ratio 0..1 amount of white.
	 * @return string
	 */
	public static function tint( $hex, $ratio ) {
		$hex = ltrim( $hex, '#' );
		$out = '#';
		foreach ( str_split( $hex, 2 ) as $part ) {
			$v    = (int) round( hexdec( $part ) + ( 255 - hexdec( $part ) ) * $ratio );
			$out .= str_pad( dechex( max( 0, min( 255, $v ) ) ), 2, '0', STR_PAD_LEFT );
		}
		return $out;
	}

	/**
	 * Apply.
	 *
	 * @param array $theme Plan theme.
	 * @return array Report.
	 */
	public static function apply( array $theme ) {
		$palette = self::palette( $theme['colors'] );
		$fonts   = Site_Plan::font_stacks();
		update_option(
			self::OPTION,
			array(
				'palette' => $palette,
				'fonts'   => array(
					'heading' => $fonts[ $theme['fonts']['heading'] ],
					'body'    => $fonts[ $theme['fonts']['body'] ],
				),
			),
			false
		);
		$report = array( 'mode' => 'css-fallback' );
		if ( function_exists( 'wp_is_block_theme' ) && wp_is_block_theme() && class_exists( '\WP_Theme_JSON_Resolver' ) ) {
			$post_id = \WP_Theme_JSON_Resolver::get_user_global_styles_post_id();
			if ( $post_id ) {
				$post                                = get_post( $post_id );
				$data                                = json_decode( (string) $post->post_content, true );
				$data                                = is_array( $data ) ? $data : array();
				$data['version']                     = isset( $data['version'] ) ? $data['version'] : 3;
				$data['isGlobalStylesUserThemeJSON'] = true;
				$custom                              = isset( $data['settings']['color']['palette']['custom'] ) ? (array) $data['settings']['color']['palette']['custom'] : array();
				$custom                              = array_values(
					array_filter(
						$custom,
						static function ( $c ) {
							return ! isset( $c['slug'] ) || 0 !== strpos( $c['slug'], 'sc-' );
						}
					)
				);
				$data['settings']['color']['palette']['custom']                    = array_merge( $custom, $palette );
				$data['styles']['color']['background']                             = 'var(--wp--preset--color--sc-background)';
				$data['styles']['color']['text']                                   = 'var(--wp--preset--color--sc-text)';
				$data['styles']['typography']['fontFamily']                        = $fonts[ $theme['fonts']['body'] ];
				$data['styles']['elements']['heading']['typography']['fontFamily'] = $fonts[ $theme['fonts']['heading'] ];
				$data['styles']['elements']['heading']['color']['text']            = 'var(--wp--preset--color--sc-secondary)';
				$data['styles']['elements']['link']['color']['text']               = 'var(--wp--preset--color--sc-primary)';
				wp_update_post(
					array(
						'ID'           => $post_id,
						'post_content' => wp_slash( wp_json_encode( $data ) ),
					)
				);
				$report = array(
					'mode'    => 'global-styles',
					'post_id' => (int) $post_id,
				);
			}
		}
		return $report;
	}

	/**
	 * Front-end fallback so colour classes also work on classic themes (and before Global Styles apply).
	 *
	 * @return void
	 */
	public static function print_fallback_css() {
		$opt = get_option( self::OPTION );
		if ( empty( $opt['palette'] ) ) {
			return;
		}
		$css = ':root{';
		foreach ( $opt['palette'] as $c ) {
			if ( preg_match( '/^[a-z0-9-]+$/', $c['slug'] ) && preg_match( '/^#[0-9a-f]{6}$/i', $c['color'] ) ) {
				$css .= '--wp--preset--color--' . $c['slug'] . ':' . $c['color'] . ';';
			}
		}
		$css .= '}';
		foreach ( $opt['palette'] as $c ) {
			if ( ! preg_match( '/^[a-z0-9-]+$/', $c['slug'] ) ) {
				continue;
			}
			$s    = $c['slug'];
			$css .= ".has-{$s}-background-color{background-color:var(--wp--preset--color--{$s})}.has-{$s}-color{color:var(--wp--preset--color--{$s})}";
		}
		$css .= '.sc-section.has-text-color :is(h1,h2,h3,h4,p){color:inherit}.sc-section .wp-block-column .wp-block-group{height:100%}.sc-section img{max-width:100%;height:auto;border-radius:.5rem}';
		wp_register_style( 'softochain-aib-front', false, array(), SOFTOCHAIN_AIB_VERSION );
		wp_enqueue_style( 'softochain-aib-front' );
		wp_add_inline_style( 'softochain-aib-front', $css );
	}
}
