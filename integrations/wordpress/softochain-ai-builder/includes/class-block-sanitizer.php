<?php
/**
 * Validates and sanitises block markup coming from AI output or external agents.
 *
 * Only an allow-list of core blocks and attributes survives; all HTML is passed
 * through wp_kses with a strict tag/attribute list; unknown blocks are rejected.
 *
 * @package SoftoChain\AIBuilder
 */

namespace SoftoChain\AIBuilder;

defined( 'ABSPATH' ) || exit;

/**
 * Block sanitiser.
 */
class Block_Sanitizer {

	const MAX_BYTES = 400000;
	const MAX_DEPTH = 12;

	/**
	 * Allowed blocks => allowed attribute names.
	 *
	 * @return array
	 */
	public static function allowed_blocks() {
		$common = array( 'className', 'style', 'backgroundColor', 'textColor', 'fontSize', 'anchor', 'lock' );
		$map    = array(
			'core/group'           => array_merge( $common, array( 'align', 'layout', 'tagName' ) ),
			'core/columns'         => array_merge( $common, array( 'align', 'verticalAlignment', 'isStackedOnMobile' ) ),
			'core/column'          => array_merge( $common, array( 'verticalAlignment', 'width' ) ),
			'core/heading'         => array_merge( $common, array( 'level', 'textAlign', 'align' ) ),
			'core/paragraph'       => array_merge( $common, array( 'align', 'dropCap' ) ),
			'core/buttons'         => array_merge( $common, array( 'layout' ) ),
			'core/button'          => array_merge( $common, array( 'width', 'linkTarget', 'rel', 'tagName' ) ),
			'core/image'           => array_merge( $common, array( 'id', 'sizeSlug', 'linkDestination', 'align', 'width', 'height', 'aspectRatio', 'scale', 'href' ) ),
			'core/list'            => array_merge( $common, array( 'ordered', 'reversed', 'start', 'type' ) ),
			'core/list-item'       => $common,
			'core/quote'           => array_merge( $common, array( 'align', 'textAlign' ) ),
			'core/details'         => array_merge( $common, array( 'showContent' ) ),
			'core/separator'       => array_merge( $common, array( 'opacity' ) ),
			'core/spacer'          => array( 'height', 'width', 'className', 'style' ),
			'core/cover'           => array_merge( $common, array( 'url', 'id', 'dimRatio', 'overlayColor', 'customOverlayColor', 'minHeight', 'minHeightUnit', 'align', 'isDark', 'focalPoint', 'hasParallax', 'isRepeated', 'contentPosition', 'layout', 'tagName', 'alt', 'useFeaturedImage' ) ),
			'core/navigation-link' => array( 'label', 'type', 'id', 'url', 'kind', 'opensInNewTab', 'className', 'description', 'rel', 'title' ),
			'core/site-title'      => array_merge( $common, array( 'level', 'textAlign', 'isLink', 'linkTarget' ) ),
		);
		/**
		 * Filter the allow-list (a Pro add-on may extend it).
		 *
		 * @param array $map block name => allowed attribute names.
		 */
		return apply_filters( 'softochain_aib_allowed_blocks', $map );
	}

	/**
	 * Allowed HTML for block inner content.
	 *
	 * @return array
	 */
	public static function allowed_html() {
		$g    = array(
			'class'       => true,
			'style'       => true,
			'id'          => true,
			'aria-hidden' => true,
			'aria-label'  => true,
			'role'        => true,
			'lang'        => true,
			'dir'         => true,
		);
		$tags = array();
		foreach ( array( 'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'div', 'span', 'ul', 'ol', 'li', 'blockquote', 'cite', 'figure', 'figcaption', 'strong', 'em', 'b', 'i', 'u', 'mark', 'sub', 'sup', 'br', 'hr', 'summary', 'code', 'small', 's' ) as $t ) {
			$tags[ $t ] = $g;
		}
		$tags['details'] = array_merge( $g, array( 'open' => true ) );
		$tags['a']       = array_merge(
			$g,
			array(
				'href'   => true,
				'target' => true,
				'rel'    => true,
				'title'  => true,
			)
		);
		$tags['img']     = array_merge(
			$g,
			array(
				'src'     => true,
				'alt'     => true,
				'width'   => true,
				'height'  => true,
				'loading' => true,
			)
		);
		return $tags;
	}

	/**
	 * Sanitise block markup.
	 *
	 * @param string $content Serialized blocks.
	 * @return array { content: string, errors: string[], warnings: string[] }
	 */
	public static function sanitize( $content ) {
		$errors   = array();
		$warnings = array();
		$content  = (string) $content;
		if ( strlen( $content ) > self::MAX_BYTES ) {
			return array(
				'content'  => '',
				'errors'   => array( 'Content is larger than the allowed size.' ),
				'warnings' => array(),
			);
		}
		$blocks = parse_blocks( $content );
		$clean  = self::walk( $blocks, 0, $errors, $warnings );
		if ( $errors ) {
			return array(
				'content'  => '',
				'errors'   => array_values( array_unique( $errors ) ),
				'warnings' => $warnings,
			);
		}
		return array(
			'content'  => serialize_blocks( $clean ),
			'errors'   => array(),
			'warnings' => $warnings,
		);
	}

	/**
	 * Walk and rebuild a block tree.
	 *
	 * @param array $blocks   Parsed blocks.
	 * @param int   $depth    Depth.
	 * @param array $errors   Errors.
	 * @param array $warnings Warnings.
	 * @return array
	 */
	private static function walk( array $blocks, $depth, array &$errors, array &$warnings ) {
		$allowed = self::allowed_blocks();
		$out     = array();
		if ( $depth > self::MAX_DEPTH ) {
			$errors[] = 'Blocks are nested too deeply.';
			return $out;
		}
		foreach ( $blocks as $block ) {
			$name = isset( $block['blockName'] ) ? $block['blockName'] : null;
			if ( null === $name ) {
				if ( '' !== trim( wp_strip_all_tags( (string) $block['innerHTML'] ) ) || '' !== trim( (string) $block['innerHTML'] ) ) {
					$errors[] = 'Loose HTML outside of blocks is not allowed; wrap text in core/paragraph.';
				}
				continue;
			}
			if ( ! isset( $allowed[ $name ] ) ) {
				$errors[] = "Block '$name' is not allowed.";
				continue;
			}
			$attrs = array();
			foreach ( (array) $block['attrs'] as $k => $v ) {
				if ( ! in_array( $k, $allowed[ $name ], true ) ) {
					$warnings[] = "Attribute '$k' removed from $name.";
					continue;
				}
				if ( ! self::attr_value_is_safe( $v ) ) {
					$errors[] = "Unsafe value in attribute '$k' of $name.";
					continue 2;
				}
				if ( 'url' === $k || 'href' === $k ) {
					$v = esc_url_raw( (string) $v, array( 'http', 'https', 'mailto', 'tel' ) );
				}
				$attrs[ $k ] = $v;
			}
			$inner_blocks = self::walk( (array) $block['innerBlocks'], $depth + 1, $errors, $warnings );
			$content      = array();
			foreach ( (array) $block['innerContent'] as $piece ) {
				$content[] = null === $piece ? null : wp_kses( $piece, self::allowed_html(), array( 'http', 'https', 'mailto', 'tel' ) );
			}
			$out[] = array(
				'blockName'    => $name,
				'attrs'        => $attrs,
				'innerBlocks'  => $inner_blocks,
				'innerHTML'    => implode( '', array_filter( $content, 'is_string' ) ),
				'innerContent' => $content,
			);
		}
		return $out;
	}

	/**
	 * Attribute values: scalars / nested arrays only, no script-like strings.
	 *
	 * @param mixed $v Value.
	 * @return bool
	 */
	private static function attr_value_is_safe( $v ) {
		if ( is_array( $v ) ) {
			foreach ( $v as $item ) {
				if ( ! self::attr_value_is_safe( $item ) ) {
					return false;
				}
			}
			return true;
		}
		if ( is_string( $v ) ) {
			return ! preg_match( '/<|javascript:|expression\s*\(|data:text\/html|vbscript:|onerror\s*=/i', $v );
		}
		return is_bool( $v ) || is_int( $v ) || is_float( $v ) || null === $v;
	}
}
