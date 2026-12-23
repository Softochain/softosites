<?php

declare(strict_types=1);

/**
 * FOSSBilling Sites Module - signed client for the ShopNex provisioning API.
 * Contract: docs/softochain/contracts/provisioning-api.md
 *
 * @copyright SoftoChain (https://softochain.com)
 * @license   Apache-2.0
 */

namespace Box\Mod\Sites\Shopnex;

final class ShopnexClient
{
    public const string API_PREFIX = '/api/softochain';
    public const int TIMEOUT_SECONDS = 15;
    public const int CONNECT_TIMEOUT_SECONDS = 5;
    public const int SSO_TTL_SECONDS = 60;
    /** Sent as X-SC-Key-Version: requests are signed with a key derived for the API, not the raw shared secret (L2) */
    public const string KEY_VERSION = '2';
    public const string PURPOSE_API = 'api';
    public const string PURPOSE_SSO = 'sso';
    private const string KDF_SALT = 'softochain-key-derivation';

    private readonly string $origin;

    /** @var callable(): int */
    private $clock;

    /** @var callable(): string */
    private $nonceGenerator;

    /**
     * @param (callable(): int)|null $clock
     * @param (callable(): string)|null $nonceGenerator
     */
    public function __construct(
        private readonly HttpTransportInterface $transport,
        string $baseUrl,
        #[\SensitiveParameter] private readonly string $secret,
        ?callable $clock = null,
        ?callable $nonceGenerator = null
    ) {
        $parts = parse_url(trim($baseUrl));
        $scheme = is_array($parts) ? strtolower((string) ($parts['scheme'] ?? '')) : '';
        $host = is_array($parts) ? (string) ($parts['host'] ?? '') : '';
        $path = is_array($parts) ? (string) ($parts['path'] ?? '') : '';
        if (!in_array($scheme, ['https', 'http'], true) || $host === '' || ($path !== '' && $path !== '/')
            || isset($parts['query']) || isset($parts['fragment']) || isset($parts['user'])) {
            throw new \InvalidArgumentException('ShopNex URL must be an origin such as https://app.example.com');
        }
        if ($secret === '') {
            throw new \InvalidArgumentException('ShopNex shared secret is not set');
        }
        $this->origin = $scheme . '://' . $host . (isset($parts['port']) ? ':' . $parts['port'] : '');
        $this->clock = $clock ?? static fn (): int => time();
        $this->nonceGenerator = $nonceGenerator ?? static fn (): string => bin2hex(random_bytes(16));
    }

    /** The exact string that is signed. */
    public static function canonical(string $timestamp, string $nonce, string $method, string $path, string $body): string
    {
        return $timestamp . "\n" . $nonce . "\n" . strtoupper($method) . "\n" . $path . "\n" . hash('sha256', $body);
    }

    public static function sign(#[\SensitiveParameter] string $key, string $canonical): string
    {
        return hash_hmac('sha256', $canonical, $key);
    }

    /**
     * The key for one purpose, derived from the shared secret with HKDF-SHA256 (L2). A request signature can never be
     * replayed as an SSO token or the other way round, and ShopNex accepts the same derivation of its current and next
     * secret during a rotation. Must match modules/softochain/src/keys.ts.
     */
    public static function deriveKey(#[\SensitiveParameter] string $secret, string $purpose): string
    {
        return hash_hkdf('sha256', $secret, 32, 'softochain/' . $purpose . '/v1', self::KDF_SALT);
    }

    /**
     * Build the one-time single sign-on token verified by ShopNex at /api/sso/fossbilling.
     *
     * `ref` is the FOSSBilling client reference ("fb_client_17"): ShopNex signs in only the user bound to it (never a user
     * found by email alone).
     *
     * @param array{shop_id: string, ref?: string, email: string, name: string, role: string} $claims
     */
    public function ssoToken(array $claims): string
    {
        $iat = ($this->clock)();
        $payload = self::b64url((string) json_encode(array_filter([
            'shop_id' => $claims['shop_id'],
            'ref' => $claims['ref'] ?? null,
            'email' => $claims['email'],
            'name' => $claims['name'],
            'role' => $claims['role'],
            'iat' => $iat,
            'exp' => $iat + self::SSO_TTL_SECONDS,
            'jti' => bin2hex(random_bytes(16)),
        ], static fn ($v): bool => $v !== null), JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES));

        return $payload . '.' . self::b64url(hash_hmac('sha256', $payload, self::deriveKey($this->secret, self::PURPOSE_SSO), true));
    }

    public function ssoUrl(string $token, string $next): string
    {
        return $this->origin . '/api/sso/fossbilling?token=' . rawurlencode($token) . '&next=' . rawurlencode($next);
    }

    // ------------------------------------------------------------------ endpoints

    /** @return array<string, mixed> */
    public function health(): array
    {
        return $this->call('GET', '/health');
    }

    /**
     * @param array<string, mixed> $payload
     * @return array<string, mixed>
     */
    public function createShop(array $payload, string $idempotencyKey): array
    {
        return $this->call('POST', '/shops', $payload, $idempotencyKey);
    }

    /** @return array<string, mixed> */
    public function getShop(string $shopId): array
    {
        return $this->call('GET', '/shops/' . rawurlencode($shopId));
    }

    /**
     * A4: runs the shop's AI site build again when it failed (anything else is left alone). Answers with the shop view;
     * its `build` holds the job status (queued, running, succeeded, fallback, failed).
     *
     * @return array<string, mixed>
     */
    public function retryBuild(string $shopId, string $idempotencyKey): array
    {
        return $this->call('POST', '/shops/' . rawurlencode($shopId) . '/build', [], $idempotencyKey);
    }

    /**
     * Platform override of one feature. `null` clears it so the owner decides again.
     *
     * @return array<string, mixed>
     */
    public function setFeature(string $shopId, string $feature, ?bool $enabled, string $idempotencyKey): array
    {
        return $this->call('POST', '/shops/' . rawurlencode($shopId) . '/features', ['feature' => $feature, 'enabled' => $enabled], $idempotencyKey);
    }

    /**
     * @param array{ref: string, email: string, name: string} $owner
     * @return array<string, mixed>
     */
    public function claim(string $shopId, array $owner, string $idempotencyKey): array
    {
        return $this->call('POST', '/shops/' . rawurlencode($shopId) . '/claim', ['owner' => $owner], $idempotencyKey);
    }

    /** @return array<string, mixed> */
    public function activate(string $shopId, string $plan, int $orderId, ?string $slug, ?string $customDomain, string $idempotencyKey): array
    {
        return $this->call('POST', '/shops/' . rawurlencode($shopId) . '/activate', [
            'plan' => $plan,
            'order_id' => $orderId,
            'slug' => $slug,
            'custom_domain' => $customDomain,
        ], $idempotencyKey);
    }

    /** @return array<string, mixed> */
    public function suspend(string $shopId, string $idempotencyKey): array
    {
        return $this->call('POST', '/shops/' . rawurlencode($shopId) . '/suspend', [], $idempotencyKey);
    }

    /** @return array<string, mixed> */
    public function unsuspend(string $shopId, string $idempotencyKey): array
    {
        return $this->call('POST', '/shops/' . rawurlencode($shopId) . '/unsuspend', [], $idempotencyKey);
    }

    /** @return array<string, mixed> */
    public function terminate(string $shopId, string $idempotencyKey): array
    {
        return $this->call('POST', '/shops/' . rawurlencode($shopId) . '/terminate', [], $idempotencyKey);
    }

    /**
     * Undo a termination while ShopNex still has the data (M4: an uncancelled order). 404 once it has been purged.
     *
     * @return array<string, mixed>
     */
    public function restore(string $shopId, string $idempotencyKey): array
    {
        return $this->call('POST', '/shops/' . rawurlencode($shopId) . '/restore', [], $idempotencyKey);
    }

    /**
     * The shop made for a project number, to reconcile a create whose answer was lost (M3). 404 (not_found) when none.
     *
     * @return array<string, mixed>
     */
    public function findByProjectNo(int $projectNo): array
    {
        return $this->call('GET', '/shops/by-project/' . $projectNo);
    }

    /** @return array<string, mixed> */
    public function changePlan(string $shopId, string $plan, string $idempotencyKey): array
    {
        return $this->call('POST', '/shops/' . rawurlencode($shopId) . '/plan', ['plan' => $plan], $idempotencyKey);
    }

    /** @return array<string, mixed> */
    public function extendPreview(string $shopId, int $hours, string $idempotencyKey): array
    {
        return $this->call('POST', '/shops/' . rawurlencode($shopId) . '/extend-preview', ['hours' => $hours], $idempotencyKey);
    }

    /** @return array<string, mixed> */
    public function addDomain(string $shopId, string $domain, string $idempotencyKey): array
    {
        return $this->call('POST', '/shops/' . rawurlencode($shopId) . '/domains', ['domain' => $domain], $idempotencyKey);
    }

    /** @return array<string, mixed> */
    public function getDomain(string $shopId, string $domain): array
    {
        return $this->call('GET', '/shops/' . rawurlencode($shopId) . '/domains/' . rawurlencode($domain));
    }

    /** @return array<string, mixed> */
    public function removeDomain(string $shopId, string $domain, string $idempotencyKey): array
    {
        return $this->call('DELETE', '/shops/' . rawurlencode($shopId) . '/domains/' . rawurlencode($domain), [], $idempotencyKey);
    }

    /** @return array<string, mixed> */
    public function usage(string $shopId, int $days = 7): array
    {
        return $this->call('GET', '/shops/' . rawurlencode($shopId) . '/usage?days=' . $days);
    }

    /** @return array<string, mixed> */
    public function deleteShop(string $shopId, string $idempotencyKey): array
    {
        return $this->call('DELETE', '/shops/' . rawurlencode($shopId), [], $idempotencyKey);
    }

    // ------------------------------------------------------------------ transport

    /**
     * @param array<string, mixed> $payload
     * @return array<string, mixed>
     */
    private function call(string $method, string $path, array $payload = [], ?string $idempotencyKey = null): array
    {
        $fullPath = self::API_PREFIX . $path;
        $body = '';
        if ($method === 'POST' || ($payload !== [] && $method !== 'GET')) {
            $body = (string) json_encode($payload === [] ? new \stdClass() : $payload, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
        }

        $timestamp = (string) ($this->clock)();
        $nonce = ($this->nonceGenerator)();
        $signature = self::sign(self::deriveKey($this->secret, self::PURPOSE_API), self::canonical($timestamp, $nonce, $method, $fullPath, $body));

        $headers = [
            'Accept: application/json',
            'X-SC-Timestamp: ' . $timestamp,
            'X-SC-Nonce: ' . $nonce,
            'X-SC-Signature: ' . $signature,
            'X-SC-Key-Version: ' . self::KEY_VERSION,
        ];
        if ($body !== '') {
            $headers[] = 'Content-Type: application/json';
        }
        if ($idempotencyKey !== null && ($method === 'POST' || $method === 'DELETE')) {
            $headers[] = 'Idempotency-Key: ' . $idempotencyKey;
        }

        $response = $this->transport->request(
            $method,
            $this->origin . $fullPath,
            $headers,
            $body,
            self::TIMEOUT_SECONDS,
            self::CONNECT_TIMEOUT_SECONDS
        );

        if ($response['error'] !== null) {
            throw new ShopnexException('ShopNex is unreachable', 'unavailable', 0, true);
        }

        $decoded = json_decode($response['body'], true);
        $status = $response['status'];

        if ($status >= 200 && $status < 300) {
            if (!is_array($decoded)) {
                throw new ShopnexException('ShopNex returned an unreadable response', 'unavailable', $status, true);
            }

            return $decoded;
        }

        $code = is_array($decoded) && is_array($decoded['error'] ?? null) ? (string) ($decoded['error']['code'] ?? '') : '';
        $message = is_array($decoded) && is_array($decoded['error'] ?? null) ? (string) ($decoded['error']['message'] ?? '') : '';
        $retryable = $status === 429 || $status >= 500 || $status === 0;
        if ($code === '') {
            $code = $retryable ? 'unavailable' : 'error_' . $status;
        }

        throw new ShopnexException($message !== '' ? $message : 'ShopNex request failed with HTTP ' . $status, $code, $status, $retryable);
    }

    private static function b64url(string $raw): string
    {
        return rtrim(strtr(base64_encode($raw), '+/', '-_'), '=');
    }
}
