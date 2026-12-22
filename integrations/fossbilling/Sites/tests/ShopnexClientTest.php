<?php

declare(strict_types=1);

namespace Box\Mod\Sites\Tests;

use Box\Mod\Sites\Shopnex\ShopnexClient;
use Box\Mod\Sites\Shopnex\ShopnexException;
use PHPUnit\Framework\TestCase;

final class ShopnexClientTest extends TestCase
{
    private const string SECRET = 'test-secret';

    /** The fixed vector documented in docs/softochain/contracts/provisioning-api.md. */
    public function testCanonicalStringAndSignatureMatchTheDocumentedVector(): void
    {
        $canonical = ShopnexClient::canonical('1760000000', '00112233445566778899aabbccddeeff', 'POST', '/api/softochain/shops', '{"a":1}');
        self::assertSame(
            "1760000000\n00112233445566778899aabbccddeeff\nPOST\n/api/softochain/shops\n015abd7f5cc57a2dd94b7590f04ad8084273905ee33ec5cebeae62276a97f862",
            $canonical
        );
        self::assertSame(
            '014c74e9620b3a3f182da8bf99deca9f7310b0ba8d267a47cc462ecf30b43406',
            ShopnexClient::sign(self::SECRET, $canonical),
            'signature vector'
        );
    }

    /**
     * L2: the per-purpose keys are HKDF-SHA256(secret, salt "softochain-key-derivation", info "softochain/<purpose>/v1").
     * The same vector is checked in modules/softochain/tests/keys.test.ts, so both sides derive the same keys.
     */
    public function testDerivedKeysMatchTheSharedVectorAndDifferPerPurpose(): void
    {
        $secret = 'test-shared-secret-0123456789abcdef';
        self::assertSame('b883fc0afcb5f2cdfad6583d5ffc49999af16c9c771fa9cb356117f00180e2f8', bin2hex(ShopnexClient::deriveKey($secret, 'api')));
        self::assertSame('d86b1250c408c8817fb7c5ae3d0c4dc2ddeb03cc8dc3966baeafb2cf4f24c369', bin2hex(ShopnexClient::deriveKey($secret, 'sso')));
        self::assertNotSame(ShopnexClient::deriveKey($secret, 'api'), ShopnexClient::deriveKey($secret, 'sso'));
    }

    public function testSecretIsHiddenFromStackTraces(): void
    {
        $param = (new \ReflectionMethod(ShopnexClient::class, '__construct'))->getParameters()[2];
        self::assertSame('secret', $param->getName());
        self::assertNotEmpty($param->getAttributes(\SensitiveParameter::class));
    }

    public function testEmptyBodyHashIsTheKnownSha256OfEmptyString(): void
    {
        $canonical = ShopnexClient::canonical('1', 'n', 'get', '/api/softochain/health', '');
        self::assertStringEndsWith('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855', $canonical);
        self::assertStringContainsString("\nGET\n", $canonical);
    }

    public function testRequestCarriesSignedHeadersTimeoutsAndIdempotencyKey(): void
    {
        $transport = new FakeTransport(fn (): array => ['status' => 200, 'headers' => [], 'body' => '{"ok":true}', 'error' => null]);
        $client = new ShopnexClient($transport, 'https://app.shopnex.test/', self::SECRET, fn (): int => 1760000000, fn (): string => '00112233445566778899aabbccddeeff');

        $client->suspend('shp_1', 'idem-1');

        $req = $transport->last();
        self::assertSame('POST', $req['method']);
        self::assertSame('https://app.shopnex.test/api/softochain/shops/shp_1/suspend', $req['url']);
        self::assertSame('{}', $req['body']);
        self::assertSame(15, $req['timeout']);
        self::assertSame(5, $req['connect']);
        $h = FakeTransport::headerMap($req['headers']);
        self::assertSame('1760000000', $h['x-sc-timestamp']);
        self::assertSame('00112233445566778899aabbccddeeff', $h['x-sc-nonce']);
        self::assertSame('idem-1', $h['idempotency-key']);
        $expected = hash_hmac('sha256', ShopnexClient::canonical('1760000000', '00112233445566778899aabbccddeeff', 'POST', '/api/softochain/shops/shp_1/suspend', '{}'), ShopnexClient::deriveKey(self::SECRET, 'api'));
        self::assertSame($expected, $h['x-sc-signature']);
        self::assertSame('2', $h['x-sc-key-version'], 'signed with the derived API key (L2)');
        self::assertNotSame(hash_hmac('sha256', ShopnexClient::canonical('1760000000', '00112233445566778899aabbccddeeff', 'POST', '/api/softochain/shops/shp_1/suspend', '{}'), self::SECRET), $h['x-sc-signature'], 'never the raw secret');
    }

    public function testGetSignsTheQueryStringAndSendsNoBodyOrIdempotencyKey(): void
    {
        $transport = new FakeTransport(fn (): array => ['status' => 200, 'headers' => [], 'body' => '{"ai_builds_today":1}', 'error' => null]);
        $client = new ShopnexClient($transport, 'https://app.shopnex.test', self::SECRET, fn (): int => 5, fn (): string => 'ab');

        $client->usage('shp_1', 7);

        $req = $transport->last();
        self::assertSame('https://app.shopnex.test/api/softochain/shops/shp_1/usage?days=7', $req['url']);
        self::assertSame('', $req['body']);
        $h = FakeTransport::headerMap($req['headers']);
        self::assertArrayNotHasKey('idempotency-key', $h);
        self::assertArrayNotHasKey('content-type', $h);
        self::assertSame(
            hash_hmac('sha256', ShopnexClient::canonical('5', 'ab', 'GET', '/api/softochain/shops/shp_1/usage?days=7', ''), ShopnexClient::deriveKey(self::SECRET, 'api')),
            $h['x-sc-signature']
        );
    }

    public function testShopIdIsUrlEncodedSoItCannotEscapeThePath(): void
    {
        $transport = new FakeTransport(fn (): array => ['status' => 200, 'headers' => [], 'body' => '{}', 'error' => null]);
        $client = new ShopnexClient($transport, 'https://app.shopnex.test', self::SECRET);

        $client->getShop('../admin?x=1');

        self::assertStringEndsWith('/api/softochain/shops/..%2Fadmin%3Fx%3D1', $transport->last()['url']);
    }

    /** @return iterable<string, array{0: array<string, mixed>, 1: string, 2: bool}> */
    public static function failureProvider(): iterable
    {
        yield 'connection error' => [['status' => 0, 'headers' => [], 'body' => '', 'error' => 'refused'], 'unavailable', true];
        yield 'maintenance 503' => [['status' => 503, 'headers' => [], 'body' => '<html>down</html>', 'error' => null], 'unavailable', true];
        yield 'rate limited' => [['status' => 429, 'headers' => [], 'body' => '{"error":{"code":"rate_limited","message":"slow"}}', 'error' => null], 'rate_limited', true];
        yield 'limit reached' => [['status' => 422, 'headers' => [], 'body' => '{"error":{"code":"limit_reached","message":"max"}}', 'error' => null], 'limit_reached', false];
        yield 'bad signature' => [['status' => 401, 'headers' => [], 'body' => '{"error":{"code":"bad_signature","message":"x"}}', 'error' => null], 'bad_signature', false];
        yield 'plain 404' => [['status' => 404, 'headers' => [], 'body' => 'nope', 'error' => null], 'error_404', false];
    }

    /**
     * @param array{status: int, headers: array<string, string>, body: string, error: ?string} $response
     */
    #[\PHPUnit\Framework\Attributes\DataProvider('failureProvider')]
    public function testFailuresMapToRetryableOrFinalErrors(array $response, string $code, bool $retryable): void
    {
        $client = new ShopnexClient(new FakeTransport(fn (): array => $response), 'https://app.shopnex.test', self::SECRET);

        try {
            $client->getShop('shp_1');
            self::fail('expected ShopnexException');
        } catch (ShopnexException $e) {
            self::assertSame($code, $e->getErrorCode());
            self::assertSame($retryable, $e->isRetryable());
        }
    }

    public function testUnreadableSuccessBodyIsTreatedAsUnavailable(): void
    {
        $client = new ShopnexClient(new FakeTransport(fn (): array => ['status' => 200, 'headers' => [], 'body' => 'not json', 'error' => null]), 'https://app.shopnex.test', self::SECRET);

        $this->expectException(ShopnexException::class);
        $client->health();
    }

    public function testSsoTokenFormatSignatureExpiryAndUniqueness(): void
    {
        $client = new ShopnexClient(new FakeTransport(fn (): array => []), 'https://app.shopnex.test', self::SECRET, fn (): int => 1760000000);
        $claims = ['shop_id' => 'shp_1', 'email' => 'a@b.test', 'name' => 'Rahim', 'role' => 'owner'];

        $token = $client->ssoToken($claims);
        [$payloadB64, $sigB64] = explode('.', $token);

        self::assertMatchesRegularExpression('/^[A-Za-z0-9_-]+$/', $payloadB64);
        self::assertMatchesRegularExpression('/^[A-Za-z0-9_-]+$/', $sigB64);
        $expectedSig = rtrim(strtr(base64_encode(hash_hmac('sha256', $payloadB64, ShopnexClient::deriveKey(self::SECRET, 'sso'), true)), '+/', '-_'), '=');
        self::assertSame($expectedSig, $sigB64);

        $payload = json_decode(base64_decode(strtr($payloadB64, '-_', '+/')), true);
        self::assertSame('shp_1', $payload['shop_id']);
        self::assertSame('owner', $payload['role']);
        self::assertSame(1760000000, $payload['iat']);
        self::assertSame(60, $payload['exp'] - $payload['iat']);
        self::assertMatchesRegularExpression('/^[a-f0-9]{32}$/', $payload['jti']);
        self::assertNotSame($payload['jti'], json_decode(base64_decode(strtr(explode('.', $client->ssoToken($claims))[0], '-_', '+/')), true)['jti']);
        self::assertArrayNotHasKey('ref', $payload);

        $withRef = json_decode(base64_decode(strtr(explode('.', $client->ssoToken($claims + ['ref' => 'fb_client_9']))[0], '-_', '+/')), true);
        self::assertSame('fb_client_9', $withRef['ref']);
    }

    public function testSsoUrlEncodesTokenAndNext(): void
    {
        $client = new ShopnexClient(new FakeTransport(fn (): array => []), 'https://app.shopnex.test', self::SECRET);

        self::assertSame(
            'https://app.shopnex.test/api/sso/fossbilling?token=a.b&next=%2Fbuilder%2Fp10234',
            $client->ssoUrl('a.b', '/builder/p10234')
        );
    }

    /** @return iterable<string, array{0: string}> */
    public static function badUrls(): iterable
    {
        yield 'no scheme' => ['app.shopnex.test'];
        yield 'ftp' => ['ftp://app.shopnex.test'];
        yield 'path' => ['https://app.shopnex.test/api'];
        yield 'credentials' => ['https://user:pw@app.shopnex.test'];
        yield 'query' => ['https://app.shopnex.test?x=1'];
        yield 'empty' => [''];
    }

    #[\PHPUnit\Framework\Attributes\DataProvider('badUrls')]
    public function testRejectsUrlsThatAreNotAnOrigin(string $url): void
    {
        $this->expectException(\InvalidArgumentException::class);
        new ShopnexClient(new FakeTransport(fn (): array => []), $url, self::SECRET);
    }

    public function testRejectsEmptySecret(): void
    {
        $this->expectException(\InvalidArgumentException::class);
        new ShopnexClient(new FakeTransport(fn (): array => []), 'https://app.shopnex.test', '');
    }
}
