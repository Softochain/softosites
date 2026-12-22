<?php
/**
 * Shared HTTP behaviour for provider adapters: timeouts, retries, safe errors.
 *
 * @package SoftoChain\AIBuilder
 */

namespace SoftoChain\AIBuilder\Providers;

use SoftoChain\AIBuilder\Provider;

defined( 'ABSPATH' ) || exit;

/**
 * Base class.
 */
abstract class Abstract_Provider implements Provider {

	/**
	 * Decrypted config (server side only).
	 *
	 * @var array
	 */
	protected $config = array();

	/**
	 * Constructor.
	 *
	 * @param array $config Provider config.
	 */
	public function __construct( array $config = array() ) {
		$this->config = $config;
	}

	/**
	 * Default note.
	 *
	 * @return string
	 */
	public function note() {
		return '';
	}

	/**
	 * May this provider call a loopback address (local model server)? Off by default.
	 *
	 * @return bool
	 */
	protected function allows_local() {
		return false;
	}

	/**
	 * POST JSON with retries on network errors, 429 and 5xx.
	 *
	 * @param string $url     URL.
	 * @param array  $headers Headers (may contain secrets; never logged or returned).
	 * @param array  $body    Body.
	 * @return array|\WP_Error Decoded JSON.
	 */
	protected function post_json( $url, array $headers, array $body ) {
		$max      = (int) apply_filters( 'softochain_aib_http_attempts', 3 );
		$timeout  = (int) apply_filters( 'softochain_aib_http_timeout', 90 );
		$last_err = null;
		// Private and loopback addresses are blocked (SSRF protection) unless the provider has an explicit
		// admin opt-in for a local model server; see OpenAI_Compatible_Provider::allows_local().
		$send = $this->allows_local() ? 'wp_remote_post' : 'wp_safe_remote_post';
		for ( $attempt = 1; $attempt <= max( 1, $max ); $attempt++ ) {
			$res = $send(
				$url,
				array(
					'timeout'     => $timeout,
					'redirection' => 0,
					'headers'     => array_merge( array( 'Content-Type' => 'application/json' ), $headers ),
					'body'        => wp_json_encode( $body ),
				)
			);
			if ( is_wp_error( $res ) ) {
				$last_err = new \WP_Error( 'softochain_aib_network', $this->scrub( __( 'Could not reach the AI service: ', 'softochain-ai-builder' ) . $res->get_error_message() ), array( 'status' => 502 ) );
			} else {
				$code = (int) wp_remote_retrieve_response_code( $res );
				$raw  = wp_remote_retrieve_body( $res );
				$json = json_decode( $raw, true );
				if ( $code >= 200 && $code < 300 && is_array( $json ) ) {
					return $json;
				}
				$detail = $this->extract_error( $json, $raw );
				if ( 401 === $code || 403 === $code ) {
					return new \WP_Error( 'softochain_aib_auth', $this->scrub( __( 'The AI service rejected the API key or permissions. ', 'softochain-ai-builder' ) . $detail ), array( 'status' => 401 ) );
				}
				$last_err = new \WP_Error(
					429 === $code ? 'softochain_aib_rate_limited' : 'softochain_aib_http_error',
					$this->scrub( sprintf( /* translators: 1: HTTP status, 2: provider message */ __( 'AI service error (HTTP %1$d). %2$s', 'softochain-ai-builder' ), $code, $detail ) ),
					array( 'status' => 429 === $code ? 429 : 502 )
				);
				if ( $code < 500 && 429 !== $code ) {
					return $last_err; // Client error: retrying will not help.
				}
			}
			if ( $attempt < $max ) {
				$delay = (int) apply_filters( 'softochain_aib_retry_delay', $attempt, $attempt );
				if ( $delay > 0 ) {
					sleep( min( 5, $delay ) );
				}
			}
		}
		return $last_err;
	}

	/**
	 * Pull a short error message out of a provider response.
	 *
	 * @param mixed  $json Decoded body.
	 * @param string $raw  Raw body.
	 * @return string
	 */
	private function extract_error( $json, $raw ) {
		$msg = '';
		if ( is_array( $json ) ) {
			if ( isset( $json['error']['message'] ) && is_string( $json['error']['message'] ) ) {
				$msg = $json['error']['message'];
			} elseif ( isset( $json['error'] ) && is_string( $json['error'] ) ) {
				$msg = $json['error'];
			} elseif ( isset( $json['message'] ) && is_string( $json['message'] ) ) {
				$msg = $json['message'];
			}
		}
		if ( '' === $msg ) {
			$msg = is_string( $raw ) ? mb_substr( wp_strip_all_tags( $raw ), 0, 160 ) : '';
		}
		return mb_substr( $msg, 0, 300 );
	}

	/**
	 * Remove anything that looks like one of our secrets from a message.
	 *
	 * @param string $message Message.
	 * @return string
	 */
	protected function scrub( $message ) {
		foreach ( $this->config as $k => $v ) {
			if ( is_string( $v ) && strlen( $v ) >= 8 && ( false !== stripos( $k, 'key' ) || false !== stripos( $k, 'token' ) ) ) {
				$message = str_replace( $v, '[redacted]', $message );
			}
		}
		return preg_replace( '/\b(sk-[A-Za-z0-9_\-]{8,}|AIza[0-9A-Za-z_\-]{20,})\b/', '[redacted]', $message );
	}

	/**
	 * Config accessor.
	 *
	 * @param string $key Key.
	 * @return string
	 */
	protected function cfg( $key ) {
		return isset( $this->config[ $key ] ) ? (string) $this->config[ $key ] : '';
	}

	/**
	 * Shared error for an unconfigured provider.
	 *
	 * @return \WP_Error
	 */
	protected function not_configured() {
		return new \WP_Error( 'softochain_aib_not_configured', __( 'This AI provider is not configured yet. Add its API key in AI Site Builder → Settings.', 'softochain-ai-builder' ), array( 'status' => 400 ) );
	}
}
