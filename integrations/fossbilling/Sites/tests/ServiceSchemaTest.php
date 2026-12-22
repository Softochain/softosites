<?php

declare(strict_types=1);

namespace Box\Mod\Sites\Tests;

use Box\Mod\Sites\Service;
use FOSSBilling\InformationException;

/** L5: rules the code relied on are now enforced by the database, and the module schema is versioned. */
final class ServiceSchemaTest extends SitesTestCase
{
    protected function setUp(): void
    {
        parent::setUp();
        $this->configure(['allowlist' => [7, 8]]);
    }

    private function goLive(int $id, int $orderId): void
    {
        $this->db->execute("UPDATE sites_project SET status = 'live', order_id = :o WHERE id = :id", ['o' => $orderId, 'id' => $id]);
    }

    private function assertRejected(string $sql, array $params = []): void
    {
        try {
            $this->db->execute($sql, $params);
            self::fail('expected a unique constraint error for: ' . $sql);
        } catch (\PDOException $e) {
            self::assertStringContainsStringIgnoringCase('unique', $e->getMessage());
        }
    }

    public function testFreshInstallIsAtTheCurrentSchemaVersion(): void
    {
        self::assertSame(Service::SCHEMA_VERSION, $this->service->schemaVersion());
        self::assertTrue($this->service->update());
        self::assertSame(Service::SCHEMA_VERSION, $this->service->schemaVersion());
    }

    public function testOneShopNexShopAndOneOrderPerProject(): void
    {
        $a = $this->create(7);
        $b = $this->create(8);
        $this->goLive($a['id'], 501);

        $shop = $this->project($a['id'])['shopnex_shop_id'];
        $this->assertRejected('UPDATE sites_project SET shopnex_shop_id = :s WHERE id = :id', ['s' => $shop, 'id' => $b['id']]);
        $this->assertRejected('UPDATE sites_project SET order_id = 501 WHERE id = :id', ['id' => $b['id']]);
    }

    public function testALiveDomainIsUniqueButADeletedProjectFreesIt(): void
    {
        $a = $this->create(7);
        $b = $this->create(8);
        $this->goLive($a['id'], 601);
        $this->goLive($b['id'], 602);
        $this->db->execute("UPDATE sites_project SET domain = 'shop.example.com' WHERE id = :id", ['id' => $a['id']]);

        $this->assertRejected("UPDATE sites_project SET domain = 'shop.example.com' WHERE id = :id", ['id' => $b['id']]);

        $this->db->execute("UPDATE sites_project SET status = 'deleted' WHERE id = :id", ['id' => $a['id']]);
        $res = $this->service->domainAttach(8, $b['id'], 'shop.example.com');
        self::assertSame('shop.example.com', $res['domain']);
        self::assertSame('shop.example.com', $this->project($b['id'])['domain']);
    }

    public function testDomainRaceGivesAFriendlyErrorAndUndoesTheShopNexDomain(): void
    {
        $a = $this->create(7);
        $b = $this->create(8);
        $this->goLive($a['id'], 701);
        $this->goLive($b['id'], 702);
        // The other site takes the domain while ShopNex is adding it for this one
        $this->routes['https://app.shopnex.test/'] = function (string $method, string $url, array $headers, string $body) use ($a): array {
            if ($method === 'POST' && str_ends_with(parse_url($url, PHP_URL_PATH) ?: '', '/domains')) {
                $this->db->execute("UPDATE sites_project SET domain = 'race.example.com' WHERE id = :id", ['id' => $a['id']]);
            }

            return $this->shopnex->handle($method, $url, $headers, $body);
        };

        try {
            $this->service->domainAttach(8, $b['id'], 'race.example.com');
            self::fail('expected InformationException');
        } catch (InformationException $e) {
            self::assertSame(Service::ERR_STATE, $e->getCode());
            self::assertStringContainsString('already connected', $e->getMessage());
        }
        self::assertNull($this->project($b['id'])['domain']);
        $last = end($this->shopnex->calls);
        self::assertSame('DELETE', $last['method']);
        self::assertStringEndsWith('/domains/race.example.com', $last['path']);
    }

    public function testExistingDuplicatesKeepTheOldVersionUntilFixed(): void
    {
        $a = $this->create(7);
        $b = $this->create(8);
        // An install from before L5: no unique indexes, and two projects already share an order
        $this->db->execute('DROP INDEX uq_sites_project_order_id');
        $this->db->execute('DELETE FROM sites_meta');
        $this->db->execute('UPDATE sites_project SET order_id = 900 WHERE id IN (:a, :b)', ['a' => $a['id'], 'b' => $b['id']]);

        self::assertTrue($this->service->update());
        self::assertLessThan(Service::SCHEMA_VERSION, $this->service->schemaVersion());
        self::assertNotEmpty(array_filter($this->logger->warnings, fn (string $w): bool => str_contains($w, 'uq_sites_project_order_id')));
        // The other rules still apply
        $this->assertRejected('UPDATE sites_project SET shopnex_shop_id = :s WHERE id = :id', ['s' => $this->project($a['id'])['shopnex_shop_id'], 'id' => $b['id']]);

        $this->db->execute('UPDATE sites_project SET order_id = NULL WHERE id = :b', ['b' => $b['id']]);
        $this->service->update();
        self::assertSame(Service::SCHEMA_VERSION, $this->service->schemaVersion());
        $this->assertRejected('UPDATE sites_project SET order_id = 900 WHERE id = :b', ['b' => $b['id']]);
    }
}
