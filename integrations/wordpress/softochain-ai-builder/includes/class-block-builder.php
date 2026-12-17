<?php
/**
 * Turns a normalised site plan into native Gutenberg block markup.
 *
 * Only core blocks are produced. All text is escaped. Markup mirrors what the
 * block editor's own save() functions output, so pages open in Gutenberg without
 * "invalid content" recovery prompts.
 *
 * @package SoftoChain\AIBuilder
 */

namespace SoftoChain\AIBuilder;

defined( 'ABSPATH' ) || exit;

/**
 * Gutenberg block generator.
 */
class Block_Builder implements Builder_Adapter {

	/**
	 * Context: url_resolver callable( string $ref ): string, images map, colors.
	 *
	 * @var array
	 */
	private $ctx = array();

	/**
	 * Set rendering context.
	 *
	 * @param array $ctx Keys: resolver (callable), images (array key=>array(id,url,alt)), colors (array).
	 * @return $this
	 */
	public function with_context( array $ctx ) {
		$this->ctx = $ctx;
		return $this;
	}

	/**
	 * Builder_Adapter: render a page.
	 *
	 * @param array $page Page.
	 * @param array $plan Plan.
	 * @return string
	 */
	public function render_page( array $page, array $plan ) {
		if ( empty( $this->ctx['colors'] ) ) {
			$this->ctx['colors'] = $plan['theme']['colors'];
		}
		$out = array();
		foreach ( $page['sections'] as $i => $section ) {
			$section['_key'] = $page['slug'] . ':' . $i;
			$out[]           = $this->render_section( $section );
		}
		return implode( "\n\n", $out );
	}

	/**
	 * Render a blog post body.
	 *
	 * @param array $post Post.
	 * @return string
	 */
	public function render_post( array $post ) {
		$out = array();
		foreach ( $post['paragraphs'] as $p ) {
			$out[] = serialize_block( $this->paragraph( $p ) );
		}
		return implode( "\n\n", $out );
	}

	/**
	 * Render one section as serialized blocks.
	 *
	 * @param array $s Section.
	 * @return string
	 */
	public function render_section( array $s ) {
		$method = 'section_' . $s['type'];
		if ( ! method_exists( $this, $method ) ) {
			return '';
		}
		return serialize_block( $this->$method( $s ) );
	}

	// Section: Section renderers: each returns a parsed-block array.

	/**
	 * Hero.
	 *
	 * @param array $s Section.
	 * @return array
	 */
	private function section_hero( array $s ) {
		$inner   = array();
		$inner[] = $this->heading( $s['heading'], 1, 'center' );
		if ( ! empty( $s['subheading'] ) ) {
			$inner[] = $this->paragraph( $s['subheading'], 'center', 'large' );
		}
		if ( ! empty( $s['cta_label'] ) ) {
			$inner[] = $this->buttons( array( array( $s['cta_label'], isset( $s['cta_url'] ) ? $s['cta_url'] : '' ) ), 'accent' );
		}
		$img = $this->image( $s );
		if ( $img ) {
			$inner[] = $img;
		}
		return $this->section_group( $inner, 'primary', 'hero' );
	}

	/**
	 * About: text, optionally an image beside it.
	 *
	 * @param array $s Section.
	 * @return array
	 */
	private function section_about( array $s ) {
		$text  = array( $this->heading( $s['heading'], 2 ) );
		$paras = isset( $s['paragraphs'] ) ? $s['paragraphs'] : array();
		foreach ( $paras as $p ) {
			$text[] = $this->paragraph( $p );
		}
		$img = $this->image( $s );
		if ( $img ) {
			$cols = $this->columns( array( $text, array( $img ) ) );
			return $this->section_group( array( $cols ), 'background', 'about' );
		}
		return $this->section_group( $text, 'background', 'about' );
	}

	/**
	 * Features / services card grid.
	 *
	 * @param array $s Section.
	 * @return array
	 */
	private function section_features( array $s ) {
		$inner = array( $this->heading( $s['heading'], 2, 'center' ) );
		if ( ! empty( $s['intro'] ) ) {
			$inner[] = $this->paragraph( $s['intro'], 'center' );
		}
		$cards = array();
		foreach ( $s['items'] as $it ) {
			$card = array();
			if ( ! empty( $it['title'] ) ) {
				$card[] = $this->heading( $it['title'], 3 );
			}
			if ( ! empty( $it['text'] ) ) {
				$card[] = $this->paragraph( $it['text'] );
			}
			$cards[] = array( $this->group( $card, 'surface', 'card' ) );
		}
		foreach ( array_chunk( $cards, 3 ) as $row ) {
			$inner[] = $this->columns( $row );
		}
		return $this->section_group( $inner, 'background', $s['type'] );
	}

	/**
	 * Services = features with another pattern name.
	 *
	 * @param array $s Section.
	 * @return array
	 */
	private function section_services( array $s ) {
		return $this->section_features( $s );
	}

	/**
	 * Stats.
	 *
	 * @param array $s Section.
	 * @return array
	 */
	private function section_stats( array $s ) {
		$cols = array();
		foreach ( $s['items'] as $it ) {
			$cols[] = array(
				$this->heading( isset( $it['value'] ) ? $it['value'] : '', 2, 'center' ),
				$this->paragraph( isset( $it['label'] ) ? $it['label'] : '', 'center' ),
			);
		}
		$rows = array();
		foreach ( array_chunk( $cols, 4 ) as $row ) {
			$rows[] = $this->columns( $row );
		}
		return $this->section_group( $rows, 'surface', 'stats' );
	}

	/**
	 * Testimonials.
	 *
	 * @param array $s Section.
	 * @return array
	 */
	private function section_testimonials( array $s ) {
		$inner = array();
		if ( ! empty( $s['heading'] ) ) {
			$inner[] = $this->heading( $s['heading'], 2, 'center' );
		}
		$cols = array();
		foreach ( $s['items'] as $it ) {
			$cols[] = array( $this->quote( isset( $it['quote'] ) ? $it['quote'] : '', isset( $it['author'] ) ? $it['author'] : '' ) );
		}
		foreach ( array_chunk( $cols, 3 ) as $row ) {
			$inner[] = $this->columns( $row );
		}
		return $this->section_group( $inner, 'background', 'testimonials' );
	}

	/**
	 * Pricing.
	 *
	 * @param array $s Section.
	 * @return array
	 */
	private function section_pricing( array $s ) {
		$inner = array( $this->heading( $s['heading'], 2, 'center' ) );
		$cols  = array();
		foreach ( $s['items'] as $it ) {
			$card = array();
			if ( ! empty( $it['name'] ) ) {
				$card[] = $this->heading( $it['name'], 3 );
			}
			if ( ! empty( $it['price'] ) ) {
				$card[] = $this->paragraph( $it['price'], '', 'x-large' );
			}
			if ( ! empty( $it['features'] ) ) {
				$card[] = $this->list_block( $it['features'] );
			}
			if ( ! empty( $it['cta_label'] ) ) {
				$card[] = $this->buttons( array( array( $it['cta_label'], '/contact' ) ), 'primary' );
			}
			$cols[] = array( $this->group( $card, 'surface', 'card' ) );
		}
		foreach ( array_chunk( $cols, 3 ) as $row ) {
			$inner[] = $this->columns( $row );
		}
		return $this->section_group( $inner, 'background', 'pricing' );
	}

	/**
	 * FAQ with core/details blocks.
	 *
	 * @param array $s Section.
	 * @return array
	 */
	private function section_faq( array $s ) {
		$inner = array();
		if ( ! empty( $s['heading'] ) ) {
			$inner[] = $this->heading( $s['heading'], 2, 'center' );
		}
		foreach ( $s['items'] as $it ) {
			if ( empty( $it['question'] ) ) {
				continue;
			}
			$inner[] = $this->block(
				'core/details',
				array(),
				array( $this->paragraph_block( isset( $it['answer'] ) ? $it['answer'] : '' ) ),
				'<details class="wp-block-details"><summary>' . esc_html( $it['question'] ) . '</summary>',
				'</details>'
			);
		}
		return $this->section_group( $inner, 'background', 'faq' );
	}

	/**
	 * Call to action band.
	 *
	 * @param array $s Section.
	 * @return array
	 */
	private function section_cta( array $s ) {
		$inner = array( $this->heading( $s['heading'], 2, 'center' ) );
		if ( ! empty( $s['text'] ) ) {
			$inner[] = $this->paragraph( $s['text'], 'center' );
		}
		if ( ! empty( $s['cta_label'] ) ) {
			$inner[] = $this->buttons( array( array( $s['cta_label'], isset( $s['cta_url'] ) ? $s['cta_url'] : '' ) ), 'accent' );
		}
		return $this->section_group( $inner, 'secondary', 'cta' );
	}

	/**
	 * Contact details (no form: forms are a plugin concern; mailto/tel links instead).
	 *
	 * @param array $s Section.
	 * @return array
	 */
	private function section_contact( array $s ) {
		$inner = array( $this->heading( $s['heading'], 2 ) );
		if ( ! empty( $s['text'] ) ) {
			$inner[] = $this->paragraph( $s['text'] );
		}
		$lines = array();
		if ( ! empty( $s['email'] ) ) {
			$lines[] = '<strong>' . esc_html__( 'Email', 'softochain-ai-builder' ) . ':</strong> <a href="mailto:' . esc_attr( $s['email'] ) . '">' . esc_html( $s['email'] ) . '</a>';
		}
		if ( ! empty( $s['phone'] ) ) {
			$tel     = preg_replace( '/[^0-9+]/', '', $s['phone'] );
			$lines[] = '<strong>' . esc_html__( 'Phone', 'softochain-ai-builder' ) . ':</strong> <a href="tel:' . esc_attr( $tel ) . '">' . esc_html( $s['phone'] ) . '</a>';
		}
		if ( ! empty( $s['address'] ) ) {
			$lines[] = '<strong>' . esc_html__( 'Address', 'softochain-ai-builder' ) . ':</strong> ' . esc_html( $s['address'] );
		}
		if ( ! empty( $s['hours'] ) ) {
			$lines[] = '<strong>' . esc_html__( 'Hours', 'softochain-ai-builder' ) . ':</strong> ' . esc_html( $s['hours'] );
		}
		foreach ( $lines as $line ) {
			$inner[] = $this->paragraph_block( $line, '', '', true );
		}
		return $this->section_group( $inner, 'surface', 'contact' );
	}

	/**
	 * Plain text.
	 *
	 * @param array $s Section.
	 * @return array
	 */
	private function section_text( array $s ) {
		$inner = array();
		if ( ! empty( $s['heading'] ) ) {
			$inner[] = $this->heading( $s['heading'], 2 );
		}
		foreach ( isset( $s['paragraphs'] ) ? $s['paragraphs'] : array() as $p ) {
			$inner[] = $this->paragraph( $p );
		}
		return $this->section_group( $inner, 'background', 'text' );
	}

	/**
	 * Gallery of placeholder / generated images.
	 *
	 * @param array $s Section.
	 * @return array
	 */
	private function section_gallery( array $s ) {
		$inner = array();
		if ( ! empty( $s['heading'] ) ) {
			$inner[] = $this->heading( $s['heading'], 2, 'center' );
		}
		$cols = array();
		foreach ( $s['image_prompts'] as $i => $prompt ) {
			$img = $this->image(
				array(
					'_key'         => $s['_key'] . '#' . $i,
					'image_prompt' => $prompt,
				)
			);
			if ( $img ) {
				$cols[] = array( $img );
			}
		}
		foreach ( array_chunk( $cols, 3 ) as $row ) {
			$inner[] = $this->columns( $row );
		}
		return $this->section_group( $inner, 'background', 'gallery' );
	}

	// Section: Primitive blocks.

	/**
	 * Generic block array for serialize_block().
	 *
	 * @param string $name    Block name.
	 * @param array  $attrs   Attributes.
	 * @param array  $inner   Inner blocks.
	 * @param string $open    HTML before inner blocks.
	 * @param string $close   HTML after inner blocks.
	 * @return array
	 */
	private function block( $name, array $attrs = array(), array $inner = array(), $open = '', $close = '' ) {
		$content = array();
		if ( $inner ) {
			$content[] = $open;
			$n         = count( $inner );
			foreach ( $inner as $i => $unused ) {
				$content[] = null;
				if ( $i < $n - 1 ) {
					$content[] = "\n\n";
				}
			}
			$content[] = $close;
		} else {
			$content[] = $open . $close;
		}
		return array(
			'blockName'    => $name,
			'attrs'        => $attrs,
			'innerBlocks'  => $inner,
			'innerHTML'    => implode( '', array_filter( $content, 'is_string' ) ),
			'innerContent' => $content,
		);
	}

	/**
	 * Colour slug => attrs for block-level colour support.
	 *
	 * @param string $bg_slug Palette slug suffix (primary, secondary, surface, background, accent).
	 * @return array{attrs: array, classes: string[], text_slug: string}
	 */
	private function colour_support( $bg_slug ) {
		$attrs   = array( 'backgroundColor' => 'sc-' . $bg_slug );
		$classes = array( 'has-sc-' . $bg_slug . '-background-color', 'has-background' );
		$text    = $this->text_slug_for( $bg_slug );
		if ( 'surface' !== $bg_slug && 'background' !== $bg_slug ) {
			$attrs['textColor'] = 'sc-' . $text;
			$classes[]          = 'has-sc-' . $text . '-color';
			$classes[]          = 'has-text-color';
		}
		return array(
			'attrs'     => $attrs,
			'classes'   => $classes,
			'text_slug' => $text,
		);
	}

	/**
	 * Pick readable text colour (light "background" or dark "text") for a background slug.
	 *
	 * @param string $bg_slug Slug.
	 * @return string
	 */
	private function text_slug_for( $bg_slug ) {
		$colors = isset( $this->ctx['colors'] ) ? $this->ctx['colors'] : array();
		$hex    = isset( $colors[ $bg_slug ] ) ? $colors[ $bg_slug ] : '#ffffff';
		return self::luminance( $hex ) > 0.45 ? 'text' : 'background';
	}

	/**
	 * Relative luminance of a #rrggbb colour.
	 *
	 * @param string $hex Colour.
	 * @return float
	 */
	public static function luminance( $hex ) {
		$hex = ltrim( (string) $hex, '#' );
		if ( 6 !== strlen( $hex ) ) {
			return 1.0;
		}
		$c = array_map(
			static function ( $v ) {
				$v = hexdec( $v ) / 255;
				return $v <= 0.03928 ? $v / 12.92 : pow( ( $v + 0.055 ) / 1.055, 2.4 );
			},
			str_split( $hex, 2 )
		);
		return 0.2126 * $c[0] + 0.7152 * $c[1] + 0.0722 * $c[2];
	}

	/**
	 * Top-level full-width section group.
	 *
	 * @param array  $inner Inner blocks.
	 * @param string $bg    Background slug.
	 * @param string $name  Section name (CSS hook).
	 * @return array
	 */
	private function section_group( array $inner, $bg, $name ) {
		return $this->group( $inner, $bg, 'sc-section sc-' . $name, true );
	}

	/**
	 * Group block with background colour and padding.
	 *
	 * @param array  $inner Inner blocks.
	 * @param string $bg    Background slug.
	 * @param string $class Extra class names.
	 * @param bool   $full  Full width.
	 * @return array
	 */
	private function group( array $inner, $bg, $class = '', $full = false ) {
		$cs    = $this->colour_support( $bg );
		$pad   = $full ? '4rem' : '1.5rem';
		$attrs = array();
		if ( $full ) {
			$attrs['align'] = 'full';
		}
		if ( '' !== $class ) {
			$attrs['className'] = $class;
		}
		$attrs['style']  = array(
			'spacing' => array(
				'padding' => array(
					'top'    => $pad,
					'bottom' => $pad,
					'left'   => $full ? '1.5rem' : $pad,
					'right'  => $full ? '1.5rem' : $pad,
				),
			),
		);
		$attrs           = array_merge( $attrs, $cs['attrs'] );
		$attrs['layout'] = array( 'type' => 'constrained' );
		$classes         = array( 'wp-block-group' );
		if ( $full ) {
			$classes[] = 'alignfull';
		}
		if ( '' !== $class ) {
			$classes[] = $class;
		}
		$classes = array_merge( $classes, $cs['classes'] );
		$style   = 'padding-top:' . $pad . ';padding-right:' . ( $full ? '1.5rem' : $pad ) . ';padding-bottom:' . $pad . ';padding-left:' . ( $full ? '1.5rem' : $pad );
		return $this->block(
			'core/group',
			$attrs,
			$inner,
			'<div class="' . esc_attr( implode( ' ', $classes ) ) . '" style="' . esc_attr( $style ) . '">',
			'</div>'
		);
	}

	/**
	 * Columns block; each entry is an array of inner blocks for one column.
	 *
	 * @param array $columns Columns.
	 * @return array
	 */
	private function columns( array $columns ) {
		$cols = array();
		foreach ( $columns as $col ) {
			$cols[] = $this->block( 'core/column', array(), $col, '<div class="wp-block-column">', '</div>' );
		}
		return $this->block( 'core/columns', array(), $cols, '<div class="wp-block-columns">', '</div>' );
	}

	/**
	 * Heading.
	 *
	 * @param string $text  Text.
	 * @param int    $level Level 1-6.
	 * @param string $align Alignment.
	 * @return array
	 */
	private function heading( $text, $level = 2, $align = '' ) {
		$attrs   = array();
		$classes = array();
		if ( 2 !== $level ) {
			$attrs['level'] = $level;
		}
		if ( '' !== $align ) {
			$attrs['textAlign'] = $align;
			$classes[]          = 'has-text-align-' . $align;
		}
		$classes[] = 'wp-block-heading';
		return $this->block(
			'core/heading',
			$attrs,
			array(),
			'<h' . $level . ' class="' . implode( ' ', $classes ) . '">' . esc_html( $text ) . '</h' . $level . '>'
		);
	}

	/**
	 * Paragraph as block array (plain text escaped).
	 *
	 * @param string $text  Text.
	 * @param string $align Alignment.
	 * @param string $size  Font size slug.
	 * @return array
	 */
	private function paragraph( $text, $align = '', $size = '' ) {
		return $this->paragraph_block( esc_html( $text ), $align, $size, true );
	}

	/**
	 * Paragraph from HTML or text (already safe HTML when $is_html).
	 *
	 * @param string $html    Inner HTML, or text when !$is_html.
	 * @param string $align   Alignment.
	 * @param string $size    Font size.
	 * @param bool   $is_html Whether $html is trusted HTML.
	 * @return array
	 */
	private function paragraph_block( $html, $align = '', $size = '', $is_html = false ) {
		$attrs   = array();
		$classes = array();
		if ( '' !== $align ) {
			$attrs['align'] = $align;
			$classes[]      = 'has-text-align-' . $align;
		}
		if ( '' !== $size ) {
			$attrs['fontSize'] = $size;
			$classes[]         = 'has-' . $size . '-font-size';
		}
		$inner = $is_html ? $html : esc_html( $html );
		return $this->block(
			'core/paragraph',
			$attrs,
			array(),
			'<p' . ( $classes ? ' class="' . implode( ' ', $classes ) . '"' : '' ) . '>' . $inner . '</p>'
		);
	}

	/**
	 * Bullet list.
	 *
	 * @param string[] $items Items.
	 * @return array
	 */
	private function list_block( array $items ) {
		$li = array();
		foreach ( $items as $item ) {
			$li[] = $this->block( 'core/list-item', array(), array(), '<li>' . esc_html( $item ) . '</li>' );
		}
		return $this->block( 'core/list', array(), $li, '<ul class="wp-block-list">', '</ul>' );
	}

	/**
	 * Quote with citation.
	 *
	 * @param string $quote  Quote.
	 * @param string $author Author.
	 * @return array
	 */
	private function quote( $quote, $author ) {
		return $this->block(
			'core/quote',
			array(),
			array( $this->paragraph( $quote ) ),
			'<blockquote class="wp-block-quote">',
			( '' !== $author ? '<cite>' . esc_html( $author ) . '</cite>' : '' ) . '</blockquote>'
		);
	}

	/**
	 * Buttons block.
	 *
	 * @param array  $buttons Array of array( label, url ).
	 * @param string $bg      Background colour slug.
	 * @return array
	 */
	private function buttons( array $buttons, $bg = 'primary' ) {
		$cs  = $this->colour_support( $bg );
		$out = array();
		foreach ( $buttons as $b ) {
			$url   = $this->resolve_url( isset( $b[1] ) ? $b[1] : '' );
			$class = array_merge( $cs['classes'], array( 'wp-block-button__link', 'wp-element-button' ) );
			$out[] = $this->block(
				'core/button',
				$cs['attrs'],
				array(),
				'<div class="wp-block-button"><a class="' . esc_attr( implode( ' ', $class ) ) . '"' . ( '' !== $url ? ' href="' . esc_url( $url ) . '"' : '' ) . '>' . esc_html( $b[0] ) . '</a></div>'
			);
		}
		return $this->block(
			'core/buttons',
			array(
				'layout' => array(
					'type'           => 'flex',
					'justifyContent' => 'center',
				),
			),
			$out,
			'<div class="wp-block-buttons">',
			'</div>'
		);
	}

	/**
	 * Image block from the attachment prepared for this section, or null.
	 *
	 * @param array $s Section with _key.
	 * @return array|null
	 */
	private function image( array $s ) {
		$key = isset( $s['_key'] ) ? $s['_key'] : '';
		if ( '' === $key || empty( $this->ctx['images'][ $key ] ) ) {
			return null;
		}
		$img = $this->ctx['images'][ $key ];
		$alt = isset( $img['alt'] ) ? $img['alt'] : '';
		return $this->block(
			'core/image',
			array(
				'id'              => (int) $img['id'],
				'sizeSlug'        => 'large',
				'linkDestination' => 'none',
			),
			array(),
			'<figure class="wp-block-image size-large"><img src="' . esc_url( $img['url'] ) . '" alt="' . esc_attr( $alt ) . '" class="wp-image-' . (int) $img['id'] . '"/></figure>'
		);
	}

	/**
	 * Resolve "about" / "/about" to a page permalink; pass real URLs through.
	 *
	 * @param string $ref Reference.
	 * @return string
	 */
	private function resolve_url( $ref ) {
		if ( '' === $ref ) {
			return '';
		}
		if ( isset( $this->ctx['resolver'] ) && is_callable( $this->ctx['resolver'] ) ) {
			return (string) call_user_func( $this->ctx['resolver'], $ref );
		}
		return $ref;
	}
}
