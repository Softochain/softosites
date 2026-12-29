<?php
/**
 * Plugin settings. Secrets are encrypted at rest and never returned to the browser.
 *
 * @package SoftoChain\AIBuilder
 */

namespace SoftoChain\AIBuilder;

defined( 'ABSPATH' ) || exit;

/**
 * Settings storage.
 */
class Settings {

	const OPTION          = 'softochain_aib_settings';
	const HOSTED_ENDPOINT = 'https://aisitebuilder.softochain.com/api/builder';

	/**
	 * Per-provider field definitions: name => type (text|secret|url).
	 *
	 * @return array
	 */
	public static function provider_fields() {
		return array(
			'mock'        => array(),
			'openai'      => array(
				'api_key' => 'secret',
				'model'   => 'text',
			),
			'anthropic'   => array(
				'api_key' => 'secret',
				'model'   => 'text',
			),
			'gemini'      => array(
				'api_key' => 'secret',
				'model'   => 'text',
			),
			'custom'      => array(
				'base_url' => 'url',
				'api_key'  => 'secret',
				'model'    => 'text',
			),
			'softochain'  => array(
				'endpoint' => 'url',
				'token'    => 'secret',
			),
			'antigravity' => array(),
		);
	}

	/**
	 * Defaults.
	 *
	 * @return array
	 */
	public static function defaults() {
		return array(
			'provider'    => 'mock',
			'daily_limit' => 20,
			'providers'   => array(
				'openai'     => array( 'model' => 'gpt-4o-mini' ),
				'anthropic'  => array( 'model' => 'claude-sonnet-4-5' ),
				'gemini'     => array( 'model' => 'gemini-3-flash-preview' ),
				'custom'     => array(
					'base_url' => 'https://api.openai.com/v1',
					'model'    => 'gpt-4o-mini',
				),
				'softochain' => array( 'endpoint' => self::HOSTED_ENDPOINT ),
			),
		);
	}

	/**
	 * Raw stored settings merged with defaults (secrets still encrypted).
	 *
	 * @return array
	 */
	public static function raw() {
		$stored = get_option( self::OPTION, array() );
		$stored = is_array( $stored ) ? $stored : array();
		return array_replace_recursive( self::defaults(), $stored );
	}

	/**
	 * Selected provider id.
	 *
	 * @return string
	 */
	public static function provider_id() {
		$id = (string) self::raw()['provider'];
		return isset( self::provider_fields()[ $id ] ) ? $id : 'mock';
	}

	/**
	 * Daily generation limit (0 = unlimited), filterable for plans / licences.
	 *
	 * @return int
	 */
	public static function daily_limit() {
		$limit = (int) self::raw()['daily_limit'];
		return (int) apply_filters( 'softochain_aib_daily_limit', max( 0, $limit ) );
	}

	/**
	 * Decrypted provider config for server-side use only.
	 *
	 * @param string $provider Provider id.
	 * @return array
	 */
	public static function provider_config( $provider ) {
		$raw    = self::raw();
		$fields = isset( self::provider_fields()[ $provider ] ) ? self::provider_fields()[ $provider ] : array();
		$stored = isset( $raw['providers'][ $provider ] ) ? (array) $raw['providers'][ $provider ] : array();
		$out    = array();
		foreach ( $fields as $name => $type ) {
			$value = isset( $stored[ $name ] ) ? (string) $stored[ $name ] : '';
			if ( 'secret' === $type ) {
				$value = Crypto::decrypt( $value );
			}
			$out[ $name ] = $value;
		}
		return $out;
	}

	/**
	 * Browser-safe view: secrets replaced by a "has key" flag and last 4 chars.
	 *
	 * @return array
	 */
	public static function public_view() {
		$raw  = self::raw();
		$view = array(
			'provider'    => self::provider_id(),
			'daily_limit' => (int) $raw['daily_limit'],
			'providers'   => array(),
		);
		foreach ( self::provider_fields() as $id => $fields ) {
			$entry  = array();
			$stored = isset( $raw['providers'][ $id ] ) ? (array) $raw['providers'][ $id ] : array();
			foreach ( $fields as $name => $type ) {
				$value = isset( $stored[ $name ] ) ? (string) $stored[ $name ] : '';
				if ( 'secret' === $type ) {
					$plain                    = Crypto::decrypt( $value );
					$entry[ $name . '_set' ]  = '' !== $plain;
					$entry[ $name . '_hint' ] = Crypto::mask( $plain );
				} else {
					$entry[ $name ] = $value;
				}
			}
			$view['providers'][ $id ] = $entry;
		}
		return $view;
	}

	/**
	 * Validate and store new settings. Empty secret input keeps the stored secret;
	 * "<name>_clear" => true removes it.
	 *
	 * @param array $input Input (from REST).
	 * @return array|\WP_Error Public view or error.
	 */
	public static function update( array $input ) {
		$current = self::raw();
		$fields  = self::provider_fields();

		if ( isset( $input['provider'] ) ) {
			$id = sanitize_key( $input['provider'] );
			if ( ! isset( $fields[ $id ] ) ) {
				return new \WP_Error( 'softochain_aib_bad_provider', __( 'Unknown AI provider.', 'softochain-ai-builder' ), array( 'status' => 400 ) );
			}
			$current['provider'] = $id;
		}
		if ( isset( $input['daily_limit'] ) ) {
			$current['daily_limit'] = max( 0, min( 10000, (int) $input['daily_limit'] ) );
		}
		if ( isset( $input['providers'] ) && is_array( $input['providers'] ) ) {
			foreach ( $input['providers'] as $pid => $values ) {
				$pid = sanitize_key( $pid );
				if ( ! isset( $fields[ $pid ] ) || ! is_array( $values ) ) {
					continue;
				}
				foreach ( $fields[ $pid ] as $name => $type ) {
					if ( 'secret' === $type ) {
						if ( ! empty( $values[ $name . '_clear' ] ) ) {
							$current['providers'][ $pid ][ $name ] = '';
						} elseif ( isset( $values[ $name ] ) && is_string( $values[ $name ] ) && '' !== trim( $values[ $name ] ) ) {
							$current['providers'][ $pid ][ $name ] = Crypto::encrypt( trim( $values[ $name ] ) );
						}
					} elseif ( isset( $values[ $name ] ) ) {
						if ( 'url' === $type ) {
							$url = trim( (string) $values[ $name ] );
							if ( '' !== $url ) {
								if ( 'softochain' === $pid && 'endpoint' === $name ) {
									if ( ! self::is_allowed_hosted_url( $url ) ) {
										return new \WP_Error( 'softochain_aib_bad_url', __( 'Invalid URL for endpoint. Use https:// (http:// is only allowed for localhost).', 'softochain-ai-builder' ), array( 'status' => 400 ) );
									}
								} elseif ( ! self::is_allowed_url( $url ) ) {
									/* translators: %s: field name */
									return new \WP_Error( 'softochain_aib_bad_url', sprintf( __( 'Invalid URL for %s. Use http(s).', 'softochain-ai-builder' ), $name ), array( 'status' => 400 ) );
								}
							}
							$current['providers'][ $pid ][ $name ] = '' === $url ? '' : esc_url_raw( untrailingslashit( $url ) );
						} else {
							$current['providers'][ $pid ][ $name ] = sanitize_text_field( (string) $values[ $name ] );
						}
					}
				}
			}
		}
		update_option( self::OPTION, $current, false );
		return self::public_view();
	}

	/**
	 * Only http(s) URLs are accepted for custom endpoints.
	 *
	 * @param string $url URL.
	 * @return bool
	 */
	public static function is_allowed_url( $url ) {
		$parts = wp_parse_url( $url );
		return is_array( $parts ) && isset( $parts['scheme'], $parts['host'] ) && in_array( $parts['scheme'], array( 'http', 'https' ), true );
	}

	/**
	 * Hosted endpoints must use HTTPS (http:// is allowed only for loopback addresses).
	 *
	 * @param string $url URL.
	 * @return bool
	 */
	public static function is_allowed_hosted_url( $url ) {
		$parts = wp_parse_url( $url );
		if ( ! is_array( $parts ) || empty( $parts['scheme'] ) || empty( $parts['host'] ) ) {
			return false;
		}
		if ( isset( $parts['user'] ) || isset( $parts['pass'] ) ) {
			return false;
		}
		$scheme = strtolower( (string) $parts['scheme'] );
		if ( 'https' === $scheme ) {
			return true;
		}
		if ( 'http' === $scheme ) {
			$host = strtolower( trim( (string) $parts['host'], '[]' ) );
			return in_array( $host, array( 'localhost', '127.0.0.1', '::1' ), true );
		}
		return false;
	}
}
