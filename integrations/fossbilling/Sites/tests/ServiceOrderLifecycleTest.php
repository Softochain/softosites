<?php

declare(strict_types=1);

namespace Box\Mod\Sites\Tests;

/** M4: order delete, uncancel and renew reach ShopNex, end to end through the FOSSBilling hooks */
final class ServiceOrderLifecycleTest extends SitesTestCase
{
    private int $productId;

    protected function setUp(): void
    {
        parent::setUp();
        $this->configure(['allowlist' => [7, 8]]);
        $this->productId = $this->insertPlanProduct('business');
    }

    /** @return array{0: int, 1: int} project id, order id */
    private function paidProject(): array
    {
        $p = $this->create(7);
        $orderId = $this->insertOrder(7, $this->productId, ['sites_project_id' => $p['id']]);

        return [$p['id'], $orderId];
    }

    /** @return list<string> */
    private function paths(): array
    {
        return array_map(static fn (array $c): string => (string) $c['path'], $this->shopnex->calls);
    }

    private function jobs(string $where = '1 = 1'): int
    {
        return (int) $this->db->fetchOne('SELECT COUNT(*) FROM sites_job WHERE ' . $where);
    }

    public function testUncancelRestoresATerminatedLiveSite(): void
    {
        [$id, $orderId] = $this->paidProject();
        $this->fireOrderEvent('onAfterAdminOrderActivate', $orderId);
        $this->fireOrderEvent('onAfterAdminOrderCancel', $orderId);
        self::assertSame('deleted', $this->shopnex->shops['shp_1']['status']);

        $this->fireOrderEvent('onAfterAdminOrderUncancel', $orderId);

        self::assertSame('live', $this->project($id)['status']);
        self::assertNull($this->project($id)['sync_error']);
        self::assertSame('active', $this->shopnex->shops['shp_1']['status']);
        self::assertSame('/api/softochain/shops/shp_1/restore', end($this->shopnex->calls)['path']);
        self::assertSame(0, $this->jobs());

        $before = count($this->shopnex->calls);
        $this->fireOrderEvent('onAfterAdminOrderUncancel', $orderId);
        self::assertCount($before, $this->shopnex->calls, 'a second uncancel of a live site does nothing');
    }

    public function testUncancelWithShopNexDownWaitsInActivatingAndIsRetried(): void
    {
        [$id, $orderId] = $this->paidProject();
        $this->fireOrderEvent('onAfterAdminOrderActivate', $orderId);
        $this->fireOrderEvent('onAfterAdminOrderCancel', $orderId);
        $this->shopnex->mode = 'down';

        $this->fireOrderEvent('onAfterAdminOrderUncancel', $orderId);

        self::assertSame('activating', $this->project($id)['status'], 'not shown live until ShopNex confirms');
        self::assertSame(1, $this->jobs("action = 'restore' AND status = 'pending'"));

        $this->shopnex->mode = 'up';
        $this->now += 61;
        $stats = $this->service->runCron();
        self::assertSame(1, $stats['jobs_done']);
        self::assertSame('live', $this->project($id)['status']);
        self::assertSame('active', $this->shopnex->shops['shp_1']['status']);
    }

    public function testCancelThenUncancelBeforeAnyActivationRestoresAndActivates(): void
    {
        [$id, $orderId] = $this->paidProject();
        $this->shopnex->mode = 'down';
        $this->fireOrderEvent('onAfterAdminOrderActivate', $orderId);
        $this->shopnex->mode = 'up';
        $this->fireOrderEvent('onAfterAdminOrderCancel', $orderId);
        self::assertSame(1, $this->jobs("action = 'activate' AND status = 'superseded'"), 'the queued activation was dropped by the cancel');
        self::assertSame('none', $this->shopnex->shops['shp_1']['plan'], 'never activated on ShopNex');

        $this->fireOrderEvent('onAfterAdminOrderUncancel', $orderId);

        $tail = array_slice($this->paths(), -2);
        self::assertSame(['/api/softochain/shops/shp_1/restore', '/api/softochain/shops/shp_1/activate'], $tail);
        self::assertSame('live', $this->project($id)['status']);
        self::assertSame('active', $this->shopnex->shops['shp_1']['status']);
        self::assertSame('business', $this->shopnex->shops['shp_1']['plan']);
    }

    public function testUncancelOfAPurgedShopIsFlaggedForStaff(): void
    {
        [$id, $orderId] = $this->paidProject();
        $this->fireOrderEvent('onAfterAdminOrderActivate', $orderId);
        $this->fireOrderEvent('onAfterAdminOrderCancel', $orderId);
        unset($this->shopnex->shops['shp_1']);

        $this->fireOrderEvent('onAfterAdminOrderUncancel', $orderId);
        $this->now += 61;
        $this->service->runCron();

        $row = $this->project($id);
        self::assertSame('activating', $row['status']);
        self::assertStringContainsString('restore: not_found', (string) $row['sync_error']);
        self::assertStringContainsString('FAILED FOR GOOD', implode("\n", $this->logger->warnings));
        self::assertSame(1, $this->jobs("action = 'restore' AND status = 'failed'"));
    }

    public function testUncancelIgnoresSitesThatWereNeverTerminated(): void
    {
        [$id, $orderId] = $this->paidProject();
        $this->fireOrderEvent('onAfterAdminOrderActivate', $orderId);
        $before = count($this->shopnex->calls);

        $this->fireOrderEvent('onAfterAdminOrderUncancel', $orderId);

        self::assertCount($before, $this->shopnex->calls);
        self::assertSame('live', $this->project($id)['status']);
    }

    public function testDeleteTerminatesALiveSiteAndIsANoOpAfterCancel(): void
    {
        [$id, $orderId] = $this->paidProject();
        $this->fireOrderEvent('onAfterAdminOrderActivate', $orderId);
        $this->db->execute('DELETE FROM client_order WHERE id = :id', ['id' => $orderId]);

        $this->fireOrderEvent('onAfterAdminOrderDelete', $orderId);

        self::assertSame('deleted', $this->project($id)['status']);
        self::assertSame('deleted', $this->shopnex->shops['shp_1']['status']);
        self::assertSame('/api/softochain/shops/shp_1/terminate', end($this->shopnex->calls)['path']);

        [$id2, $order2] = $this->paidProject();
        $this->fireOrderEvent('onAfterAdminOrderActivate', $order2);
        $this->fireOrderEvent('onAfterAdminOrderCancel', $order2);
        $before = count($this->shopnex->calls);
        $this->fireOrderEvent('onAfterAdminOrderDelete', $order2);
        self::assertCount($before, $this->shopnex->calls, 'already terminated by the cancel');
        self::assertSame('deleted', $this->project($id2)['status']);

        $this->fireOrderEvent('onAfterAdminOrderDelete', 99999);
        self::assertCount($before, $this->shopnex->calls, 'an order without a site is ignored');
    }

    public function testDeleteWithShopNexDownQueuesTheTerminate(): void
    {
        [$id, $orderId] = $this->paidProject();
        $this->fireOrderEvent('onAfterAdminOrderActivate', $orderId);
        $this->shopnex->mode = 'down';

        $this->fireOrderEvent('onAfterAdminOrderDelete', $orderId);

        self::assertSame('deleted', $this->project($id)['status']);
        self::assertSame(1, $this->jobs("action = 'terminate' AND status = 'pending'"));
        $this->shopnex->mode = 'up';
        $this->now += 61;
        $this->service->runCron();
        self::assertSame('deleted', $this->shopnex->shops['shp_1']['status']);
    }

    public function testRenewBringsBackASuspendedSite(): void
    {
        [$id, $orderId] = $this->paidProject();
        $this->fireOrderEvent('onAfterAdminOrderActivate', $orderId);
        $this->fireOrderEvent('onAfterAdminOrderSuspend', $orderId);
        self::assertSame('suspended', $this->shopnex->shops['shp_1']['status']);

        $this->fireOrderEvent('onAfterAdminOrderRenew', $orderId);

        self::assertSame('live', $this->project($id)['status']);
        self::assertSame('active', $this->shopnex->shops['shp_1']['status']);

        $before = count($this->shopnex->calls);
        $this->fireOrderEvent('onAfterAdminOrderRenew', $orderId);
        self::assertCount($before, $this->shopnex->calls, 'renewing a live site changes nothing');
    }

    public function testRenewRetriesAnActivationThatFailedForGood(): void
    {
        [$id, $orderId] = $this->paidProject();
        $this->shopnex->mode = '422';
        $this->fireOrderEvent('onAfterAdminOrderActivate', $orderId);
        $this->now += 61;
        $this->service->runCron();
        self::assertNotNull($this->project($id)['sync_error']);

        $this->shopnex->mode = 'up';
        $this->fireOrderEvent('onAfterAdminOrderRenew', $orderId);

        self::assertSame('live', $this->project($id)['status']);
        self::assertNull($this->project($id)['sync_error']);
        self::assertSame('active', $this->shopnex->shops['shp_1']['status']);
    }

    public function testRenewOfATerminatedSiteIsFlaggedNotRevived(): void
    {
        [$id, $orderId] = $this->paidProject();
        $this->fireOrderEvent('onAfterAdminOrderActivate', $orderId);
        $this->fireOrderEvent('onAfterAdminOrderCancel', $orderId);
        $before = count($this->shopnex->calls);

        $this->fireOrderEvent('onAfterAdminOrderRenew', $orderId);

        self::assertCount($before, $this->shopnex->calls);
        self::assertSame('deleted', $this->project($id)['status']);
        self::assertStringContainsString('renew:', (string) $this->project($id)['sync_error']);
        self::assertSame('deleted', $this->shopnex->shops['shp_1']['status']);
    }
}
