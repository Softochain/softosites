<?php

declare(strict_types=1);

namespace Box\Mod\Sites\Tests;

/**
 * A small in-memory ShopNex used by the tests. It verifies the signature with its own implementation of the contract
 * (not the module's code), rejects stale timestamps and replayed nonces, honours Idempotency-Key and can be switched
 * to fail.
 */
final class ShopnexSim
{
    /**
     * 'up' | 'down' (connection error) | '500' | '422' | 'commit_then_drop' (the write is done and its answer stored,
     * but the caller sees a network error, as when a response is lost on the way back)
     */
    public string $mode = 'up';
    /** Behave like an old server that does not keep idempotent answers */
    public bool $forgetIdempotency = false;
    /** @var (\Closure(): int)|null */
    public ?\Closure $clock = null;

    /** @var array<string, array<string, mixed>> */
    public array $shops = [];

    /** @var list<array{method: string, path: string, body: array<string, mixed>}> */
    public array $calls = [];

    /** @var array<string, bool> */
    private array $nonces = [];

    /** @var array<string, array{status: int, headers: array<string, string>, body: string, error: ?string}> */
    private array $idem = [];

    private int $seq = 0;

    /** Runs before a create is handled, with its project number (lets a test plant a shop ShopNex already has) @var (\Closure(int): void)|null */
    public ?\Closure $beforeCreate = null;

    /** Plants a shop under a project number, as one this side lost track of */
    public function plant(int $projectNo, string $status = 'trial'): string
    {
        $id = 'shp_' . (++$this->seq);
        $this->shops[$id] = [
            'shop_id' => $id, 'slug' => 'p' . $projectNo, 'project_no' => $projectNo, 'kind' => 'store', 'name' => 'Planted', 'status' => $status,
            'plan' => $status === 'active' ? 'store' : 'none', 'preview_url' => null, 'live_url' => null, 'trial_ends_at' => null, 'domains' => [],
            'created_at' => gmdate('Y-m-d\TH:i:s\Z', $this->now()),
        ];

        return $id;
    }

    private function now(): int
    {
        return $this->clock !== null ? ($this->clock)() : time();
    }

    public function __construct(private readonly string $secret)
    {
    }

    /** @return array{status: int, headers: array<string, string>, body: string, error: ?string} */
    public function handle(string $method, string $url, array $headers, string $body): array
    {
        if ($this->mode === 'down') {
            return ['status' => 0, 'headers' => [], 'body' => '', 'error' => 'Connection refused'];
        }
        $h = FakeTransport::headerMap($headers);
        $parts = parse_url($url);
        $path = (string) $parts['path'] . (isset($parts['query']) ? '?' . $parts['query'] : '');
        $cleanPath = (string) $parts['path'];

        $canonical = ($h['x-sc-timestamp'] ?? '') . "\n" . ($h['x-sc-nonce'] ?? '') . "\n" . strtoupper($method) . "\n" . $path . "\n" . hash('sha256', $body);
        // L2: the module signs with the key derived for the API and says so in X-SC-Key-Version
        $expected = hash_hmac('sha256', $canonical, hash_hkdf('sha256', $this->secret, 32, 'softochain/api/v1', 'softochain-key-derivation'));
        if (($h['x-sc-key-version'] ?? '') !== '2' || !hash_equals($expected, $h['x-sc-signature'] ?? '')) {
            return $this->json(401, ['error' => ['code' => 'bad_signature', 'message' => 'bad signature']]);
        }
        if (abs($this->now() - (int) ($h['x-sc-timestamp'] ?? 0)) > 300) {
            return $this->json(401, ['error' => ['code' => 'stale_timestamp', 'message' => 'stale']]);
        }
        $nonce = $h['x-sc-nonce'];
        if (isset($this->nonces[$nonce])) {
            return $this->json(401, ['error' => ['code' => 'replayed_nonce', 'message' => 'replay']]);
        }
        $this->nonces[$nonce] = true;

        $isWrite = in_array($method, ['POST', 'DELETE'], true);
        $key = $h['idempotency-key'] ?? '';
        if ($isWrite && $key === '') {
            return $this->json(400, ['error' => ['code' => 'validation_failed', 'message' => 'Idempotency-Key required']]);
        }
        if ($isWrite && !$this->forgetIdempotency && isset($this->idem[$key])) {
            return $this->idem[$key];
        }

        $decoded = $body !== '' ? (array) json_decode($body, true) : [];
        $this->calls[] = ['method' => $method, 'path' => $cleanPath, 'body' => $decoded];

        if ($this->mode === '500') {
            return $this->json(503, ['error' => ['code' => 'unavailable', 'message' => 'maintenance']]);
        }
        if ($this->mode === '422' && $isWrite) {
            return $this->json(422, ['error' => ['code' => 'limit_reached', 'message' => 'limit']]);
        }

        $res = $this->route($method, $cleanPath, $decoded);
        if ($isWrite && $res['status'] < 500) {
            $this->idem[$key] = $res;
        }
        if ($this->mode === 'commit_then_drop' && $isWrite) {
            return ['status' => 0, 'headers' => [], 'body' => '', 'error' => 'Operation timed out'];
        }

        return $res;
    }

    /** @param array<string, mixed> $b @return array{status: int, headers: array<string, string>, body: string, error: ?string} */
    private function route(string $method, string $path, array $b): array
    {
        $rel = substr($path, strlen('/api/softochain'));
        if ($method === 'GET' && $rel === '/health') {
            return $this->json(200, ['ok' => true, 'version' => 'sim-1']);
        }
        if ($method === 'GET' && preg_match('#^/shops/by-project/(\d+)$#', $rel, $pm) === 1) {
            foreach ($this->shops as $s) {
                if (($s['project_no'] ?? null) === (int) $pm[1]) {
                    return $this->json(200, $s);
                }
            }

            return $this->json(404, ['error' => ['code' => 'not_found', 'message' => 'no shop']]);
        }
        if ($method === 'POST' && $rel === '/shops') {
            $no = (int) $b['project_no'];
            if ($this->beforeCreate !== null) {
                ($this->beforeCreate)($no);
            }
            foreach ($this->shops as $s) {
                if (($s['project_no'] ?? null) === $no || $s['slug'] === 'p' . $no) {
                    return $this->json(409, ['error' => ['code' => 'conflict', 'message' => 'exists']]);
                }
            }
            $id = 'shp_' . (++$this->seq);
            $this->shops[$id] = [
                'shop_id' => $id, 'slug' => 'p' . $no, 'project_no' => $no, 'kind' => $b['kind'], 'category' => $b['category'] ?? 'ecommerce', 'features' => ['ecommerce' => ['enabled' => ($b['category'] ?? 'ecommerce') === 'ecommerce', 'source' => 'category', 'locked' => false]], 'name' => $b['name'], 'status' => 'trial', 'plan' => 'none',
                'preview_url' => 'https://p' . $no . '.sites.test', 'live_url' => null,
                'trial_ends_at' => gmdate('Y-m-d\TH:i:s\Z', $this->now() + ((int) $b['trial_hours']) * 3600),
                'domains' => [], 'build' => ['status' => 'queued', 'updated_at' => gmdate('Y-m-d\TH:i:s\Z', $this->now())],
                'created_at' => gmdate('Y-m-d\TH:i:s\Z', $this->now()), 'owner' => $b['owner'] ?? null,
            ];

            return $this->json(201, $this->shops[$id]);
        }
        if (preg_match('#^/shops/([^/]+)(?:/([a-z-]+))?(?:/([^/]+))?$#', $rel, $m) === 1) {
            $id = rawurldecode($m[1]);
            $action = $m[2] ?? '';
            if (!isset($this->shops[$id])) {
                return $this->json(404, ['error' => ['code' => 'not_found', 'message' => 'no shop']]);
            }
            $shop = &$this->shops[$id];
            if ($method === 'GET' && $action === '') {
                return $this->json(200, $shop);
            }
            if ($method === 'DELETE' && $action === '') {
                if (!in_array($shop['status'], ['trial', 'expired'], true)) {
                    return $this->json(409, ['error' => ['code' => 'conflict', 'message' => 'not a preview']]);
                }
                unset($this->shops[$id]);

                return $this->json(200, ['ok' => true]);
            }
            if ($method === 'POST') {
                switch ($action) {
                    case 'claim':
                        $shop['owner'] = $b['owner'];
                        break;
                    case 'activate':
                        $domain = $b['custom_domain'] ?? null;
                        if (is_string($domain) && $domain !== '') {
                            foreach ($shop['domains'] as $d) {
                                if ($d['domain'] === $domain) {
                                    return $this->json(409, ['error' => ['code' => 'conflict', 'message' => "You've already added this domain"]]);
                                }
                            }
                            $shop['domains'][] = ['domain' => $domain, 'status' => 'pending'];
                        }
                        $shop['status'] = 'active';
                        $shop['plan'] = $b['plan'];
                        $shop['slug'] = $b['slug'] ?? $shop['slug'];
                        $shop['live_url'] = 'https://' . $shop['slug'] . '.sites.test';
                        break;
                    case 'features':
                        $on = $b['enabled'] ?? null;
                        $cat = $shop['category'] === 'ecommerce';
                        $shop['features']['ecommerce'] = $on === null
                            ? ['enabled' => $cat, 'source' => 'category', 'locked' => false]
                            : ['enabled' => (bool) $on, 'source' => 'platform', 'locked' => true];
                        $shop['feature_calls'][] = $b;
                        break;
                    case 'suspend':
                        $shop['status'] = 'suspended';
                        break;
                    case 'unsuspend':
                        $shop['status'] = 'active';
                        break;
                    case 'terminate':
                        $shop['status'] = 'deleted';
                        break;
                    case 'restore':
                        if ($shop['status'] === 'deleted') {
                            $shop['status'] = ($shop['plan'] ?? 'none') !== 'none' ? 'active' : 'trial';
                        }
                        break;
                    case 'plan':
                        $shop['plan'] = $b['plan'];
                        break;
                    case 'build':
                        if (($shop['build']['status'] ?? '') === 'failed') {
                            $shop['build'] = ['status' => 'queued', 'updated_at' => gmdate('Y-m-d\TH:i:s\Z', $this->now())];
                        }
                        break;
                    case 'extend-preview':
                        $shop['trial_ends_at'] = gmdate('Y-m-d\TH:i:s\Z', $this->now() + ((int) $b['hours']) * 3600);
                        break;
                    case 'domains':
                        $shop['domains'][] = ['domain' => $b['domain'], 'status' => 'pending'];

                        return $this->json(200, [
                            'domain' => $b['domain'], 'status' => 'pending',
                            'records' => [['type' => 'A', 'name' => '@', 'value' => '203.0.113.10'], ['type' => 'TXT', 'name' => '_shopnex-challenge', 'value' => 'sc-verify=abc']],
                        ]);
                    default:
                        return $this->json(404, ['error' => ['code' => 'not_found', 'message' => 'no route']]);
                }

                return $this->json(200, $shop);
            }
            if ($method === 'GET' && $action === 'usage') {
                return $this->json(200, ['ai_builds_today' => 2, 'ai_builds_limit' => 5, 'ai_edits_today' => 11, 'ai_edits_limit' => 20, 'visitors_7d' => 140, 'orders_7d' => 3, 'history' => []]);
            }
            if ($method === 'GET' && $action === 'domains') {
                return $this->json(200, ['domain' => rawurldecode($m[3] ?? ''), 'status' => 'verified', 'records' => []]);
            }
            if ($method === 'DELETE' && $action === 'domains') {
                $target = rawurldecode($m[3] ?? '');
                $shop['domains'] = array_values(array_filter(
                    $shop['domains'],
                    static fn (array $d): bool => ($d['domain'] ?? '') !== $target
                ));

                return $this->json(200, ['ok' => true]);
            }
        }

        return $this->json(404, ['error' => ['code' => 'not_found', 'message' => 'no route']]);
    }

    /** @param array<string, mixed> $data @return array{status: int, headers: array<string, string>, body: string, error: ?string} */
    private function json(int $status, array $data): array
    {
        return ['status' => $status, 'headers' => [], 'body' => (string) json_encode($data), 'error' => null];
    }
}
