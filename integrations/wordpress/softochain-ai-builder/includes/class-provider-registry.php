<?php
/**
 * Registry of AI provider adapters.
 *
 * @package SoftoChain\AIBuilder
 */

namespace SoftoChain\AIBuilder;

use SoftoChain\AIBuilder\Providers;

defined( 'ABSPATH' ) || exit;

/**
 * Provider registry (extensible through the `softochain_aib_providers` filter).
 */
class Provider_Registry {

	/**
	 * Id => class name.
	 *
	 * @return array
	 */
	public static function classes() {
		$classes = array(
			'mock'        => Providers\Mock_Provider::class,
			'openai'      => Providers\Openai_Provider::class,
			'anthropic'   => Providers\Anthropic_Provider::class,
			'gemini'      => Providers\Gemini_Provider::class,
			'custom'      => Providers\Openai_Compatible_Provider::class,
			'softochain'  => Providers\Softochain_Provider::class,
			'antigravity' => Providers\Antigravity_Provider::class,
		);
		/**
		 * Register more adapters: id => class implementing SoftoChain\AIBuilder\Provider.
		 */
		return apply_filters( 'softochain_aib_providers', $classes );
	}

	/**
	 * Instantiate a provider with its decrypted config.
	 *
	 * @param string $id Provider id.
	 * @return Provider|null
	 */
	public static function get( $id ) {
		$classes = self::classes();
		if ( ! isset( $classes[ $id ] ) || ! class_exists( $classes[ $id ] ) ) {
			return null;
		}
		$obj = new $classes[ $id ]( Settings::provider_config( $id ) );
		return $obj instanceof Provider ? $obj : null;
	}

	/**
	 * Currently selected provider.
	 *
	 * @return Provider
	 */
	public static function current() {
		$p = self::get( Settings::provider_id() );
		return $p ? $p : new Providers\Mock_Provider();
	}

	/**
	 * Descriptions for the UI (no secrets).
	 *
	 * @return array
	 */
	public static function describe() {
		$out = array();
		foreach ( array_keys( self::classes() ) as $id ) {
			$p = self::get( $id );
			if ( ! $p ) {
				continue;
			}
			$out[] = array(
				'id'         => $p->id(),
				'label'      => $p->label(),
				'note'       => $p->note(),
				'configured' => $p->is_configured(),
				'fields'     => isset( Settings::provider_fields()[ $id ] ) ? Settings::provider_fields()[ $id ] : array(),
			);
		}
		return $out;
	}
}
