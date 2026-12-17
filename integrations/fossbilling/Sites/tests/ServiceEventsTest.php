<?php

declare(strict_types=1);

namespace Box\Mod\Sites\Tests;

use Box\Mod\Sites\Service;

final class ServiceEventsTest extends SitesTestCase
{
    private int $productId;

    protected function setUp(): void
    {
        parent::setUp();
        $this->configure(['allowlist' => [7, 8]]);
        $this->productId = $this->insertPlanProduct('business');
    }

    /**
     * @param array<string, mixed> $extraConfig
     * @return array{0: int, 1: int} project id, order id
     */
    private function paidProject(int $clientId = 7, array $extraConfig = []): array
    {
        $p = $this->create($clientId);
        $orderId = $this->insertOrder($clientId, $this->productId, ['sites_project_id' => $p['id']] + $extraConfig);

        return [$p['id'], $orderId];
    }

    /** @return array<string, mixed> */
    private function lastJob(): array
    {
        return $this->db->fetchRow('SELECT * FROM sites_job ORDER BY id DESC LIMIT 1') ?? [];
    }

    public function testActivateMakesTheProjectLiveAndCallsShopNex(): void
    {
        [$id, $orderId] = $this->paidProject(7, ['sites_slug' => 'rongbazar']);

        $this->fireOrderEvent('onAfterAdminOrderActivate', $orderId);

        $row = $this->project($id);
        self::assertSame('live', $row['status']);
        self::assertSame('business', $row['plan']);
        self::assertSame($orderId, (int) $row['order_id']);
        self::assertNull($row['preview_expires_at']);
        self::assertSame('https://rongbazar.sites.test', $row['live_url']);
        self::assertSame('rongbazar', $row['slug']);
        $call = end($this->shopnex->calls);
        self::assertSame('/api/softochain/shops/shp_1/activate', $call['path']);
        self::assertSame(['plan' => 'business', 'order_id' => $orderId, 'slug' => 'rongbazar', 'custom_domain' => null], $call['body']);
        self::assertSame(0, (int) $this->db->fetchOne('SELECT COUNT(*) FROM sites_job'));
    }

    public function testActivateWithShopNexDownDoesNotThrowLogsAndQueuesARetry(): void
    {
        [$id, $orderId] = $this->paidProject();
        $this->shopnex->mode = 'down';

        $this->fireOrderEvent('onAfterAdminOrderActivate', $orderId);

        $row = $this->project($id);
        self::assertSame('live', $row['status'], 'billing truth is applied locally even if ShopNex is down');
        self::assertNull($row['live_url']);
        $job = $this->lastJob();
        self::assertSame('activate', $job['action']);
        self::assertSame('pending', $job['status']);
        self::assertSame($id, (int) $job['project_id']);
        self::assertStringContainsString('unavailable', (string) $job['last_error']);
        self::assertSame('business', json_decode((string) $job['payload'], true)['plan']);
        self::assertNotEmpty($this->logger->warnings);
        self::assertStringContainsString('queued', implode("\n", $this->logger->warnings));
    }

    public function testRetryJobRunsLaterWithBackoffAndThenSucceeds(): void
    {
        [$id, $orderId] = $this->paidProject();
        $this->shopnex->mode = 'down';
        $this->fireOrderEvent('onAfterAdminOrderActivate', $orderId);
        $jobId = (int) $this->lastJob()['id'];

        $stats = $this->service->runCron();
        self::assertSame(0, $stats['jobs_retry'] + $stats['jobs_done'], 'not due yet');

        $this->now += 61;
        $stats = $this->service->runCron();
        self::assertSame(1, $stats['jobs_retry']);
        $job = $this->db->fetchRow('SELECT * FROM sites_job WHERE id = :i', ['i' => $jobId]);
        self::assertSame('pending', $job['status']);
        self::assertSame(1, (int) $job['attempts']);
        self::assertSame(gmdate('Y-m-d H:i:s', $this->now + 60), $job['next_attempt_at'], 'first retry waits the first backoff step (1 minute)');

        $this->now += 61;
        $this->shopnex->mode = 'up';
        $stats = $this->service->runCron();
        self::assertSame(1, $stats['jobs_done']);
        self::assertSame('done', $this->db->fetchRow('SELECT status FROM sites_job WHERE id = :i', ['i' => $jobId])['status']);
        self::assertSame('active', $this->shopnex->shops['shp_1']['status']);
        self::assertNotNull($this->project($id)['live_url']);
        self::assertSame('job-' . $jobId, FakeTransport::headerMap(end($this->transport->requests)['headers'])['idempotency-key']);
    }

    public function testJobFailsForGoodAfterMaxAttemptsAndCanBeRetriedByAdmin(): void
    {
        [, $orderId] = $this->paidProject();
        $this->shopnex->mode = 'down';
        $this->fireOrderEvent('onAfterAdminOrderActivate', $orderId);

        for ($i = 0; $i < Service::MAX_JOB_ATTEMPTS + 2; ++$i) {
            $this->now += 7 * 3600;
            $this->service->runCron();
        }
        $job = $this->lastJob();
        self::assertSame('failed', $job['status']);
        self::assertSame(Service::MAX_JOB_ATTEMPTS, (int) $job['attempts']);

        $this->shopnex->mode = 'up';
        $this->service->adminRetryJob((int) $job['id']);
        $this->service->runCron();
        self::assertSame('done', $this->lastJob()['status']);
    }

    public function testNonRetryableShopNexRefusalFailsTheJob(): void
    {
        [, $orderId] = $this->paidProject();
        $this->shopnex->mode = '422';
        $this->fireOrderEvent('onAfterAdminOrderActivate', $orderId);
        self::assertSame('pending', $this->lastJob()['status'], 'first sync failure is queued so an admin sees it');

        $this->now += 61;
        $stats = $this->service->runCron();
        self::assertSame(1, $stats['jobs_failed']);
    }

    public function testSecondCronRunInTheSameMinuteDoesNothing(): void
    {
        [, $orderId] = $this->paidProject();
        $this->shopnex->mode = 'down';
        $this->fireOrderEvent('onAfterAdminOrderActivate', $orderId);
        $this->now += 61;
        $this->service->runCron();
        $before = count($this->transport->requests);

        $this->service->runCron();

        self::assertSame($before, count($this->transport->requests));
    }

    public function testOrdersForOtherProductsAreIgnored(): void
    {
        $this->db->execute("INSERT INTO product (title, type, status, config) VALUES ('Hosting', 'hosting', 'enabled', '{}')");
        $hostingId = $this->db->lastInsertId();
        $orderId = $this->insertOrder(7, $hostingId, ['sites_project_id' => 1]);
        $this->create();
        $callsBefore = count($this->shopnex->calls);

        $this->fireOrderEvent('onAfterAdminOrderActivate', $orderId);
        $this->fireOrderEvent('onAfterAdminOrderSuspend', $orderId);
        $this->fireOrderEvent('onAfterAdminOrderCancel', $orderId);
        $this->fireOrderEvent('onAfterAdminOrderActivate', 999999);

        self::assertSame($callsBefore, count($this->shopnex->calls));
        self::assertSame('preview', $this->project(1)['status']);
        self::assertSame(0, (int) $this->db->fetchOne('SELECT COUNT(*) FROM sites_job'));
    }

    public function testCannotHijackSomeoneElsesProjectThroughTheCartParameter(): void
    {
        $victim = $this->create(7);
        $orderId = $this->insertOrder(8, $this->productId, ['sites_project_id' => $victim['id']]);

        $this->fireOrderEvent('onAfterAdminOrderActivate', $orderId);

        $row = $this->project($victim['id']);
        self::assertSame('preview', $row['status']);
        self::assertNull($row['order_id']);
        self::assertCount(1, $this->shopnex->calls, 'only the original create call exists');
        self::assertStringContainsString('does not match an owned project', implode("\n", $this->logger->warnings));
    }

    public function testPlanOrderWithoutProjectIdIsLoggedAndIgnored(): void
    {
        $orderId = $this->insertOrder(7, $this->productId, []);
        $this->fireOrderEvent('onAfterAdminOrderActivate', $orderId);
        self::assertStringContainsString('no sites_project_id', implode("\n", $this->logger->warnings));
    }

    public function testASecondOrderCannotRebindALiveProject(): void
    {
        [$id, $orderId] = $this->paidProject();
        $this->fireOrderEvent('onAfterAdminOrderActivate', $orderId);
        $second = $this->insertOrder(7, $this->productId, ['sites_project_id' => $id]);

        $this->fireOrderEvent('onAfterAdminOrderActivate', $second);

        self::assertSame($orderId, (int) $this->project($id)['order_id']);
    }

    public function testSuspendUnsuspendAndCancelFollowTheOrder(): void
    {
        [$id, $orderId] = $this->paidProject();
        $this->fireOrderEvent('onAfterAdminOrderActivate', $orderId);

        $this->fireOrderEvent('onAfterAdminOrderSuspend', $orderId);
        self::assertSame('suspended', $this->project($id)['status']);
        self::assertSame('suspended', $this->shopnex->shops['shp_1']['status']);

        $this->fireOrderEvent('onAfterAdminOrderUnsuspend', $orderId);
        self::assertSame('live', $this->project($id)['status']);
        self::assertSame('active', $this->shopnex->shops['shp_1']['status']);

        $this->fireOrderEvent('onAfterAdminOrderCancel', $orderId);
        self::assertSame('deleted', $this->project($id)['status']);
        self::assertSame('deleted', $this->shopnex->shops['shp_1']['status']);
        self::assertSame(0, (int) $this->db->fetchOne('SELECT COUNT(*) FROM sites_job'));
    }

    public function testSuspendWithShopNexDownStillSuspendsLocallyAndQueues(): void
    {
        [$id, $orderId] = $this->paidProject();
        $this->fireOrderEvent('onAfterAdminOrderActivate', $orderId);
        $this->shopnex->mode = 'down';

        $this->fireOrderEvent('onAfterAdminOrderSuspend', $orderId);

        self::assertSame('suspended', $this->project($id)['status']);
        self::assertSame('suspend', $this->lastJob()['action']);
    }

    public function testHooksNeverThrowEvenWhenTheServiceItselfBreaks(): void
    {
        [, $orderId] = $this->paidProject();
        $this->db->execute('DROP TABLE sites_project');

        foreach (['onAfterAdminOrderActivate', 'onAfterAdminOrderSuspend', 'onAfterAdminOrderUnsuspend', 'onAfterAdminOrderCancel'] as $hook) {
            $this->fireOrderEvent($hook, $orderId);
        }
        Service::onBeforeAdminCronRun(new \Box_Event($this->di, []));

        self::assertStringContainsString('hook failed', implode("\n", $this->logger->warnings));
    }

    public function testHooksIgnoreEventsWithoutAnOrderId(): void
    {
        Service::onAfterAdminOrderActivate(new \Box_Event($this->di, []));
        Service::onAfterAdminOrderCancel(new \Box_Event($this->di, ['id' => 'abc']));
        self::assertSame([], $this->logger->warnings);
    }

    public function testCronExpiresOnlyOverduePreviews(): void
    {
        $old = $this->create();
        $this->now += 23 * 3600;
        $fresh = $this->create();
        $this->now += 2 * 3600;

        $stats = $this->service->runCron();

        self::assertSame(1, $stats['expired']);
        self::assertSame('expired', $this->project($old['id'])['status']);
        self::assertSame('preview', $this->project($fresh['id'])['status']);
    }

    public function testCronHookRunsThroughTheStaticEntryPoint(): void
    {
        $p = $this->create();
        $this->now += 30 * 3600;
        Service::onBeforeAdminCronRun(new \Box_Event($this->di, []));
        self::assertSame('expired', $this->project($p['id'])['status']);
    }

    public function testCronStillExpiresPreviewsWhenShopNexSettingsAreMissing(): void
    {
        $p = $this->create();
        $this->ext->config = ['ext' => 'mod_sites'];
        $this->service = $this->newService();
        $this->now += 30 * 3600;

        $stats = $this->service->runCron();

        self::assertSame(1, $stats['expired']);
        self::assertSame('expired', $this->project($p['id'])['status']);
    }

    public function testPaidProjectIsNeverExpiredByCron(): void
    {
        [$id, $orderId] = $this->paidProject();
        $this->fireOrderEvent('onAfterAdminOrderActivate', $orderId);
        $this->now += 90 * 86400;
        $this->service->runCron();
        self::assertSame('live', $this->project($id)['status']);
    }
}
