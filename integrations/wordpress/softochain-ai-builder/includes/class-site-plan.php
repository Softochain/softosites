<?php
/**
 * Site plan: schema, validation and normalisation.
 *
 * A plan is untrusted data (usually written by an AI model). Nothing that is not
 * explicitly allowed here survives normalisation.
 *
 * @package SoftoChain\AIBuilder
 */

namespace SoftoChain\AIBuilder;

defined( 'ABSPATH' ) || exit;

/**
 * Site plan validator.
 */
class Site_Plan {

	const VERSION = 1;

	const MAX_PAGES    = 12;
	const MAX_POSTS    = 6;
	const MAX_SECTIONS = 14;
	const MAX_ITEMS    = 12;

	/**
	 * Font stacks the plan may select. Local system stacks only: no remote font loading.
	 *
	 * @return array key => CSS font-family
	 */
	public static function font_stacks() {
		return array(
			'sans'     => 'system-ui, -apple-system, "Segoe UI", Roboto, "Noto Sans", "Noto Sans Bengali", Arial, sans-serif',
			'serif'    => 'Georgia, "Times New Roman", "Noto Serif", "Noto Serif Bengali", serif',
			'humanist' => '"Trebuchet MS", "Gill Sans", Calibri, "Noto Sans Bengali", sans-serif',
			'mono'     => 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
		);
	}

	/**
	 * Section types and their fields.
	 *
	 * @return array type => array( 'required' => string[] )
	 */
	public static function section_types() {
		return array(
			'hero'         => array( 'required' => array( 'heading' ) ),
			'about'        => array( 'required' => array( 'heading' ) ),
			'features'     => array( 'required' => array( 'heading', 'items' ) ),
			'services'     => array( 'required' => array( 'heading', 'items' ) ),
			'stats'        => array( 'required' => array( 'items' ) ),
			'testimonials' => array( 'required' => array( 'items' ) ),
			'pricing'      => array( 'required' => array( 'heading', 'items' ) ),
			'faq'          => array( 'required' => array( 'items' ) ),
			'cta'          => array( 'required' => array( 'heading' ) ),
			'contact'      => array( 'required' => array( 'heading' ) ),
			'text'         => array( 'required' => array() ),
			'gallery'      => array( 'required' => array( 'image_prompts' ) ),
		);
	}

	/**
	 * Machine-readable description of the schema, used in the AI prompt.
	 *
	 * @return string
	 */
	public static function schema_hint() {
		return <<<'JSON'
{
  "version": 1,
  "site": { "title": "string", "tagline": "string", "language": "en|bn", "category": "string" },
  "theme": {
    "colors": { "primary": "#rrggbb", "secondary": "#rrggbb", "accent": "#rrggbb", "background": "#rrggbb", "text": "#rrggbb" },
    "fonts": { "heading": "sans|serif|humanist|mono", "body": "sans|serif|humanist|mono" }
  },
  "pages": [
    { "slug": "home", "title": "string", "is_home": true, "in_menu": true,
      "sections": [
        { "type": "hero", "heading": "", "subheading": "", "cta_label": "", "cta_url": "/contact", "image_prompt": "" },
        { "type": "about", "heading": "", "paragraphs": ["", ""], "image_prompt": "" },
        { "type": "features|services", "heading": "", "intro": "", "items": [ { "title": "", "text": "" } ] },
        { "type": "stats", "items": [ { "value": "", "label": "" } ] },
        { "type": "testimonials", "heading": "", "items": [ { "quote": "", "author": "" } ] },
        { "type": "pricing", "heading": "", "items": [ { "name": "", "price": "", "features": [""], "cta_label": "" } ] },
        { "type": "faq", "heading": "", "items": [ { "question": "", "answer": "" } ] },
        { "type": "cta", "heading": "", "text": "", "cta_label": "", "cta_url": "" },
        { "type": "contact", "heading": "", "text": "", "email": "", "phone": "", "address": "", "hours": "" },
        { "type": "text", "heading": "", "paragraphs": [""] },
        { "type": "gallery", "heading": "", "image_prompts": [""] }
      ] }
  ],
  "posts": [ { "title": "", "slug": "", "excerpt": "", "paragraphs": [""] } ],
  "shop": { "enabled": false, "currency": "BDT", "country": "BD", "cod": true,
    "products": [ { "name": "", "description": "", "price": "0", "category": "" } ] }
}
JSON;
	}

	/**
	 * Validate and normalise a plan.
	 *
	 * @param mixed $raw Decoded JSON (array) or JSON string.
	 * @return array { plan: array|null, errors: string[], warnings: string[] }
	 */
	public static function validate( $raw ) {
		$errors   = array();
		$warnings = array();

		if ( is_string( $raw ) ) {
			$raw = json_decode( $raw, true );
		}
		if ( ! is_array( $raw ) ) {
			return array(
				'plan'     => null,
				'errors'   => array( 'Plan is not a JSON object.' ),
				'warnings' => array(),
			);
		}

		$site_in = isset( $raw['site'] ) && is_array( $raw['site'] ) ? $raw['site'] : array();
		$lang    = isset( $site_in['language'] ) ? strtolower( (string) $site_in['language'] ) : 'en';
		$site    = array(
			'title'    => self::text( isset( $site_in['title'] ) ? $site_in['title'] : '', 120 ),
			'tagline'  => self::text( isset( $site_in['tagline'] ) ? $site_in['tagline'] : '', 200 ),
			'language' => in_array( $lang, array( 'en', 'bn' ), true ) ? $lang : 'en',
			'category' => self::text( isset( $site_in['category'] ) ? $site_in['category'] : '', 80 ),
		);
		if ( '' === $site['title'] ) {
			$errors[] = 'site.title is required.';
		}

		$theme = self::normalise_theme( isset( $raw['theme'] ) && is_array( $raw['theme'] ) ? $raw['theme'] : array(), $warnings );

		$pages_in = isset( $raw['pages'] ) && is_array( $raw['pages'] ) ? array_values( $raw['pages'] ) : array();
		if ( ! $pages_in ) {
			$errors[] = 'pages must contain at least one page.';
		}
		if ( count( $pages_in ) > self::MAX_PAGES ) {
			$warnings[] = 'Only the first ' . self::MAX_PAGES . ' pages are kept.';
			$pages_in   = array_slice( $pages_in, 0, self::MAX_PAGES );
		}

		$pages = array();
		$slugs = array();
		foreach ( $pages_in as $i => $p ) {
			if ( ! is_array( $p ) ) {
				$errors[] = "pages[$i] is not an object.";
				continue;
			}
			$title = self::text( isset( $p['title'] ) ? $p['title'] : '', 120 );
			if ( '' === $title ) {
				$errors[] = "pages[$i].title is required.";
				continue;
			}
			$slug = self::slug( isset( $p['slug'] ) && '' !== (string) $p['slug'] ? $p['slug'] : $title );
			if ( '' === $slug ) {
				$slug = 'page-' . ( $i + 1 );
			}
			$base = $slug;
			$n    = 2;
			while ( isset( $slugs[ $slug ] ) ) {
				$slug = $base . '-' . $n;
				++$n;
			}
			$slugs[ $slug ] = true;

			$sections_in = isset( $p['sections'] ) && is_array( $p['sections'] ) ? array_values( $p['sections'] ) : array();
			if ( count( $sections_in ) > self::MAX_SECTIONS ) {
				$sections_in = array_slice( $sections_in, 0, self::MAX_SECTIONS );
				$warnings[]  = "pages[$i]: only the first " . self::MAX_SECTIONS . ' sections are kept.';
			}
			$sections = array();
			foreach ( $sections_in as $j => $s ) {
				$sec = self::normalise_section( $s, "pages[$i].sections[$j]", $errors );
				if ( null !== $sec ) {
					$sections[] = $sec;
				}
			}
			if ( ! $sections ) {
				$errors[] = "pages[$i] ($slug) has no valid sections.";
			}
			$pages[] = array(
				'slug'     => $slug,
				'title'    => $title,
				'is_home'  => ! empty( $p['is_home'] ),
				'in_menu'  => ! isset( $p['in_menu'] ) || ! empty( $p['in_menu'] ),
				'sections' => $sections,
			);
		}

		// Exactly one home page.
		$home_idx = null;
		foreach ( $pages as $idx => $pg ) {
			if ( $pg['is_home'] ) {
				if ( null === $home_idx ) {
					$home_idx = $idx;
				} else {
					$pages[ $idx ]['is_home'] = false;
					$warnings[]               = 'More than one home page marked; kept the first.';
				}
			}
		}
		if ( null === $home_idx && $pages ) {
			$pages[0]['is_home'] = true;
			$warnings[]          = 'No home page marked; the first page is the homepage.';
		}

		$posts_in = isset( $raw['posts'] ) && is_array( $raw['posts'] ) ? array_slice( array_values( $raw['posts'] ), 0, self::MAX_POSTS ) : array();
		$posts    = array();
		foreach ( $posts_in as $k => $po ) {
			if ( ! is_array( $po ) ) {
				continue;
			}
			$title = self::text( isset( $po['title'] ) ? $po['title'] : '', 150 );
			if ( '' === $title ) {
				$warnings[] = "posts[$k] skipped: no title.";
				continue;
			}
			$posts[] = array(
				'title'      => $title,
				'slug'       => self::slug( isset( $po['slug'] ) && '' !== (string) $po['slug'] ? $po['slug'] : $title ),
				'excerpt'    => self::text( isset( $po['excerpt'] ) ? $po['excerpt'] : '', 300 ),
				'paragraphs' => self::paragraphs( isset( $po['paragraphs'] ) ? $po['paragraphs'] : array() ),
			);
		}

		$shop = self::normalise_shop( isset( $raw['shop'] ) && is_array( $raw['shop'] ) ? $raw['shop'] : array() );

		if ( $errors ) {
			return array(
				'plan'     => null,
				'errors'   => $errors,
				'warnings' => $warnings,
			);
		}

		return array(
			'plan'     => array(
				'version' => self::VERSION,
				'site'    => $site,
				'theme'   => $theme,
				'pages'   => $pages,
				'posts'   => $posts,
				'shop'    => $shop,
			),
			'errors'   => array(),
			'warnings' => $warnings,
		);
	}

	/**
	 * Normalise the optional shop block (only used when WooCommerce is active).
	 *
	 * @param array $in Raw shop.
	 * @return array
	 */
	private static function normalise_shop( array $in ) {
		$products = array();
		foreach ( array_slice( isset( $in['products'] ) && is_array( $in['products'] ) ? array_values( $in['products'] ) : array(), 0, 24 ) as $p ) {
			if ( ! is_array( $p ) || '' === self::text( isset( $p['name'] ) ? $p['name'] : '', 120 ) ) {
				continue;
			}
			$price      = isset( $p['price'] ) ? preg_replace( '/[^0-9.]/', '', (string) $p['price'] ) : '';
			$products[] = array(
				'name'        => self::text( $p['name'], 120 ),
				'description' => self::text( isset( $p['description'] ) ? $p['description'] : '', 600 ),
				'price'       => '' === $price ? '0' : $price,
				'category'    => self::text( isset( $p['category'] ) ? $p['category'] : '', 60 ),
			);
		}
		return array(
			'enabled'  => ! empty( $in['enabled'] ) && $products,
			'currency' => preg_match( '/^[A-Za-z]{3}$/', (string) ( $in['currency'] ?? '' ) ) ? strtoupper( $in['currency'] ) : 'BDT',
			'country'  => preg_match( '/^[A-Za-z]{2}$/', (string) ( $in['country'] ?? '' ) ) ? strtoupper( $in['country'] ) : 'BD',
			'cod'      => ! isset( $in['cod'] ) || ! empty( $in['cod'] ),
			'products' => $products,
		);
	}

	/**
	 * Normalise one section.
	 *
	 * @param mixed  $s      Raw section.
	 * @param string $path   Path for messages.
	 * @param array  $errors Error accumulator.
	 * @return array|null
	 */
	private static function normalise_section( $s, $path, array &$errors ) {
		if ( ! is_array( $s ) ) {
			$errors[] = "$path is not an object.";
			return null;
		}
		$type  = isset( $s['type'] ) ? sanitize_key( $s['type'] ) : '';
		$types = self::section_types();
		if ( ! isset( $types[ $type ] ) ) {
			$errors[] = "$path.type '" . self::text( isset( $s['type'] ) ? $s['type'] : '', 40 ) . "' is not allowed (use: " . implode( ', ', array_keys( $types ) ) . ').';
			return null;
		}
		$out = array( 'type' => $type );
		foreach ( array( 'heading', 'subheading', 'intro', 'text', 'cta_label', 'email', 'phone', 'address', 'hours', 'image_prompt' ) as $f ) {
			if ( isset( $s[ $f ] ) && is_scalar( $s[ $f ] ) ) {
				$out[ $f ] = self::text( $s[ $f ], 'text' === $f || 'intro' === $f ? 600 : 200 );
			}
		}
		if ( isset( $out['email'] ) && '' !== $out['email'] ) {
			$out['email'] = is_email( $out['email'] ) ? sanitize_email( $out['email'] ) : '';
		}
		if ( isset( $s['cta_url'] ) && is_scalar( $s['cta_url'] ) ) {
			$out['cta_url'] = self::url( $s['cta_url'] );
		}
		if ( isset( $s['paragraphs'] ) ) {
			$out['paragraphs'] = self::paragraphs( $s['paragraphs'] );
		}
		if ( isset( $s['image_prompts'] ) && is_array( $s['image_prompts'] ) ) {
			$out['image_prompts'] = array();
			foreach ( array_slice( array_values( $s['image_prompts'] ), 0, 9 ) as $ip ) {
				if ( is_scalar( $ip ) && '' !== self::text( $ip, 200 ) ) {
					$out['image_prompts'][] = self::text( $ip, 200 );
				}
			}
		}
		if ( isset( $s['items'] ) && is_array( $s['items'] ) ) {
			$out['items'] = array();
			foreach ( array_slice( array_values( $s['items'] ), 0, self::MAX_ITEMS ) as $it ) {
				if ( ! is_array( $it ) ) {
					continue;
				}
				$item = array();
				foreach ( array( 'title', 'text', 'value', 'label', 'quote', 'author', 'name', 'price', 'cta_label', 'question', 'answer' ) as $f ) {
					if ( isset( $it[ $f ] ) && is_scalar( $it[ $f ] ) ) {
						$item[ $f ] = self::text( $it[ $f ], 500 );
					}
				}
				if ( isset( $it['features'] ) && is_array( $it['features'] ) ) {
					$item['features'] = array();
					foreach ( array_slice( array_values( $it['features'] ), 0, 10 ) as $feat ) {
						if ( is_scalar( $feat ) && '' !== self::text( $feat, 150 ) ) {
							$item['features'][] = self::text( $feat, 150 );
						}
					}
				}
				if ( $item ) {
					$out['items'][] = $item;
				}
			}
		}
		foreach ( $types[ $type ]['required'] as $req ) {
			$val = isset( $out[ $req ] ) ? $out[ $req ] : '';
			if ( '' === $val || array() === $val ) {
				$errors[] = "$path ($type) is missing required field '$req'.";
				return null;
			}
		}
		return $out;
	}

	/**
	 * Theme normalisation.
	 *
	 * @param array $t        Raw theme.
	 * @param array $warnings Warning accumulator.
	 * @return array
	 */
	private static function normalise_theme( array $t, array &$warnings ) {
		$default = array(
			'primary'    => '#1d4ed8',
			'secondary'  => '#0f172a',
			'accent'     => '#f59e0b',
			'background' => '#ffffff',
			'text'       => '#111827',
		);
		$colors  = array();
		$in      = isset( $t['colors'] ) && is_array( $t['colors'] ) ? $t['colors'] : array();
		foreach ( $default as $k => $d ) {
			$v = isset( $in[ $k ] ) && is_string( $in[ $k ] ) ? strtolower( trim( $in[ $k ] ) ) : '';
			if ( preg_match( '/^#[0-9a-f]{6}$/', $v ) ) {
				$colors[ $k ] = $v;
			} else {
				if ( '' !== $v ) {
					$warnings[] = "theme.colors.$k invalid; default used.";
				}
				$colors[ $k ] = $d;
			}
		}
		$fonts = array();
		$fin   = isset( $t['fonts'] ) && is_array( $t['fonts'] ) ? $t['fonts'] : array();
		foreach ( array(
			'heading' => 'sans',
			'body'    => 'sans',
		) as $k => $d ) {
			$v           = isset( $fin[ $k ] ) ? sanitize_key( $fin[ $k ] ) : '';
			$fonts[ $k ] = isset( self::font_stacks()[ $v ] ) ? $v : $d;
		}
		return array(
			'colors' => $colors,
			'fonts'  => $fonts,
		);
	}

	/**
	 * Plain single-line text.
	 *
	 * @param mixed $v   Value.
	 * @param int   $max Max chars.
	 * @return string
	 */
	public static function text( $v, $max = 200 ) {
		if ( ! is_scalar( $v ) ) {
			return '';
		}
		$v = trim( wp_strip_all_tags( (string) $v ) );
		$v = preg_replace( '/\s+/u', ' ', $v );
		return function_exists( 'mb_substr' ) ? mb_substr( $v, 0, $max ) : substr( $v, 0, $max );
	}

	/**
	 * Slug.
	 *
	 * @param mixed $v Value.
	 * @return string
	 */
	public static function slug( $v ) {
		return substr( sanitize_title( self::text( $v, 120 ) ), 0, 100 );
	}

	/**
	 * Paragraph list.
	 *
	 * @param mixed $v Value.
	 * @return string[]
	 */
	private static function paragraphs( $v ) {
		if ( is_string( $v ) ) {
			$v = preg_split( '/\n{2,}/', $v );
		}
		$out = array();
		if ( is_array( $v ) ) {
			foreach ( array_slice( array_values( $v ), 0, 10 ) as $p ) {
				$t = self::text( $p, 1500 );
				if ( '' !== $t ) {
					$out[] = $t;
				}
			}
		}
		return $out;
	}

	/**
	 * URL: relative page reference, anchor, or http(s)/mailto/tel.
	 *
	 * @param mixed $v Value.
	 * @return string
	 */
	public static function url( $v ) {
		$v = trim( (string) $v );
		if ( '' === $v ) {
			return '';
		}
		if ( preg_match( '#^/?[a-z0-9][a-z0-9\-/]*$#i', $v ) || 0 === strpos( $v, '#' ) ) {
			return $v;
		}
		return esc_url_raw( $v, array( 'http', 'https', 'mailto', 'tel' ) );
	}
}
