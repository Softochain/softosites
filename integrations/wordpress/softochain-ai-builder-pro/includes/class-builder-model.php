<?php
/**
 * Builder-neutral layout model: turns plan sections into simple blocks (heading, text, button, image, row of cards)
 * that the Elementor and Bricks adapters translate into their own formats.
 *
 * @package SoftoChain\AIBuilderPro
 */

namespace SoftoChain\AIBuilderPro;

defined( 'ABSPATH' ) || exit;

/**
 * Layout model.
 */
class Builder_Model {

	/**
	 * Context from the site builder (resolver, images, colors).
	 *
	 * @var array
	 */
	public $ctx = array();

	/**
	 * Receive context.
	 *
	 * @param array $ctx Context.
	 * @return $this
	 */
	public function with_context( array $ctx ) {
		$this->ctx = $ctx;
		return $this;
	}

	/**
	 * Resolve a link.
	 *
	 * @param string $url URL or slug.
	 * @return string
	 */
	protected function link( $url ) {
		$r = isset( $this->ctx['resolver'] ) && is_callable( $this->ctx['resolver'] ) ? call_user_func( $this->ctx['resolver'], $url ) : $url;
		return (string) $r;
	}

	/**
	 * Image URL for a slot.
	 *
	 * @param string $page_slug Page slug.
	 * @param int    $index     Section index.
	 * @param string $suffix    Extra key part.
	 * @return string
	 */
	protected function image( $page_slug, $index, $suffix = '' ) {
		$key = $page_slug . ':' . $index . $suffix;
		$img = $this->ctx['images'][ $key ] ?? null;
		if ( is_array( $img ) ) {
			return (string) ( $img['url'] ?? '' );
		}
		return is_string( $img ) ? $img : '';
	}

	/**
	 * Sections to neutral nodes.
	 *
	 * Each node: type = section; bg = primary|secondary|light|none; children = list of blocks:
	 * heading{text,level}, text{html}, button{label,url}, image{url,alt}, cards{items:[{title,text}]}.
	 *
	 * @param array $page Page.
	 * @return array
	 */
	public function model( array $page ) {
		$out = array();
		foreach ( $page['sections'] as $i => $s ) {
			$kids = array();
			$bg   = 'none';
			$h    = static function ( $t, $l = 2 ) {
				return '' === (string) $t ? array() : array(
					array(
						'k'     => 'heading',
						'text'  => (string) $t,
						'level' => $l,
					),
				);
			};
			$p    = static function ( $t ) {
				return '' === trim( (string) $t ) ? array() : array(
					array(
						'k'    => 'text',
						'html' => '<p>' . esc_html( (string) $t ) . '</p>',
					),
				);
			};
			switch ( $s['type'] ) {
				case 'hero':
					$bg   = 'primary';
					$kids = array_merge( $h( $s['heading'] ?? '', 1 ), $p( $s['subheading'] ?? '' ) );
					if ( ! empty( $s['cta_label'] ) ) {
						$kids[] = array(
							'k'     => 'button',
							'label' => $s['cta_label'],
							'url'   => $this->link( $s['cta_url'] ?? '/contact' ),
						);
					}
					if ( $this->image( $page['slug'], $i ) ) {
						$kids[] = array(
							'k'   => 'image',
							'url' => $this->image( $page['slug'], $i ),
							'alt' => (string) ( $s['heading'] ?? '' ),
						);
					}
					break;
				case 'about':
				case 'text':
					$kids = $h( $s['heading'] ?? '' );
					foreach ( (array) ( $s['paragraphs'] ?? array() ) as $para ) {
						$kids = array_merge( $kids, $p( $para ) );
					}
					if ( $this->image( $page['slug'], $i ) ) {
						$kids[] = array(
							'k'   => 'image',
							'url' => $this->image( $page['slug'], $i ),
							'alt' => (string) ( $s['heading'] ?? '' ),
						);
					}
					break;
				case 'features':
				case 'services':
				case 'testimonials':
				case 'faq':
				case 'stats':
				case 'pricing':
					$bg    = 'light';
					$kids  = array_merge( $h( $s['heading'] ?? '' ), $p( $s['intro'] ?? '' ) );
					$cards = array();
					foreach ( (array) ( $s['items'] ?? array() ) as $it ) {
						$title = $it['title'] ?? $it['name'] ?? $it['question'] ?? $it['value'] ?? $it['author'] ?? '';
						$text  = $it['text'] ?? $it['answer'] ?? $it['quote'] ?? $it['label'] ?? '';
						if ( ! empty( $it['price'] ) ) {
							$title .= ' - ' . $it['price'];
						}
						if ( ! empty( $it['features'] ) && is_array( $it['features'] ) ) {
							$text = implode( ' | ', $it['features'] );
						}
						$cards[] = array(
							'title' => (string) $title,
							'text'  => (string) $text,
						);
					}
					$kids[] = array(
						'k'     => 'cards',
						'items' => $cards,
					);
					break;
				case 'cta':
					$bg   = 'secondary';
					$kids = array_merge( $h( $s['heading'] ?? '' ), $p( $s['text'] ?? '' ) );
					if ( ! empty( $s['cta_label'] ) ) {
						$kids[] = array(
							'k'     => 'button',
							'label' => $s['cta_label'],
							'url'   => $this->link( $s['cta_url'] ?? '/contact' ),
						);
					}
					break;
				case 'contact':
					$kids = array_merge( $h( $s['heading'] ?? '' ), $p( $s['text'] ?? '' ) );
					foreach ( array( 'email', 'phone', 'address', 'hours' ) as $f ) {
						if ( ! empty( $s[ $f ] ) ) {
							$kids = array_merge( $kids, $p( ucfirst( $f ) . ': ' . $s[ $f ] ) );
						}
					}
					break;
				case 'gallery':
					$kids = $h( $s['heading'] ?? '' );
					foreach ( array_keys( (array) ( $s['image_prompts'] ?? array() ) ) as $n ) {
						$u = $this->image( $page['slug'], $i, '#' . $n );
						if ( $u ) {
							$kids[] = array(
								'k'   => 'image',
								'url' => $u,
								'alt' => '',
							);
						}
					}
					break;
			}
			if ( $kids ) {
				$out[] = array(
					'bg'   => $bg,
					'kids' => $kids,
				);
			}
		}
		return $out;
	}

	/**
	 * Plain HTML fallback for post_content (search, feeds, and when the builder is deactivated).
	 *
	 * @param array $model Model.
	 * @return string
	 */
	public function fallback_html( array $model ) {
		$h = '';
		foreach ( $model as $sec ) {
			foreach ( $sec['kids'] as $k ) {
				switch ( $k['k'] ) {
					case 'heading':
						$h .= '<h' . (int) $k['level'] . '>' . esc_html( $k['text'] ) . '</h' . (int) $k['level'] . '>';
						break;
					case 'text':
						$h .= $k['html'];
						break;
					case 'button':
						$h .= '<p><a href="' . esc_url( $k['url'] ) . '">' . esc_html( $k['label'] ) . '</a></p>';
						break;
					case 'cards':
						foreach ( $k['items'] as $c ) {
							$h .= '<h3>' . esc_html( $c['title'] ) . '</h3><p>' . esc_html( $c['text'] ) . '</p>';
						}
						break;
				}
			}
		}
		return $h;
	}

	/**
	 * Section background colour from the plan theme.
	 *
	 * @param string $bg Key.
	 * @return string Hex or empty.
	 */
	protected function bg_color( $bg ) {
		$c = $this->ctx['colors'] ?? array();
		switch ( $bg ) {
			case 'primary':
				return (string) ( $c['primary'] ?? '' );
			case 'secondary':
				return (string) ( $c['secondary'] ?? '' );
			case 'light':
				return '#f5f7f8';
		}
		return '';
	}

	/**
	 * Text colour on a background.
	 *
	 * @param string $bg Key.
	 * @return string
	 */
	protected function fg_color( $bg ) {
		return in_array( $bg, array( 'primary', 'secondary' ), true ) ? '#ffffff' : (string) ( $this->ctx['colors']['text'] ?? '#0f172a' );
	}

	/**
	 * Random element id.
	 *
	 * @return string
	 */
	protected function uid() {
		return substr( md5( uniqid( '', true ) ), 0, 7 );
	}
}
