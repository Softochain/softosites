<?php
/**
 * Encrypts secrets (API keys) at rest, keyed from the WordPress salts.
 *
 * @package SoftoChain\AIBuilder
 */

namespace SoftoChain\AIBuilder;

defined( 'ABSPATH' ) || exit;

/**
 * Authenticated encryption (libsodium secretbox, OpenSSL AES-256-GCM as fallback).
 */
class Crypto {

	const PREFIX = 'sca1:';

	/**
	 * 32-byte key derived from WP salts (changes if salts change; keys then need re-entry).
	 *
	 * @return string Key, or "" when WordPress salts are not available (then nothing is encrypted or decrypted).
	 */
	private static function key() {
		if ( ! function_exists( 'wp_salt' ) ) {
			return '';
		}
		return hash( 'sha256', 'softochain-aib|' . wp_salt( 'auth' ) . wp_salt( 'secure_auth' ), true );
	}

	/**
	 * Encrypt a string.
	 *
	 * @param string $plain Plain text.
	 * @return string Encrypted token ("" for empty input).
	 */
	public static function encrypt( $plain ) {
		$plain = (string) $plain;
		if ( '' === $plain || '' === self::key() ) {
			return '';
		}
		if ( function_exists( 'sodium_crypto_secretbox' ) ) {
			$nonce = random_bytes( SODIUM_CRYPTO_SECRETBOX_NONCEBYTES );
			$box   = sodium_crypto_secretbox( $plain, $nonce, self::key() );
			return self::PREFIX . 's:' . base64_encode( $nonce . $box ); // phpcs:ignore WordPress.PHP.DiscouragedPHPFunctions.obfuscation_base64_encode
		}
		if ( ! function_exists( 'openssl_encrypt' ) ) {
			return '';
		}
		$iv  = random_bytes( 12 );
		$tag = '';
		$ct  = openssl_encrypt( $plain, 'aes-256-gcm', self::key(), OPENSSL_RAW_DATA, $iv, $tag );
		if ( false === $ct || 16 !== strlen( (string) $tag ) ) {
			return ''; // Never store a token that cannot be decrypted again.
		}
		return self::PREFIX . 'o:' . base64_encode( $iv . $tag . $ct ); // phpcs:ignore WordPress.PHP.DiscouragedPHPFunctions.obfuscation_base64_encode
	}

	/**
	 * Decrypt a token produced by encrypt().
	 *
	 * @param string $token Token.
	 * @return string Plain text, or "" when invalid / tampered / salts changed.
	 */
	public static function decrypt( $token ) {
		$token = (string) $token;
		if ( '' === self::key() || 0 !== strpos( $token, self::PREFIX ) ) {
			return '';
		}
		$mode = substr( $token, strlen( self::PREFIX ), 1 );
		$raw  = base64_decode( substr( $token, strlen( self::PREFIX ) + 2 ), true ); // phpcs:ignore WordPress.PHP.DiscouragedPHPFunctions.obfuscation_base64_decode
		if ( false === $raw ) {
			return '';
		}
		if ( 's' === $mode && function_exists( 'sodium_crypto_secretbox_open' ) ) {
			$n = SODIUM_CRYPTO_SECRETBOX_NONCEBYTES;
			if ( strlen( $raw ) <= $n ) {
				return '';
			}
			$plain = sodium_crypto_secretbox_open( substr( $raw, $n ), substr( $raw, 0, $n ), self::key() );
			return false === $plain ? '' : $plain;
		}
		if ( 'o' === $mode ) {
			if ( strlen( $raw ) <= 28 ) {
				return '';
			}
			$plain = openssl_decrypt( substr( $raw, 28 ), 'aes-256-gcm', self::key(), OPENSSL_RAW_DATA, substr( $raw, 0, 12 ), substr( $raw, 12, 16 ) );
			return false === $plain ? '' : $plain;
		}
		return '';
	}

	/**
	 * Mask a secret for display: only the last 4 characters are ever shown.
	 *
	 * @param string $plain Secret.
	 * @return string
	 */
	public static function mask( $plain ) {
		$plain = (string) $plain;
		if ( '' === $plain ) {
			return '';
		}
		return str_repeat( '•', 8 ) . substr( $plain, -4 );
	}
}
