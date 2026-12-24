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
        self::assertSame('activate-' . $id . '-' . $orderId, FakeTransport::headerMap(end($this->transport->requests)['headers'])['idempotency-key']);
    }

    public function testActivateWithShopNexDownDoesNotThrowLogsAndQueuesARetry(): void
    {
        [$id, $orderId] = $this->paidProject();
        $this->shopnex->mode = 'down';

        $this->fireOrderEvent('onAfterAdminOrderActivate', $orderId);

        $row = $this->project($id);
        self::assertSame('activating', $row['status'], 'paid, but not shown as live until ShopNex confirms');
        self::assertSame($orderId, (int) $row['order_id']);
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
        self::assertSame('live', $this->project($id)['status']);
        self::assertSame('activate-' . $id . '-' . $orderId, FakeTransport::headerMap(end($this->transport->requests)['headers'])['idempotency-key'], 'the retry reuses the first attempt\'s key');
    }

    public function testActivationWhoseAnswerWasLostIsNotRunTwiceOnRetry(): void
    {
        [$id, $orderId] = $this->paidProject(7, ['sites_domain' => 'rongbazar.com']);
        $this->shopnex->mode = 'commit_then_drop';
        $this->fireOrderEvent('onAfterAdminOrderActivate', $orderId);
        self::assertSame('activating', $this->project($id)['status']);
        self::assertCount(1, $this->shopnex->shops['shp_1']['domains']);

        $this->shopnex->mode = 'up';
        $this->now += 61;
        $stats = $this->service->runCron();

        self::assertSame(1, $stats['jobs_done']);
        self::assertSame('live', $this->project($id)['status']);
        self::assertCount(1, $this->shopnex->shops['shp_1']['domains'], 'the domain was attached once');
        self::assertCount(1, array_filter($this->shopnex->calls, fn (array $c): bool => str_ends_with($c['path'], '/activate')), 'the replay came from the stored answer');
    }

    public function testDomainAlreadyAttachedByTheLostFirstTryCountsAsSuccess(): void
    {
        [$id, $orderId] = $this->paidProject(7, ['sites_domain' => 'rongbazar.com']);
        $this->shopnex->forgetIdempotency = true;
        $this->shopnex->mode = 'commit_then_drop';
        $this->fireOrderEvent('onAfterAdminOrderActivate', $orderId);

        $this->shopnex->mode = 'up';
        $this->now += 61;
        $stats = $this->service->runCron();

        self::assertSame(1, $stats['jobs_done'], '409 "already added this domain" on an active shop is a success');
        self::assertSame('live', $this->project($id)['status']);
        self::assertNull($this->project($id)['sync_error']);
    }

    public function testActivationThatFailsForGoodStaysActivatingAndShowsTheError(): void
    {
        [$id, $orderId] = $this->paidProject();
        $this->shopnex->mode = '422';
        $this->fireOrderEvent('onAfterAdminOrderActivate', $orderId);
        $this->now += 61;
        $this->service->runCron();

        $row = $this->project($id);
        self::assertSame('activating', $row['status']);
        self::assertStringContainsString('limit_reached', (string) $row['sync_error']);
        self::assertStringContainsString('FAILED FOR GOOD', implode("\n", $this->logger->warnings));
        $admin = $this->service->adminGet($id);
        self::assertSame('activating', $admin['status']);
        self::assertNotNull($admin['sync_error']);
    }

    public function testAStaleSuspendRetryCannotUndoALaterUnsuspend(): void
    {
        [$id, $orderId] = $this->paidProject();
        $this->fireOrderEvent('onAfterAdminOrderActivate', $orderId);
        $this->shopnex->mode = 'down';
        $this->fireOrderEvent('onAfterAdminOrderSuspend', $orderId);
        $suspendJob = (int) $this->lastJob()['id'];

        $this->shopnex->mode = 'up';
        $this->fireOrderEvent('onAfterAdminOrderUnsuspend', $orderId);
        self::assertSame('live', $this->project($id)['status']);
        self::assertSame('active', $this->shopnex->shops['shp_1']['status']);

        $this->now += 61;
        $this->service->runCron();

        self::assertSame('superseded', $this->db->fetchRow('SELECT status FROM sites_job WHERE id = :i', ['i' => $suspendJob])['status']);
        self::assertSame('active', $this->shopnex->shops['shp_1']['status'], 'the old suspend was not replayed');
        self::assertSame('live', $this->project($id)['status']);
    }

    public function testAQueuedJobThatNoLongerMatchesTheStatusIsDropped(): void
    {
        [$id, $orderId] = $this->paidProject();
        $this->fireOrderEvent('onAfterAdminOrderActivate', $orderId);
        $this->shopnex->mode = 'down';
        $this->fireOrderEvent('onAfterAdminOrderSuspend', $orderId);
        // Status changed without a new sync generation (for example by hand in the database)
        $this->db->execute("UPDATE sites_project SET status = 'live' WHERE id = :id", ['id' => $id]);

        $this->shopnex->mode = 'up';
        $this->now += 61;
        $this->service->runCron();

        self::assertSame('superseded', $this->lastJob()['status']);
        self::assertSame('active', $this->shopnex->shops['shp_1']['status']);
    }

    public function testUnsuspendDoesNotBringBackADeletedSite(): void
    {
        [$id, $orderId] = $this->paidProject();
        $this->fireOrderEvent('onAfterAdminOrderActivate', $orderId);
        $this->fireOrderEvent('onAfterAdminOrderCancel', $orderId);

        $this->fireOrderEvent('onAfterAdminOrderUnsuspend', $orderId);

        self::assertSame('deleted', $this->project($id)['status']);
        self::assertSame('deleted', $this->shopnex->shops['shp_1']['status']);
    }

    public function testSchemaUpgradeAddsTheNewColumnsToAnOldInstall(): void
    {
        $this->db->execute('DROP TABLE sites_job');
        $this->db->execute('DELETE FROM sites_meta');
        $this->db->execute('CREATE TABLE sites_job (id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER NOT NULL, action TEXT NOT NULL, payload TEXT, status TEXT NOT NULL DEFAULT \'pending\', attempts INTEGER NOT NULL DEFAULT 0, last_error TEXT, next_attempt_at TEXT, created_at TEXT, updated_at TEXT)');

        self::assertTrue($this->service->update());
        $this->service->update();

        $this->db->execute("INSERT INTO sites_job (project_id, action, status, seq, idem_key) VALUES (1, 'suspend', 'pending', 3, 'k')");
        self::assertSame('k', $this->lastJob()['idem_key']);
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

        foreach (['onAfterAdminOrderActivate', 'onAfterAdminOrderSuspend', 'onAfterAdminOrderUnsuspend', 'onAfterAdminOrderCancel', 'onAfterAdminOrderDelete', 'onAfterAdminOrderUncancel', 'onAfterAdminOrderRenew'] as $hook) {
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
        $fresh = $this->create(8);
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

    public function testM7CronPrunesOldJobsUsageAndCountersAndHidesLongExpiredPreviews(): void
    {
        $now = $this->now;
        $at = fn (int $days): string => gmdate('Y-m-d H:i:s', $now + $days * 86400);
        $insertJob = function (string $status, int $daysAgo) use ($at): int {
            $this->db->execute(
                "INSERT INTO sites_job (project_id, action, status, attempts, next_attempt_at, created_at, updated_at) VALUES (1, 'activate', :s, 1, :t, :t, :t)",
                ['s' => $status, 't' => $at(-$daysAgo)]
            );

            return (int) $this->db->lastInsertId();
        };
        $oldDone = $insertJob('done', 31);
        $oldSuperseded = $insertJob('superseded', 40);
        $recentDone = $insertJob('done', 5);
        $failed60 = $insertJob('failed', 60);
        $failed100 = $insertJob('failed', 100);
        $pendingOld = $insertJob('pending', 200);

        $this->db->execute("INSERT INTO sites_usage (project_id, day, ai_builds, ai_edits) VALUES (1, :old, 1, 1), (1, :new, 1, 1)", [
            'old' => gmdate('Y-m-d', $now - 401 * 86400),
            'new' => gmdate('Y-m-d', $now - 10 * 86400),
        ]);
        $this->db->execute("INSERT INTO sites_rate (bucket, period, hits) VALUES ('guest:x', :old, 3), ('guest:x', :today, 1)", [
            'old' => gmdate('Y-m-d', $now - 3 * 86400),
            'today' => gmdate('Y-m-d', $now),
        ]);

        $old = $this->create();
        $young = $this->create(8);
        $this->db->execute("UPDATE sites_project SET status = 'expired', preview_expires_at = :t WHERE id = :id", ['t' => $at(-15), 'id' => $old['id']]);
        $this->db->execute("UPDATE sites_project SET status = 'expired', preview_expires_at = :t WHERE id = :id", ['t' => $at(-13), 'id' => $young['id']]);

        $stats = $this->service->runCron();
        self::assertSame(6, $stats['pruned']);

        $jobs = array_map('intval', array_column($this->db->fetchAll('SELECT id FROM sites_job ORDER BY id'), 'id'));
        foreach ([$oldDone, $oldSuperseded, $failed100] as $gone) {
            self::assertNotContains($gone, $jobs);
        }
        foreach ([$recentDone, $failed60, $pendingOld] as $kept) {
            self::assertContains($kept, $jobs);
        }
        self::assertSame(1, (int) $this->db->fetchOne('SELECT COUNT(*) FROM sites_usage WHERE project_id = 1'));
        self::assertSame(1, (int) $this->db->fetchOne("SELECT COUNT(*) FROM sites_rate WHERE bucket = 'guest:x'"));
        self::assertSame('deleted', $this->project((int) $old['id'])['status']);
        self::assertSame('expired', $this->project((int) $young['id'])['status']);

        self::assertSame(0, $this->service->runCron()['pruned'], 'a second run finds nothing');
    }
}
