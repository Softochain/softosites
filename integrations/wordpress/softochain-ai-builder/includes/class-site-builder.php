<?php
/**
 * Creates the real WordPress site from a validated plan.
 *
 * @package SoftoChain\AIBuilder
 */

namespace SoftoChain\AIBuilder;

defined( 'ABSPATH' ) || exit;

/**
 * Site builder. Callers must have checked capabilities (manage_options).
 */
class Site_Builder {

	const META_SLUG    = '_softochain_aib_slug';
	const META_MANAGED = '_softochain_aib_managed';

	/**
	 * Build.
	 *
	 * @param array $plan Raw or normalised plan.
	 * @param array $opts Options: builder (gutenberg), replace_defaults (bool), images (bool).
	 * @return array|\WP_Error Summary.
	 */
	public static function build( $plan, array $opts = array() ) {
		$opts = wp_parse_args(
			$opts,
			array(
				'builder'          => 'gutenberg',
				'replace_defaults' => true,
				'images'           => true,
			)
		);
		if ( ! Builders_Registry::is_available( $opts['builder'] ) ) {
			return new \WP_Error( 'softochain_aib_builder_locked', __( 'This page builder is part of SoftoChain AI Builder Pro. The free version builds with Gutenberg.', 'softochain-ai-builder' ), array( 'status' => 402 ) );
		}
		$v = Site_Plan::validate( $plan );
		if ( ! $v['plan'] ) {
			return new \WP_Error(
				'softochain_aib_bad_plan',
				__( 'The site plan is not valid.', 'softochain-ai-builder' ),
				array(
					'status' => 400,
					'errors' => $v['errors'],
				)
			);
		}
		$plan     = $v['plan'];
		$warnings = $v['warnings'];

		// Pretty permalinks make page URLs predictable (and the REST API reachable).
		if ( '' === (string) get_option( 'permalink_structure' ) ) {
			global $wp_rewrite;
			$wp_rewrite->set_permalink_structure( '/%postname%/' );
			$wp_rewrite->flush_rules( false );
		}

		// Images for hero / about / gallery slots.
		$images = array();
		if ( $opts['images'] ) {
			foreach ( $plan['pages'] as $page ) {
				foreach ( $page['sections'] as $i => $sec ) {
					$slots = array();
					if ( ! empty( $sec['image_prompt'] ) ) {
						$slots[ $page['slug'] . ':' . $i ] = $sec['image_prompt'];
					}
					if ( ! empty( $sec['image_prompts'] ) ) {
						foreach ( $sec['image_prompts'] as $n => $prompt ) {
							$slots[ $page['slug'] . ':' . $i . '#' . $n ] = $prompt;
						}
					}
					foreach ( $slots as $key => $prompt ) {
						$img = Media::placeholder( $key, $prompt, $plan['theme']['colors'] );
						if ( $img ) {
							$images[ $key ] = $img;
						}
					}
				}
			}
		}

		$home_slug = '';
		foreach ( $plan['pages'] as $pg ) {
			if ( $pg['is_home'] ) {
				$home_slug = $pg['slug'];
			}
		}
		$slugs = wp_list_pluck( $plan['pages'], 'slug' );
		if ( $plan['posts'] && ! in_array( 'blog', $slugs, true ) ) {
			$plan['pages'][] = array(
				'slug'     => 'blog',
				'title'    => 'bn' === $plan['site']['language'] ? 'ব্লগ' : 'Blog',
				'is_home'  => false,
				'in_menu'  => true,
				'sections' => array(),
				'_posts'   => true,
			);
			$slugs[]         = 'blog';
		}

		$url_for = static function ( $ref ) use ( $slugs, $home_slug ) {
			$s = trim( (string) $ref, '/' );
			if ( in_array( $s, $slugs, true ) ) {
				return $s === $home_slug ? home_url( '/' ) : home_url( user_trailingslashit( $s ) );
			}
			return $ref;
		};

		$builder = new Block_Builder();
		$builder->with_context(
			array(
				'resolver' => $url_for,
				'images'   => $images,
				'colors'   => $plan['theme']['colors'],
			)
		);

		// Other builders (add-ons) supply their own adapter; it returns string markup or array( content, meta ).
		$alt     = null;
		$reg     = Builders_Registry::all();
		$meta_of = array();
		if ( 'gutenberg' !== $opts['builder'] && ! empty( $reg[ $opts['builder'] ]['adapter'] ) && class_exists( $reg[ $opts['builder'] ]['adapter'] ) ) {
			$alt = new $reg[ $opts['builder'] ]['adapter']();
			if ( method_exists( $alt, 'with_context' ) ) {
				$alt->with_context( array( 'resolver' => $url_for, 'images' => $images, 'colors' => $plan['theme']['colors'] ) );
			}
		}

		// Render + sanitise everything first, so a bad plan changes nothing.
		$rendered = array();
		foreach ( $plan['pages'] as $page ) {
			if ( $alt && empty( $page['_posts'] ) ) {
				$out = $alt->render_page( $page, $plan );
				if ( is_wp_error( $out ) ) {
					return $out;
				}
				$rendered[ $page['slug'] ] = is_array( $out ) ? (string) ( $out['content'] ?? '' ) : (string) $out;
				$meta_of[ $page['slug'] ]  = is_array( $out ) && ! empty( $out['meta'] ) ? (array) $out['meta'] : array();
				continue;
			}
			$markup = empty( $page['_posts'] ) ? $builder->render_page( $page, $plan ) : '';
			$san    = Block_Sanitizer::sanitize( $markup );
			if ( $san['errors'] ) {
				return new \WP_Error(
					'softochain_aib_unsafe_blocks',
					__( 'Generated blocks failed validation.', 'softochain-ai-builder' ),
					array(
						'status' => 500,
						'errors' => $san['errors'],
					)
				);
			}
			$rendered[ $page['slug'] ] = $san['content'];
		}
		$post_content = array();
		foreach ( $plan['posts'] as $k => $po ) {
			$san = Block_Sanitizer::sanitize( $builder->render_post( $po ) );
			if ( $san['errors'] ) {
				return new \WP_Error(
					'softochain_aib_unsafe_blocks',
					__( 'Generated blocks failed validation.', 'softochain-ai-builder' ),
					array(
						'status' => 500,
						'errors' => $san['errors'],
					)
				);
			}
			$post_content[ $k ] = $san['content'];
		}

		// Site identity.
		update_option( 'blogname', $plan['site']['title'] );
		update_option( 'blogdescription', $plan['site']['tagline'] );

		// Pages.
		$summary_pages = array();
		$ids           = array();
		foreach ( $plan['pages'] as $page ) {
			$id = self::upsert( 'page', $page['slug'], $page['title'], $rendered[ $page['slug'] ], '' );
			if ( is_wp_error( $id ) ) {
				return $id;
			}
			$ids[ $page['slug'] ] = $id;
			foreach ( ( $meta_of[ $page['slug'] ] ?? array() ) as $mk => $mv ) {
				update_post_meta( $id, wp_slash( $mk ), wp_slash( $mv ) );
			}
			$summary_pages[]      = array(
				'id'       => $id,
				'slug'     => $page['slug'],
				'title'    => $page['title'],
				'url'      => get_permalink( $id ),
				'edit_url' => admin_url( 'post.php?post=' . $id . '&action=edit' ),
				'is_home'  => $page['is_home'],
			);
		}

		// Homepage settings.
		update_option( 'show_on_front', 'page' );
		if ( $home_slug && isset( $ids[ $home_slug ] ) ) {
			update_option( 'page_on_front', $ids[ $home_slug ] );
		}
		if ( isset( $ids['blog'] ) ) {
			update_option( 'page_for_posts', $ids['blog'] );
		}

		// Posts.
		$summary_posts = array();
		foreach ( $plan['posts'] as $k => $po ) {
			$pid = self::upsert( 'post', 'post-' . ( $po['slug'] ? $po['slug'] : 'item-' . $k ), $po['title'], $post_content[ $k ], $po['excerpt'], $po['slug'] );
			if ( ! is_wp_error( $pid ) ) {
				$summary_posts[] = array(
					'id'    => $pid,
					'title' => $po['title'],
					'url'   => get_permalink( $pid ),
				);
			}
		}

		// Default content.
		$trashed = array();
		if ( $opts['replace_defaults'] ) {
			foreach ( array(
				'hello-world' => 'post',
				'sample-page' => 'page',
			) as $slug => $type ) {
				$p = get_page_by_path( $slug, OBJECT, $type );
				if ( $p && ! get_post_meta( $p->ID, self::META_MANAGED, true ) && in_array( $p->post_status, array( 'publish', 'draft' ), true ) ) {
					wp_trash_post( $p->ID );
					$trashed[] = $slug;
				}
			}
		}

		$menu     = self::build_menu( $plan, $ids );
		$theme    = Theme_Styles::apply( $plan['theme'] );
		$patterns = self::build_patterns( $plan, $builder, $images );

		$shop_result = self::build_shop( $plan );
		if ( $shop_result ) {
			$warnings = array_merge( $warnings, $shop_result['warnings'] );
		}

		update_option( 'softochain_aib_last_plan', $plan, false );
		update_option( 'softochain_aib_built_at', time(), false );
		do_action( 'softochain_aib_site_built', $plan, $ids );

		return array(
			'pages'    => $summary_pages,
			'posts'    => $summary_posts,
			'menu'     => $menu,
			'theme'    => $theme,
			'patterns' => $patterns,
			'images'   => count( $images ),
			'trashed'  => $trashed,
			'warnings' => $warnings,
			'home_url' => home_url( '/' ),
			'builder'  => $opts['builder'],
			'shop'     => $shop_result ? $shop_result['summary'] : null,
		);
	}

	/**
	 * Create the WooCommerce store and products from the plan (needs WooCommerce).
	 *
	 * @param array $plan Plan.
	 * @return array|null
	 */
	private static function build_shop( array $plan ) {
		if ( empty( $plan['shop']['enabled'] ) ) {
			return null;
		}
		if ( ! Woo_Tools::active() ) {
			return array(
				'summary'  => null,
				'warnings' => array( __( 'The plan includes a shop, but WooCommerce is not active, so no store was created.', 'softochain-ai-builder' ) ),
			);
		}
		$shop     = $plan['shop'];
		$setup    = Woo_Tools::setup_store(
			array(
				'currency'   => $shop['currency'],
				'country'    => $shop['country'],
				'enable_cod' => $shop['cod'],
			)
		);
		$products = array();
		$warnings = array();
		foreach ( $shop['products'] as $p ) {
			$r = Woo_Tools::create_product(
				array(
					'name'          => $p['name'],
					'description'   => $p['description'],
					'type'          => 'simple',
					'regular_price' => $p['price'],
					'categories'    => '' === $p['category'] ? array() : array( $p['category'] ),
				)
			);
			if ( is_wp_error( $r ) ) {
				$warnings[] = $r->get_error_message();
				continue;
			}
			$products[] = (int) $r['id'];
		}
		return array(
			'summary'  => array(
				'products' => $products,
				'pages'    => is_wp_error( $setup ) ? array() : $setup['pages'],
			),
			'warnings' => $warnings,
		);
	}

	/**
	 * Does the active block theme ship a no-title page template?
	 *
	 * @return bool
	 */
	private static function has_no_title_template() {
		static $has = null;
		if ( null === $has ) {
			$has = false;
			if ( function_exists( 'wp_is_block_theme' ) && wp_is_block_theme() && function_exists( 'get_block_templates' ) ) {
				foreach ( get_block_templates( array( 'slug__in' => array( 'page-no-title' ) ), 'wp_template' ) as $t ) {
					$has = true;
				}
			}
		}
		return $has;
	}

	/**
	 * Create or update a post keyed by our meta.
	 *
	 * @param string $type    Post type.
	 * @param string $key     Key.
	 * @param string $title   Title.
	 * @param string $content Content.
	 * @param string $excerpt Excerpt.
	 * @param string $name    Slug.
	 * @return int|\WP_Error
	 */
	private static function upsert( $type, $key, $title, $content, $excerpt, $name = '' ) {
		$found = get_posts(
			array(
				'post_type'      => $type,
				'post_status'    => 'any',
				'meta_key'       => self::META_SLUG, // phpcs:ignore WordPress.DB.SlowDBQuery.slow_db_query_meta_key
				'meta_value'     => $key, // phpcs:ignore WordPress.DB.SlowDBQuery.slow_db_query_meta_value
				'posts_per_page' => 1,
				'fields'         => 'ids',
			)
		);
		$data  = array(
			'post_type'    => $type,
			'post_title'   => $title,
			'post_content' => $content,
			'post_excerpt' => $excerpt,
			'post_status'  => 'publish',
		);
		if ( '' !== $name || 'page' === $type ) {
			$data['post_name'] = '' !== $name ? $name : preg_replace( '/^post-/', '', $key );
		}
		if ( $found ) {
			$data['ID'] = (int) $found[0];
			$id         = wp_update_post( wp_slash( $data ), true );
		} else {
			$id = wp_insert_post( wp_slash( $data ), true );
		}
		if ( is_wp_error( $id ) ) {
			return $id;
		}
		update_post_meta( $id, self::META_SLUG, $key );
		update_post_meta( $id, self::META_MANAGED, 1 );
		if ( 'page' === $type && self::has_no_title_template() ) {
			// Sections carry their own headings; avoid a duplicate page title.
			update_post_meta( $id, '_wp_page_template', 'page-no-title' );
		}
		return (int) $id;
	}

	/**
	 * Navigation: a block-theme wp_navigation entity AND a classic menu.
	 *
	 * @param array $plan Plan.
	 * @param array $ids  slug => page id.
	 * @return array
	 */
	private static function build_menu( array $plan, array $ids ) {
		$links = array();
		foreach ( $plan['pages'] as $page ) {
			if ( ! $page['in_menu'] || ! isset( $ids[ $page['slug'] ] ) ) {
				continue;
			}
			$links[] = array(
				'id'    => $ids[ $page['slug'] ],
				'label' => $page['title'],
				'url'   => $page['is_home'] ? home_url( '/' ) : get_permalink( $ids[ $page['slug'] ] ),
			);
		}
		// Block navigation.
		$markup = '';
		foreach ( $links as $l ) {
			$markup .= serialize_block(
				array(
					'blockName'    => 'core/navigation-link',
					'attrs'        => array(
						'label' => $l['label'],
						'type'  => 'page',
						'id'    => $l['id'],
						'url'   => $l['url'],
						'kind'  => 'post-type',
					),
					'innerBlocks'  => array(),
					'innerHTML'    => '',
					'innerContent' => array(),
				)
			) . "\n\n";
		}
		$nav_id = self::upsert( 'wp_navigation', 'primary-navigation', __( 'Primary menu', 'softochain-ai-builder' ), trim( $markup ), '' );
		$nav_id = is_wp_error( $nav_id ) ? 0 : $nav_id;

		// Classic menu.
		$menu_name = 'SoftoChain Primary';
		$menu      = wp_get_nav_menu_object( $menu_name );
		$menu_id   = $menu ? (int) $menu->term_id : (int) wp_create_nav_menu( $menu_name );
		if ( $menu_id ) {
			foreach ( (array) wp_get_nav_menu_items( $menu_id ) as $old ) {
				wp_delete_post( $old->ID, true );
			}
			foreach ( $links as $l ) {
				wp_update_nav_menu_item(
					$menu_id,
					0,
					array(
						'menu-item-title'     => $l['label'],
						'menu-item-object'    => 'page',
						'menu-item-object-id' => $l['id'],
						'menu-item-type'      => 'post_type',
						'menu-item-status'    => 'publish',
					)
				);
			}
			$locations = get_nav_menu_locations();
			foreach ( array_keys( get_registered_nav_menus() ) as $loc ) {
				$locations[ $loc ] = $menu_id;
				break;
			}
			set_theme_mod( 'nav_menu_locations', $locations );
		}
		return array(
			'navigation_id' => $nav_id,
			'classic_menu'  => $menu_id,
			'items'         => wp_list_pluck( $links, 'label' ),
		);
	}

	/**
	 * Reusable (unsynced) block patterns for each section type used.
	 *
	 * @param array         $plan    Plan.
	 * @param Block_Builder $builder Builder.
	 * @param array         $images  Images.
	 * @return array
	 */
	private static function build_patterns( array $plan, Block_Builder $builder, array $images ) {
		$out  = array();
		$seen = array();
		foreach ( $plan['pages'] as $page ) {
			foreach ( $page['sections'] as $i => $sec ) {
				if ( isset( $seen[ $sec['type'] ] ) ) {
					continue;
				}
				$seen[ $sec['type'] ] = true;
				$sec['_key']          = $page['slug'] . ':' . $i;
				$san                  = Block_Sanitizer::sanitize( $builder->render_section( $sec ) );
				if ( $san['errors'] ) {
					continue;
				}
				/* translators: %s: section type */
				$title = sprintf( __( 'SoftoChain – %s', 'softochain-ai-builder' ), ucfirst( $sec['type'] ) );
				$id    = self::upsert( 'wp_block', 'pattern-' . $sec['type'], $title, $san['content'], '' );
				if ( is_wp_error( $id ) ) {
					continue;
				}
				update_post_meta( $id, 'wp_pattern_sync_status', 'unsynced' );
				if ( taxonomy_exists( 'wp_pattern_category' ) ) {
					wp_set_object_terms( $id, 'SoftoChain', 'wp_pattern_category' );
				}
				$out[] = array(
					'id'    => $id,
					'title' => $title,
				);
			}
		}
		return $out;
	}
}
