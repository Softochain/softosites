<?php
/**
 * WooCommerce abilities (registered only when WooCommerce is active).
 * They use WooCommerce's own CRUD objects and the native WooCommerce blocks pages.
 *
 * @package SoftoChain\AIBuilder
 */

namespace SoftoChain\AIBuilder;

defined( 'ABSPATH' ) || exit;

/**
 * WooCommerce tools.
 */
class Woo_Tools {

	/**
	 * Product statuses the tools may set.
	 */
	const STATUSES = array( 'draft', 'pending', 'private', 'publish' );

	/**
	 * Hooks.
	 *
	 * @return void
	 */
	public static function init() {
		add_filter( 'softochain_aib_tools', array( __CLASS__, 'add_tools' ) );
		add_filter( 'softochain_aib_undo_change', array( __CLASS__, 'undo' ), 10, 2 );
		add_filter( 'softochain_aib_describe_change', array( __CLASS__, 'describe' ), 10, 2 );
	}

	/**
	 * Is WooCommerce loaded?
	 *
	 * @return bool
	 */
	public static function active() {
		return class_exists( 'WooCommerce' ) && function_exists( 'wc_get_product' );
	}

	/**
	 * Tool list.
	 *
	 * @param array $tools Tools.
	 * @return array
	 */
	public static function add_tools( $tools ) {
		if ( ! self::active() ) {
			return $tools;
		}
		$str     = array( 'type' => 'string' );
		$num     = array( 'type' => array( 'number', 'string' ) );
		$list    = array(
			'type'  => 'array',
			'items' => $str,
		);
		$confirm = Tools::confirm_schema();
		$def     = static function ( $label, $desc, $cap, $props, $required, $cb, $readonly = false, $destructive = false ) {
			return array(
				'label'       => $label,
				'description' => $desc,
				'schema'      => array(
					'type'       => 'object',
					'properties' => $props ? $props : new \stdClass(),
					'required'   => $required,
				),
				'cap'         => $cap,
				'readonly'    => $readonly,
				'destructive' => $destructive,
				'callback'    => $cb,
			);
		};

		$tools['woo-store-status']         = $def( 'WooCommerce status', 'Read WooCommerce version, currency, store pages, enabled payment methods and product count.', 'edit_products', array(), array(), array( __CLASS__, 'status' ), true );
		$tools['woo-setup-store']          = $def(
			'Set up the store',
			'Create the Shop, Cart, Checkout and My account pages (native WooCommerce blocks) and set currency, country, cash on delivery and manual mobile-wallet payments (bKash, Nagad: shown as payment instructions). Changing payment instructions (mobile_wallets) needs the site owner\'s confirmation: the first call only returns a preview and a confirm token.',
			'manage_woocommerce',
			array(
				'currency'       => $str,
				'country'        => array(
					'type'        => 'string',
					'description' => 'Country code, e.g. BD, or BD:DHA',
				),
				'enable_cod'     => array( 'type' => 'boolean' ),
				'mobile_wallets' => array(
					'type'  => 'array',
					'items' => array(
						'type'       => 'object',
						'properties' => array(
							'name'   => $str,
							'number' => $str,
							'note'   => $str,
						),
					),
				),
				'confirm'        => $confirm,
			),
			array(),
			array( __CLASS__, 'setup_store' ),
			false,
			true
		);
		$tools['woo-create-category']      = $def(
			'Create a product category',
			'Create a product category.',
			'manage_product_terms',
			array(
				'name'        => $str,
				'parent'      => $num,
				'description' => $str,
			),
			array( 'name' ),
			array( __CLASS__, 'create_category' )
		);
		$tools['woo-create-attribute']     = $def(
			'Create a global product attribute',
			'Create a global attribute (for example Size) with terms (S, M, L).',
			'manage_product_terms',
			array(
				'name'  => $str,
				'terms' => $list,
			),
			array( 'name' ),
			array( __CLASS__, 'create_attribute' )
		);
		$product_props                     = array(
			'name'              => $str,
			'type'              => array(
				'type' => 'string',
				'enum' => array( 'simple', 'variable' ),
			),
			'regular_price'     => $num,
			'sale_price'        => $num,
			'description'       => $str,
			'short_description' => $str,
			'sku'               => $str,
			'stock_quantity'    => $num,
			'categories'        => $list,
			'image_id'          => $num,
			'status'            => array(
				'type' => 'string',
				'enum' => self::STATUSES,
			),
			'attributes'        => array(
				'type'        => 'array',
				'description' => 'For variable products: [{name:"Size", options:["S","M"]}]',
				'items'       => array( 'type' => 'object' ),
			),
			'variations'        => array(
				'type'        => 'array',
				'description' => 'For variable products: [{attributes:{"Size":"S"}, regular_price:"10", stock_quantity:5}]',
				'items'       => array( 'type' => 'object' ),
			),
		);
		$tools['woo-create-product']       = $def( 'Create a product', 'Create a simple or variable product with categories, price, stock, attributes and variations.', 'publish_products', $product_props, array( 'name' ), array( __CLASS__, 'create_product' ) );
		$tools['woo-update-product']       = $def(
			'Update a product',
			'Change fields of an existing product by id (you must be allowed to edit that product; publishing needs publish_products). Removing a price (empty or 0 regular or sale price) only returns a preview and a confirm token until the site owner approves.',
			'edit_products',
			array_merge(
				array(
					'id'      => $num,
					'confirm' => $confirm,
				),
				$product_props
			),
			array( 'id' ),
			array( __CLASS__, 'update_product' ),
			false,
			true
		);
		$tools['woo-list-products']        = $def(
			'List products',
			'List products (id, name, type, price, stock).',
			'edit_products',
			array(
				'limit'  => $num,
				'search' => $str,
			),
			array(),
			array( __CLASS__, 'list_products' ),
			true
		);
		$tools['woo-create-coupon']        = $def(
			'Create a coupon',
			'Create a discount coupon. Percent coupons are capped at 100. Large discounts (above the site threshold) only return a preview and a confirm token until the site owner approves.',
			'publish_shop_coupons',
			array(
				'code'          => $str,
				'discount_type' => array(
					'type' => 'string',
					'enum' => array( 'percent', 'fixed_cart', 'fixed_product' ),
				),
				'amount'        => $num,
				'expiry_date'   => $str,
				'usage_limit'   => $num,
				'confirm'       => $confirm,
			),
			array( 'code', 'amount' ),
			array( __CLASS__, 'create_coupon' ),
			false,
			true
		);
		$tools['woo-create-shipping-zone'] = $def(
			'Create a shipping zone',
			'Create a shipping zone with regions (country codes) and methods (flat_rate with cost, free_shipping with min_amount, local_pickup).',
			'manage_woocommerce',
			array(
				'name'    => $str,
				'regions' => $list,
				'methods' => array(
					'type'  => 'array',
					'items' => array( 'type' => 'object' ),
				),
			),
			array( 'name' ),
			array( __CLASS__, 'create_shipping_zone' )
		);
		$tools['woo-set-tax']              = $def(
			'Set tax',
			'Turn taxes on or off and add tax rates.',
			'manage_woocommerce',
			array(
				'enabled' => array( 'type' => 'boolean' ),
				'rates'   => array(
					'type'  => 'array',
					'items' => array( 'type' => 'object' ),
				),
			),
			array(),
			array( __CLASS__, 'set_tax' )
		);
		$tools['woo-list-orders']          = $def(
			'List orders',
			'List recent orders (id, status, total, payment method).',
			'edit_shop_orders',
			array( 'limit' => $num ),
			array(),
			array( __CLASS__, 'list_orders' ),
			true
		);
		return $tools;
	}

	/**
	 * Status.
	 *
	 * @return array
	 */
	public static function status() {
		$gateways = array();
		foreach ( WC()->payment_gateways()->payment_gateways() as $g ) {
			if ( 'yes' === $g->enabled ) {
				$gateways[] = $g->id;
			}
		}
		$counts = wp_count_posts( 'product' );
		return array(
			'version'          => WC()->version,
			'currency'         => get_woocommerce_currency(),
			'country'          => get_option( 'woocommerce_default_country' ),
			'pages'            => array(
				'shop'      => (int) wc_get_page_id( 'shop' ),
				'cart'      => (int) wc_get_page_id( 'cart' ),
				'checkout'  => (int) wc_get_page_id( 'checkout' ),
				'myaccount' => (int) wc_get_page_id( 'myaccount' ),
			),
			'enabled_gateways' => $gateways,
			'products'         => (int) $counts->publish,
			'taxes_enabled'    => wc_tax_enabled(),
			'shipping_enabled' => wc_shipping_enabled(),
			'shop_url'         => wc_get_page_permalink( 'shop' ),
			'checkout_url'     => wc_get_checkout_url(),
		);
	}

	/**
	 * Setup store.
	 *
	 * @param array $in Input.
	 * @return array
	 */
	public static function setup_store( array $in ) {
		if ( ! class_exists( 'WC_Install' ) ) {
			return new \WP_Error( 'softochain_aib_woo', 'WooCommerce is not loaded.' );
		}
		$wallets = self::wallet_lines( $in );
		if ( $wallets['names'] ) {
			$gate = Tools::require_confirmation(
				'woo-setup-store',
				$in,
				array(
					'payment_method' => 'bacs',
					'title'          => implode( ' / ', $wallets['names'] ),
					'instructions'   => $wallets['lines'],
					'also'           => array_values( array_intersect( array( 'currency', 'country', 'enable_cod' ), array_keys( array_filter( $in ) ) ) ),
				),
				'Changes the payment instructions customers see at checkout.'
			);
			if ( null !== $gate ) {
				return $gate;
			}
		}
		\WC_Install::create_pages();
		if ( ! empty( $in['currency'] ) ) {
			update_option( 'woocommerce_currency', strtoupper( sanitize_text_field( $in['currency'] ) ) );
		}
		if ( ! empty( $in['country'] ) ) {
			update_option( 'woocommerce_default_country', strtoupper( sanitize_text_field( $in['country'] ) ) );
			update_option( 'woocommerce_specific_allowed_countries', array( strtoupper( substr( sanitize_text_field( $in['country'] ), 0, 2 ) ) ) );
			update_option( 'woocommerce_allowed_countries', 'specific' );
		}
		if ( ! empty( $in['enable_cod'] ) ) {
			$cod            = (array) get_option( 'woocommerce_cod_settings', array() );
			$cod['enabled'] = 'yes';
			update_option( 'woocommerce_cod_settings', $cod );
		}
		if ( $wallets['names'] ) {
			$bacs                = (array) get_option( 'woocommerce_bacs_settings', array() );
			$bacs['enabled']     = 'yes';
			$bacs['title']       = implode( ' / ', $wallets['names'] );
			$bacs['description'] = __( 'Send the payment to the number below, then enter the transaction ID in the order note.', 'softochain-ai-builder' ) . "\n" . implode( "\n", $wallets['lines'] );
			update_option( 'woocommerce_bacs_settings', $bacs );
			// Future hook: a payment adapter can process these wallets automatically.
			do_action( 'softochain_aib_woo_wallets', $in['mobile_wallets'] );
		}
		return self::status();
	}

	/**
	 * Sanitised mobile-wallet names and instruction lines from the input.
	 *
	 * @param array $in Input.
	 * @return array{names: string[], lines: string[]}
	 */
	private static function wallet_lines( array $in ) {
		$names = array();
		$lines = array();
		if ( ! empty( $in['mobile_wallets'] ) && is_array( $in['mobile_wallets'] ) ) {
			foreach ( $in['mobile_wallets'] as $w ) {
				if ( ! is_array( $w ) ) {
					continue;
				}
				$name = sanitize_text_field( $w['name'] ?? '' );
				if ( '' === $name ) {
					continue;
				}
				$names[] = $name;
				$lines[] = $name . ': ' . sanitize_text_field( $w['number'] ?? '' ) . ( ! empty( $w['note'] ) ? ' (' . sanitize_text_field( $w['note'] ) . ')' : '' );
			}
		}
		return array(
			'names' => $names,
			'lines' => $lines,
		);
	}

	/**
	 * Category.
	 *
	 * @param array $in Input.
	 * @return array|\WP_Error
	 */
	public static function create_category( array $in ) {
		$r = wp_insert_term(
			sanitize_text_field( $in['name'] ),
			'product_cat',
			array(
				'parent'      => (int) ( $in['parent'] ?? 0 ),
				'description' => sanitize_textarea_field( $in['description'] ?? '' ),
			)
		);
		if ( is_wp_error( $r ) ) {
			return $r;
		}
		return array( 'term_id' => (int) $r['term_id'] );
	}

	/**
	 * Global attribute.
	 *
	 * @param array $in Input.
	 * @return array|\WP_Error
	 */
	public static function create_attribute( array $in ) {
		$id = wc_create_attribute(
			array(
				'name'         => sanitize_text_field( $in['name'] ),
				'slug'         => wc_sanitize_taxonomy_name( $in['name'] ),
				'type'         => 'select',
				'order_by'     => 'menu_order',
				'has_archives' => false,
			)
		);
		if ( is_wp_error( $id ) ) {
			return $id;
		}
		History::add_change(
			array(
				't'  => 'wc_attribute',
				'id' => (int) $id,
			)
		);
		$tax = wc_attribute_taxonomy_name( $in['name'] );
		if ( ! taxonomy_exists( $tax ) ) {
			register_taxonomy( $tax, 'product', array( 'hierarchical' => false ) );
		}
		$terms = array();
		foreach ( (array) ( $in['terms'] ?? array() ) as $t ) {
			$r = wp_insert_term( sanitize_text_field( $t ), $tax );
			if ( ! is_wp_error( $r ) ) {
				$terms[] = (int) $r['term_id'];
			}
		}
		return array(
			'attribute_id' => (int) $id,
			'taxonomy'     => $tax,
			'terms'        => $terms,
		);
	}

	/**
	 * Resolve category names to ids (creating missing ones).
	 *
	 * @param array $names Names.
	 * @return int[]
	 */
	private static function category_ids( $names ) {
		$ids = array();
		foreach ( (array) $names as $name ) {
			$name = sanitize_text_field( $name );
			if ( '' === $name ) {
				continue;
			}
			$t = term_exists( $name, 'product_cat' );
			if ( ! $t ) {
				$t = wp_insert_term( $name, 'product_cat' );
			}
			if ( ! is_wp_error( $t ) ) {
				$ids[] = (int) ( is_array( $t ) ? $t['term_id'] : $t );
			}
		}
		return $ids;
	}

	/**
	 * Apply common fields to a product object.
	 *
	 * @param \WC_Product $p  Product.
	 * @param array       $in Input.
	 * @return void
	 */
	private static function fill( $p, array $in ) {
		if ( isset( $in['name'] ) ) {
			$p->set_name( sanitize_text_field( $in['name'] ) );
		}
		if ( isset( $in['regular_price'] ) ) {
			$p->set_regular_price( wc_format_decimal( $in['regular_price'] ) );
		}
		if ( isset( $in['sale_price'] ) ) {
			$p->set_sale_price( wc_format_decimal( $in['sale_price'] ) );
		}
		if ( isset( $in['description'] ) ) {
			$p->set_description( wp_kses_post( $in['description'] ) );
		}
		if ( isset( $in['short_description'] ) ) {
			$p->set_short_description( wp_kses_post( $in['short_description'] ) );
		}
		if ( isset( $in['sku'] ) ) {
			$p->set_sku( sanitize_text_field( $in['sku'] ) );
		}
		if ( isset( $in['stock_quantity'] ) && '' !== $in['stock_quantity'] ) {
			$p->set_manage_stock( true );
			$p->set_stock_quantity( (int) $in['stock_quantity'] );
		}
		if ( isset( $in['categories'] ) ) {
			$p->set_category_ids( self::category_ids( $in['categories'] ) );
		}
		if ( ! empty( $in['image_id'] ) ) {
			$p->set_image_id( (int) $in['image_id'] );
		}
		if ( isset( $in['status'] ) ) {
			$p->set_status( $in['status'] );
		}
	}

	/**
	 * Check a requested product status: allow-listed, and publishing needs publish_products.
	 *
	 * @param mixed $status Requested status.
	 * @return true|\WP_Error
	 */
	private static function check_status( $status ) {
		if ( ! is_string( $status ) || ! in_array( $status, self::STATUSES, true ) ) {
			return new \WP_Error( 'softochain_aib_bad_input', 'status must be one of: ' . implode( ', ', self::STATUSES ) . '.', array( 'status' => 400 ) );
		}
		if ( 'publish' === $status && ! current_user_can( 'publish_products' ) ) {
			return new \WP_Error( 'softochain_aib_forbidden', __( 'You are not allowed to publish products.', 'softochain-ai-builder' ), array( 'status' => rest_authorization_required_code() ) );
		}
		return true;
	}

	/**
	 * Does this value remove a price (empty or zero)?
	 *
	 * @param mixed $v Value.
	 * @return bool
	 */
	private static function is_price_removal( $v ) {
		if ( null === $v || '' === $v || ( is_string( $v ) && '' === trim( $v ) ) ) {
			return true;
		}
		return is_numeric( $v ) && 0.0 === (float) $v;
	}

	/**
	 * Create a product.
	 *
	 * @param array $in Input.
	 * @return array|\WP_Error
	 */
	public static function create_product( array $in ) {
		$variable = isset( $in['type'] ) && 'variable' === $in['type'];
		$p        = $variable ? new \WC_Product_Variable() : new \WC_Product_Simple();
		$in       = array_merge( array( 'status' => 'publish' ), $in );
		$ok       = self::check_status( $in['status'] );
		if ( is_wp_error( $ok ) ) {
			return $ok;
		}
		self::fill( $p, $in );
		if ( $variable ) {
			$attrs = array();
			foreach ( (array) ( $in['attributes'] ?? array() ) as $a ) {
				$at = new \WC_Product_Attribute();
				$at->set_name( sanitize_text_field( $a['name'] ?? '' ) );
				$at->set_options( array_map( 'sanitize_text_field', (array) ( $a['options'] ?? array() ) ) );
				$at->set_visible( true );
				$at->set_variation( true );
				$attrs[] = $at;
			}
			$p->set_attributes( $attrs );
		}
		$id = $p->save();
		if ( ! $id ) {
			return new \WP_Error( 'softochain_aib_woo_save', 'The product could not be saved.' );
		}
		$var_ids = array();
		if ( $variable ) {
			foreach ( (array) ( $in['variations'] ?? array() ) as $v ) {
				$var = new \WC_Product_Variation();
				$var->set_parent_id( $id );
				$attrs = array();
				foreach ( (array) ( $v['attributes'] ?? array() ) as $k => $val ) {
					$attrs[ sanitize_title( $k ) ] = sanitize_text_field( $val );
				}
				$var->set_attributes( $attrs );
				if ( isset( $v['regular_price'] ) ) {
					$var->set_regular_price( wc_format_decimal( $v['regular_price'] ) );
				}
				if ( isset( $v['stock_quantity'] ) ) {
					$var->set_manage_stock( true );
					$var->set_stock_quantity( (int) $v['stock_quantity'] );
				}
				$var->set_status( 'publish' );
				$var_ids[] = $var->save();
			}
			\WC_Product_Variable::sync( $id );
		}
		return array(
			'id'         => (int) $id,
			'variations' => $var_ids,
			'url'        => get_permalink( $id ),
		);
	}

	/**
	 * Update a product.
	 *
	 * @param array $in Input.
	 * @return array|\WP_Error
	 */
	public static function update_product( array $in ) {
		$id = isset( $in['id'] ) ? (int) $in['id'] : 0;
		$p  = $id ? wc_get_product( $id ) : false;
		if ( ! $p || ! current_user_can( 'edit_post', $id ) ) {
			return new \WP_Error( 'softochain_aib_not_found', 'No such product, or you are not allowed to edit it.', array( 'status' => 404 ) );
		}
		if ( isset( $in['status'] ) ) {
			$ok = self::check_status( $in['status'] );
			if ( is_wp_error( $ok ) ) {
				return $ok;
			}
			if ( 'publish' === $p->get_status() && 'publish' !== $in['status'] && ! current_user_can( 'publish_post', $id ) ) {
				return new \WP_Error( 'softochain_aib_forbidden', __( 'You are not allowed to unpublish this product.', 'softochain-ai-builder' ), array( 'status' => rest_authorization_required_code() ) );
			}
		}
		$removed = array();
		foreach ( array( 'regular_price', 'sale_price' ) as $field ) {
			$getter = 'get_' . $field;
			if ( array_key_exists( $field, $in ) && self::is_price_removal( $in[ $field ] ) && ! self::is_price_removal( $p->$getter() ) ) {
				$removed[ $field ] = array(
					'from' => $p->$getter(),
					'to'   => (string) $in[ $field ],
				);
			}
		}
		if ( $removed ) {
			$gate = Tools::require_confirmation(
				'woo-update-product',
				$in,
				array(
					'product' => array(
						'id'   => $id,
						'name' => $p->get_name(),
					),
					'prices'  => $removed,
				),
				'Removes a price or makes the product free.'
			);
			if ( null !== $gate ) {
				return $gate;
			}
		}
		unset( $in['id'], $in['type'], $in['confirm'] );
		self::fill( $p, $in );
		$p->save();
		return array(
			'id'  => $p->get_id(),
			'url' => get_permalink( $p->get_id() ),
		);
	}

	/**
	 * List products.
	 *
	 * @param array $in Input.
	 * @return array
	 */
	public static function list_products( array $in ) {
		$q = array(
			'limit'  => min( 100, max( 1, (int) ( $in['limit'] ?? 20 ) ) ),
			'status' => array( 'publish', 'draft', 'private' ),
		);
		if ( ! empty( $in['search'] ) ) {
			$q['s'] = sanitize_text_field( $in['search'] );
		}
		$out = array();
		foreach ( wc_get_products( $q ) as $p ) {
			$out[] = array(
				'id'     => $p->get_id(),
				'name'   => $p->get_name(),
				'type'   => $p->get_type(),
				'price'  => $p->get_price(),
				'stock'  => $p->get_stock_quantity(),
				'status' => $p->get_status(),
			);
		}
		return array( 'products' => $out );
	}

	/**
	 * Coupon.
	 *
	 * @param array $in Input.
	 * @return array|\WP_Error
	 */
	public static function create_coupon( array $in ) {
		$type   = isset( $in['discount_type'] ) ? (string) $in['discount_type'] : 'percent';
		$amount = isset( $in['amount'] ) && is_numeric( $in['amount'] ) ? (float) $in['amount'] : -1.0;
		$code   = wc_format_coupon_code( isset( $in['code'] ) ? (string) $in['code'] : '' );
		if ( ! in_array( $type, array( 'percent', 'fixed_cart', 'fixed_product' ), true ) ) {
			return new \WP_Error( 'softochain_aib_bad_input', 'discount_type must be percent, fixed_cart or fixed_product.', array( 'status' => 400 ) );
		}
		if ( '' === $code || $amount <= 0 ) {
			return new \WP_Error( 'softochain_aib_bad_input', 'code and a positive amount are required.', array( 'status' => 400 ) );
		}
		if ( 'percent' === $type && $amount > 100 ) {
			return new \WP_Error( 'softochain_aib_bad_input', 'A percent coupon cannot be more than 100.', array( 'status' => 400 ) );
		}
		/**
		 * Coupon amounts above these need the site owner's confirmation.
		 *
		 * @param float  $threshold Default 50 (percent) or 100 (fixed, in the store currency).
		 * @param string $type      percent, fixed_cart or fixed_product.
		 */
		$threshold = (float) apply_filters( 'softochain_aib_coupon_confirm_threshold', 'percent' === $type ? 50 : 100, $type );
		if ( $amount > $threshold ) {
			$gate = Tools::require_confirmation(
				'woo-create-coupon',
				$in,
				array(
					'code'          => $code,
					'discount_type' => $type,
					'amount'        => $amount,
					'threshold'     => $threshold,
					'usage_limit'   => empty( $in['usage_limit'] ) ? 'unlimited' : (int) $in['usage_limit'],
					'expiry_date'   => empty( $in['expiry_date'] ) ? 'never' : sanitize_text_field( $in['expiry_date'] ),
				),
				'The discount is above the confirmation threshold.'
			);
			if ( null !== $gate ) {
				return $gate;
			}
		}
		$c = new \WC_Coupon();
		$c->set_code( $code );
		$c->set_discount_type( $type );
		$c->set_amount( wc_format_decimal( $in['amount'] ) );
		if ( ! empty( $in['expiry_date'] ) ) {
			$c->set_date_expires( sanitize_text_field( $in['expiry_date'] ) );
		}
		if ( ! empty( $in['usage_limit'] ) ) {
			$c->set_usage_limit( (int) $in['usage_limit'] );
		}
		$id = $c->save();
		return array(
			'id'   => (int) $id,
			'code' => $c->get_code(),
		);
	}

	/**
	 * Shipping zone.
	 *
	 * @param array $in Input.
	 * @return array|\WP_Error
	 */
	public static function create_shipping_zone( array $in ) {
		$zone = new \WC_Shipping_Zone();
		$zone->set_zone_name( sanitize_text_field( $in['name'] ) );
		$zone->save();
		History::add_change(
			array(
				't'  => 'wc_shipping_zone',
				'id' => (int) $zone->get_id(),
			)
		);
		foreach ( (array) ( $in['regions'] ?? array() ) as $region ) {
			$code = strtoupper( sanitize_text_field( $region ) );
			$zone->add_location( $code, ( false !== strpos( $code, ':' ) ) ? 'state' : 'country' );
		}
		$added = array();
		foreach ( (array) ( $in['methods'] ?? array() ) as $m ) {
			$type = sanitize_key( $m['type'] ?? 'flat_rate' );
			if ( ! in_array( $type, array( 'flat_rate', 'free_shipping', 'local_pickup' ), true ) ) {
				continue;
			}
			$instance = $zone->add_shipping_method( $type );
			$method   = \WC_Shipping_Zones::get_shipping_method( $instance );
			if ( $method ) {
				if ( 'flat_rate' === $type && isset( $m['cost'] ) ) {
					$method->instance_settings['cost'] = wc_format_decimal( $m['cost'] );
				}
				if ( 'free_shipping' === $type && isset( $m['min_amount'] ) ) {
					$method->instance_settings['requires']   = 'min_amount';
					$method->instance_settings['min_amount'] = wc_format_decimal( $m['min_amount'] );
				}
				update_option( $method->get_instance_option_key(), $method->instance_settings );
			}
			$added[] = $type;
		}
		$zone->save();
		return array(
			'zone_id' => (int) $zone->get_id(),
			'methods' => $added,
		);
	}

	/**
	 * Tax.
	 *
	 * @param array $in Input.
	 * @return array
	 */
	public static function set_tax( array $in ) {
		if ( isset( $in['enabled'] ) ) {
			update_option( 'woocommerce_calc_taxes', $in['enabled'] ? 'yes' : 'no' );
		}
		$ids = array();
		foreach ( (array) ( $in['rates'] ?? array() ) as $r ) {
			$id    = \WC_Tax::_insert_tax_rate(
				array(
					'tax_rate_country'  => strtoupper( sanitize_text_field( $r['country'] ?? '' ) ),
					'tax_rate'          => wc_format_decimal( $r['rate'] ?? 0 ),
					'tax_rate_name'     => sanitize_text_field( $r['name'] ?? 'Tax' ),
					'tax_rate_priority' => 1,
					'tax_rate_shipping' => 1,
				)
			);
			$ids[] = (int) $id;
			History::add_change(
				array(
					't'  => 'wc_tax_rate',
					'id' => (int) $id,
				)
			);
		}
		return array(
			'enabled' => wc_tax_enabled(),
			'rates'   => $ids,
		);
	}

	/**
	 * Orders.
	 *
	 * @param array $in Input.
	 * @return array
	 */
	public static function list_orders( array $in ) {
		$out = array();
		foreach ( wc_get_orders(
			array(
				'limit'   => min( 50, max( 1, (int) ( $in['limit'] ?? 10 ) ) ),
				'orderby' => 'date',
				'order'   => 'DESC',
			)
		) as $o ) {
			$out[] = array(
				'id'      => $o->get_id(),
				'status'  => $o->get_status(),
				'total'   => $o->get_total(),
				'payment' => $o->get_payment_method(),
			);
		}
		return array( 'orders' => $out );
	}

	/**
	 * Undo WooCommerce-specific records.
	 *
	 * @param mixed $handled Previous result.
	 * @param array $c       Change.
	 * @return mixed
	 */
	public static function undo( $handled, $c ) {
		if ( null !== $handled || ! self::active() ) {
			return $handled;
		}
		switch ( $c['t'] ) {
			case 'wc_attribute':
				wc_delete_attribute( (int) $c['id'] );
				return true;
			case 'wc_shipping_zone':
				$zone = new \WC_Shipping_Zone( (int) $c['id'] );
				$zone->delete( true );
				return true;
			case 'wc_tax_rate':
				\WC_Tax::_delete_tax_rate( (int) $c['id'] );
				return true;
		}
		return null;
	}

	/**
	 * Label for the history screen.
	 *
	 * @param string $label Label.
	 * @param array  $c     Change.
	 * @return string
	 */
	public static function describe( $label, $c ) {
		return in_array( $c['t'], array( 'wc_attribute', 'wc_shipping_zone', 'wc_tax_rate' ), true ) ? $c['t'] . ' #' . $c['id'] : $label;
	}
}
