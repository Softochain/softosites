<?php

declare(strict_types=1);

namespace Box\Mod\Sites\Tests;

use FOSSBilling\InformationException;

final class ServiceGuestTest extends SitesTestCase
{
    /** @var list<string> */
    private array $turnstileBodies = [];

    protected function setUp(): void
    {
        parent::setUp();
        $this->configure(['public_build' => true]);
        $this->routes['https://challenges.cloudflare.com'] = function (string $method, string $url, array $headers, string $body): array {
            $this->turnstileBodies[] = $body;
            parse_str($body, $f);

            return ['status' => 200, 'headers' => [], 'body' => json_encode(['success' => ($f['response'] ?? '') === 'good-token']), 'error' => null];
        };
    }

    /** @return array<string, mixed> */
    private function data(string $token = 'good-token'): array
    {
        return ['kind' => 'store', 'prompt' => 'Online saree shop', 'turnstile_token' => $token];
    }

    private function expectCode(int $code, callable $fn): void
    {
        try {
            $fn();
            self::fail('expected InformationException ' . $code);
        } catch (InformationException $e) {
            self::assertSame($code, $e->getCode(), $e->getMessage());
        }
    }

    public function testGuestPreviewWithValidTurnstile(): void
    {
        $r = $this->service->createGuestPreview('203.0.113.9', $this->data());

        self::assertGreaterThan(10000, $r['project_no']);
        self::assertSame(24, $r['hours_left']);
        self::assertNull($this->shopnex->calls[0]['body']['owner']);
        parse_str($this->turnstileBodies[0], $f);
        self::assertSame('ts-secret', $f['secret']);
        self::assertSame('203.0.113.9', $f['remoteip']);
    }

    public function testBadOrMissingTurnstileTokenBlocksBeforeAnyShopNexCall(): void
    {
        $this->expectCode(7107, fn () => $this->service->createGuestPreview('203.0.113.9', $this->data('bad')));
        $this->expectCode(7107, fn () => $this->service->createGuestPreview('203.0.113.9', $this->data('')));
        self::assertSame([], $this->shopnex->calls);
        self::assertSame(0, (int) $this->db->fetchOne('SELECT COUNT(*) FROM sites_project'));
        self::assertSame(0, (int) $this->db->fetchOne('SELECT COUNT(*) FROM sites_job'));
    }

    public function testTurnstileOutageFailsClosed(): void
    {
        $this->routes['https://challenges.cloudflare.com'] = fn (): array => ['status' => 0, 'headers' => [], 'body' => '', 'error' => 'timeout'];
        $this->expectCode(7107, fn () => $this->service->createGuestPreview('203.0.113.9', $this->data()));
    }

    public function testMissingTurnstileSecretFailsClosed(): void
    {
        $this->configure(['public_build' => true, 'turnstile_secret' => '']);
        $this->expectCode(7107, fn () => $this->service->createGuestPreview('203.0.113.9', $this->data()));
    }

    public function testRateLimitIsThreePerIpPerDay(): void
    {
        for ($i = 0; $i < 3; ++$i) {
            $this->service->createGuestPreview('203.0.113.9', $this->data());
        }
        $this->expectCode(7104, fn () => $this->service->createGuestPreview('203.0.113.9', $this->data()));
        $this->service->createGuestPreview('203.0.113.10', $this->data());

        $this->now += 24 * 3600 + 5;
        $again = $this->service->createGuestPreview('203.0.113.9', $this->data());
        self::assertArrayHasKey('claim_token', $again);
    }

    public function testIpIsStoredOnlyAsAHash(): void
    {
        $this->service->createGuestPreview('203.0.113.9', $this->data());
        $stored = (string) $this->db->fetchOne('SELECT created_ip_hash FROM sites_project');
        self::assertSame(64, strlen($stored));
        self::assertStringNotContainsString('203.0.113.9', $stored);
    }

    public function testPublicBuildOffBlocksGuests(): void
    {
        $this->configure(['public_build' => false]);
        self::assertFalse($this->service->isPublicBuildEnabled());
        $this->expectCode(7101, fn () => $this->service->createGuestPreview('203.0.113.9', $this->data()));
        $this->expectCode(7101, fn () => $this->service->requirePublicBuild());
    }

    public function testGuestShopNexDownIsFriendlyAndLeavesNothing(): void
    {
        $this->shopnex->mode = 'down';
        $this->expectCode(7103, fn () => $this->service->createGuestPreview('203.0.113.9', $this->data()));
        // Nothing the customer can see; the row stays as a deleted marker for the reconcile job (M3)
        self::assertSame(0, (int) $this->db->fetchOne("SELECT COUNT(*) FROM sites_project WHERE status <> 'deleted'"));
        self::assertSame(1, (int) $this->db->fetchOne("SELECT COUNT(*) FROM sites_job WHERE action = 'reconcile_create' AND status = 'pending'"));
    }

    public function testM2FailedAttemptsCountTowardTheGuestLimit(): void
    {
        $this->shopnex->mode = 'down';
        for ($i = 0; $i < 3; ++$i) {
            $this->expectCode(7103, fn () => $this->service->createGuestPreview('203.0.113.9', $this->data()));
        }
        $this->shopnex->mode = 'up';
        $this->expectCode(7104, fn () => $this->service->createGuestPreview('203.0.113.9', $this->data()));
    }

    public function testM2Ipv6IsLimitedPerSlash64(): void
    {
        $this->service->createGuestPreview('2001:db8:1:2::1', $this->data());
        $this->service->createGuestPreview('2001:db8:1:2:aaaa::9', $this->data());
        $this->service->createGuestPreview('2001:0db8:0001:0002:ffff:ffff:ffff:ffff', $this->data());
        $this->expectCode(7104, fn () => $this->service->createGuestPreview('2001:db8:1:2:1234:5678:9abc:def0', $this->data()));
        // Another /64 is another customer
        $this->service->createGuestPreview('2001:db8:1:3::1', $this->data());
    }

    public function testM2Ipv4MappedAddressCountsAsTheIpv4Address(): void
    {
        self::assertSame(\Box\Mod\Sites\Service::guestIpHash('203.0.113.9'), \Box\Mod\Sites\Service::guestIpHash('::ffff:203.0.113.9'));
        self::assertSame(hash('sha256', 'sites-ip|203.0.113.9'), \Box\Mod\Sites\Service::guestIpHash('203.0.113.9'));
        self::assertNotSame(\Box\Mod\Sites\Service::guestIpHash('2001:db8:1:2::1'), \Box\Mod\Sites\Service::guestIpHash('2001:db8:1:3::1'));
        for ($i = 0; $i < 3; ++$i) {
            $this->service->createGuestPreview('203.0.113.9', $this->data());
        }
        $this->expectCode(7104, fn () => $this->service->createGuestPreview('::ffff:203.0.113.9', $this->data()));
    }

    public function testM2StoredIpHashUsesTheSameNetworkKey(): void
    {
        $this->service->createGuestPreview('2001:db8:1:2::1', $this->data());
        self::assertSame(\Box\Mod\Sites\Service::guestIpHash('2001:db8:1:2::ffff'), (string) $this->db->fetchOne('SELECT created_ip_hash FROM sites_project'));
    }
}
