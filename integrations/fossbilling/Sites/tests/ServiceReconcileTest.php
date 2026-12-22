<?php

declare(strict_types=1);

namespace Box\Mod\Sites\Tests;

use Box\Mod\Sites\Service;
use FOSSBilling\InformationException;

/** M3: a create whose answer was lost is reconciled by project number, in both directions, idempotently. */
final class ServiceReconcileTest extends SitesTestCase
{
    protected function setUp(): void
    {
        parent::setUp();
        $this->configure();
    }

    /** @return array<string, mixed> */
    private function job(): array
    {
        return $this->db->fetchRow("SELECT * FROM sites_job WHERE action = 'reconcile_create' ORDER BY id DESC LIMIT 1") ?? [];
    }

    private function failCreate(string $mode): int
    {
        $this->shopnex->mode = $mode;
        try {
            $this->create();
            self::fail('the create must fail');
        } catch (InformationException $e) {
            self::assertSame(Service::ERR_UNAVAILABLE, $e->getCode());
        }
        $this->shopnex->mode = 'up';

        return (int) $this->db->fetchOne('SELECT MAX(project_no) FROM sites_project');
    }

    private function pastGrace(): void
    {
        $this->now += Service::ORPHAN_GRACE_SECONDS + 1;
    }

    public function testTimedOutCreateThatShopNexCommittedIsRemovedAfterTheGracePeriod(): void
    {
        $no = $this->failCreate('commit_then_drop');
        self::assertCount(1, $this->shopnex->shops, 'ShopNex made the shop although the caller saw a timeout');
        $row = $this->db->fetchRow('SELECT * FROM sites_project WHERE project_no = :n', ['n' => $no]) ?? [];
        self::assertSame('deleted', $row['status'], 'hidden from the customer, kept so the number is never reused');
        self::assertNull($row['claim_token_hash']);
        self::assertSame(['list' => []], $this->service->listForClient(7));
        self::assertSame('reconcile-create-' . $no, $this->job()['idem_key']);

        $this->service->runCron();
        self::assertCount(1, $this->shopnex->shops, 'nothing happens while a request could still be in flight');

        $this->pastGrace();
        $this->service->runCron();
        self::assertSame([], $this->shopnex->shops, 'the orphan shop is gone');
        self::assertSame('done', $this->job()['status']);
        self::assertNull($this->project((int) $row['id'])['sync_error']);
        $deletes = array_values(array_filter($this->shopnex->calls, fn (array $c): bool => $c['method'] === 'DELETE'));
        self::assertCount(1, $deletes);

        // Idempotent: another run, or a manual retry of the job, changes nothing more
        $calls = count($this->shopnex->calls);
        $this->now += 3600;
        $this->service->runCron();
        self::assertCount($calls, $this->shopnex->calls);
    }

    public function testCreateThatNeverReachedShopNexReconcilesToNothing(): void
    {
        $no = $this->failCreate('down');
        self::assertSame([], $this->shopnex->shops);
        $this->pastGrace();
        $this->service->runCron();
        self::assertSame('done', $this->job()['status']);
        $paths = array_column($this->shopnex->calls, 'path');
        self::assertContains('/api/softochain/shops/by-project/' . $no, $paths);
        self::assertSame([], array_values(array_filter($this->shopnex->calls, fn (array $c): bool => $c['method'] === 'DELETE')));
    }

    public function testReconcileWaitsOutAnOutageWithBackoff(): void
    {
        $this->failCreate('commit_then_drop');
        $this->shopnex->mode = 'down';
        $this->pastGrace();
        $this->service->runCron();
        self::assertSame('pending', $this->job()['status']);
        self::assertSame(1, (int) $this->job()['attempts']);
        $this->shopnex->mode = 'up';
        $this->now += 3600;
        $this->service->runCron();
        self::assertSame('done', $this->job()['status']);
        self::assertSame([], $this->shopnex->shops);
    }

    public function testAShopThatIsNoLongerAPreviewIsNeverDeletedButGoesToStaff(): void
    {
        $no = $this->failCreate('commit_then_drop');
        foreach ($this->shopnex->shops as &$s) {
            $s['status'] = 'active';
        }
        unset($s);
        $this->pastGrace();
        $this->service->runCron();
        self::assertCount(1, $this->shopnex->shops);
        self::assertSame('failed', $this->job()['status']);
        $row = $this->db->fetchRow('SELECT * FROM sites_project WHERE project_no = :n', ['n' => $no]) ?? [];
        self::assertStringContainsString('left for staff', (string) $row['sync_error']);
        self::assertNotEmpty(array_filter($this->logger->warnings, fn (string $w): bool => str_contains($w, 'FAILED FOR GOOD')));
    }

    public function testANumberAlreadyTakenOnShopNexIsReconciledAndTheCustomerGetsANewOne(): void
    {
        $planted = null;
        $this->shopnex->beforeCreate = function (int $no) use (&$planted): void {
            if ($planted === null) {
                $planted = $no;
                $this->shopnex->plant($no);
            }
        };
        $p = $this->create();
        self::assertNotNull($planted);
        self::assertNotSame($planted, $p['project_no']);
        self::assertSame('preview', $p['status']);
        self::assertCount(2, $this->shopnex->shops);
        self::assertSame('deleted', $this->db->fetchRow('SELECT status FROM sites_project WHERE project_no = :n', ['n' => $planted])['status'] ?? null);

        $this->pastGrace();
        $this->service->runCron();
        self::assertCount(1, $this->shopnex->shops, 'only the customer\'s shop is left');
        self::assertSame($p['shopnex_shop_id'] ?? array_key_first($this->shopnex->shops), array_key_first($this->shopnex->shops));
    }

    public function testADefinitiveRefusalStillLeavesNothing(): void
    {
        $this->shopnex->mode = '422';
        try {
            $this->create();
            self::fail('expected a refusal');
        } catch (InformationException $e) {
            self::assertSame(Service::ERR_LIMIT, $e->getCode());
        }
        self::assertSame(0, (int) $this->db->fetchOne('SELECT COUNT(*) FROM sites_project'));
        self::assertSame(0, (int) $this->db->fetchOne('SELECT COUNT(*) FROM sites_job'));
    }

    public function testAPaidProjectWithoutAShopIsLinkedByProjectNumberOrFlagged(): void
    {
        $shopId = $this->shopnex->plant(10500, 'active');
        $this->db->execute(
            "INSERT INTO sites_project (client_id, project_no, kind, name, prompt, language, status, created_at, updated_at)
             VALUES (7, 10500, 'store', 'A', 'p', 'bn', 'live', :now, :now), (7, 10501, 'store', 'B', 'p', 'bn', 'live', :now, :now)",
            ['now' => gmdate('Y-m-d H:i:s', $this->now)]
        );
        self::assertSame(['linked' => 1, 'flagged' => 1], $this->service->reconcileUnlinked());
        self::assertSame($shopId, $this->db->fetchOne('SELECT shopnex_shop_id FROM sites_project WHERE project_no = 10500'));
        self::assertStringContainsString('No ShopNex shop for project_no 10501', (string) $this->db->fetchOne('SELECT sync_error FROM sites_project WHERE project_no = 10501'));
        // Already linked or flagged: a second run does not look them up again
        $calls = count($this->shopnex->calls);
        self::assertSame(['linked' => 0, 'flagged' => 0], $this->service->reconcileUnlinked());
        self::assertCount($calls, $this->shopnex->calls);
    }
}
