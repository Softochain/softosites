<?php

declare(strict_types=1);

/**
 * Mock ShopNex for the container run (php -S 0.0.0.0:9099 mock-shopnex.php).
 * Verifies the HMAC contract independently of the module, keeps state in a JSON file and logs each request.
 * Env: MOCK_SECRET (shared secret), MOCK_STATE (state file, default /tmp/shopnex-state.json).
 * Failure switch: write "500" into /tmp/shopnex-mode to make every call answer 503 (stop the container for "down").
 */

$secret = (string) getenv('MOCK_SECRET');
$stateFile = getenv('MOCK_STATE') ?: '/tmp/shopnex-state.json';
$state = is_file($stateFile) ? (json_decode((string) file_get_contents($stateFile), true) ?: []) : [];
$state += ['shops' => [], 'nonces' => [], 'idem' => [], 'seq' => 0, 'log' => []];

$reply = static function (int $status, array $data) use (&$state, $stateFile): void {
    file_put_contents($stateFile, json_encode($state));
    http_response_code($status);
    header('Content-Type: application/json');
    echo json_encode($data);
    exit;
};

$method = $_SERVER['REQUEST_METHOD'];
$uri = $_SERVER['REQUEST_URI'];
$path = parse_url($uri, PHP_URL_PATH);
$body = (string) file_get_contents('php://input');
$h = array_change_key_case(getallheaders(), CASE_LOWER);

if ($path === '/state') {
    $reply(200, $state);
}

$expected = hash_hmac('sha256', ($h['x-sc-timestamp'] ?? '') . "\n" . ($h['x-sc-nonce'] ?? '') . "\n" . $method . "\n" . $uri . "\n" . hash('sha256', $body), hash_hkdf('sha256', $secret, 32, 'softochain/api/v1', 'softochain-key-derivation'));
if (!hash_equals($expected, (string) ($h['x-sc-signature'] ?? ''))) {
    $state['log'][] = "$method $uri => 401 bad_signature";
    $reply(401, ['error' => ['code' => 'bad_signature', 'message' => 'bad signature']]);
}
if (abs(time() - (int) ($h['x-sc-timestamp'] ?? 0)) > 300) {
    $reply(401, ['error' => ['code' => 'stale_timestamp', 'message' => 'stale']]);
}
$nonce = (string) $h['x-sc-nonce'];
if (isset($state['nonces'][$nonce])) {
    $reply(401, ['error' => ['code' => 'replayed_nonce', 'message' => 'replay']]);
}
$state['nonces'][$nonce] = time();

if (is_file('/tmp/shopnex-mode') && trim((string) file_get_contents('/tmp/shopnex-mode')) === '500') {
    $state['log'][] = "$method $uri => 503 (mode)";
    $reply(503, ['error' => ['code' => 'unavailable', 'message' => 'maintenance']]);
}

$isWrite = in_array($method, ['POST', 'DELETE'], true);
$key = (string) ($h['idempotency-key'] ?? '');
if ($isWrite && $key === '') {
    $reply(400, ['error' => ['code' => 'validation_failed', 'message' => 'Idempotency-Key required']]);
}
if ($isWrite && isset($state['idem'][$key])) {
    $state['log'][] = "$method $uri => replay of $key";
    $reply($state['idem'][$key]['s'], $state['idem'][$key]['d']);
}

$b = $body !== '' ? (array) json_decode($body, true) : [];
$rel = substr($path, strlen('/api/softochain'));
$status = 404;
$data = ['error' => ['code' => 'not_found', 'message' => 'no route']];

if ($method === 'GET' && $rel === '/health') {
    [$status, $data] = [200, ['ok' => true, 'version' => 'mock-1']];
} elseif ($method === 'POST' && $rel === '/shops') {
    $no = (int) $b['project_no'];
    $id = 'shp_' . (++$state['seq']);
    $state['shops'][$id] = [
        'shop_id' => $id, 'slug' => 'p' . $no, 'kind' => $b['kind'], 'name' => $b['name'], 'status' => 'trial', 'plan' => 'none',
        'preview_url' => 'https://p' . $no . '.sites.test', 'live_url' => null,
        'trial_ends_at' => gmdate('Y-m-d\TH:i:s\Z', time() + ((int) $b['trial_hours']) * 3600),
        'domains' => [], 'owner' => $b['owner'] ?? null,
    ];
    [$status, $data] = [201, $state['shops'][$id]];
} elseif (preg_match('#^/shops/([^/]+)(?:/([a-z-]+))?(?:/([^/]+))?$#', $rel, $m) === 1) {
    $id = rawurldecode($m[1]);
    $action = $m[2] ?? '';
    if (!isset($state['shops'][$id])) {
        [$status, $data] = [404, ['error' => ['code' => 'not_found', 'message' => 'no shop']]];
    } elseif ($method === 'GET' && $action === '') {
        [$status, $data] = [200, $state['shops'][$id]];
    } elseif ($method === 'GET' && $action === 'usage') {
        [$status, $data] = [200, ['ai_builds_today' => 1, 'ai_builds_limit' => 5, 'ai_edits_today' => 3, 'ai_edits_limit' => 20, 'visitors_7d' => 12, 'orders_7d' => 0, 'history' => []]];
    } elseif ($method === 'DELETE' && $action === '') {
        unset($state['shops'][$id]);
        [$status, $data] = [200, ['ok' => true]];
    } elseif ($method === 'POST') {
        $shop = &$state['shops'][$id];
        $status = 200;
        $data = null;
        switch ($action) {
            case 'claim':
                $shop['owner'] = $b['owner'];
                break;
            case 'activate':
                $shop['status'] = 'active';
                $shop['plan'] = $b['plan'];
                $shop['slug'] = $b['slug'] ?? $shop['slug'];
                $shop['live_url'] = 'https://' . $shop['slug'] . '.sites.test';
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
            case 'domains':
                $shop['domains'][] = ['domain' => $b['domain'], 'status' => 'pending'];
                $status = 200;
                $data = ['domain' => $b['domain'], 'status' => 'pending', 'records' => [['type' => 'A', 'name' => '@', 'value' => '203.0.113.10'], ['type' => 'TXT', 'name' => '_shopnex-challenge', 'value' => 'sc-verify=abc']]];
                break;
            case 'extend-preview':
                $shop['trial_ends_at'] = gmdate('Y-m-d\TH:i:s\Z', time() + ((int) $b['hours']) * 3600);
                break;
            default:
                $status = 404;
        }
        $data = $status === 200 ? ($data ?? $shop) : ['error' => ['code' => 'not_found', 'message' => 'no route']];
    }
}

$state['log'][] = "$method $uri => $status";
if ($isWrite && $status < 500) {
    $state['idem'][$key] = ['s' => $status, 'd' => $data];
}
$reply($status, $data);
