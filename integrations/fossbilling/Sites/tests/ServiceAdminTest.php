<?php

declare(strict_types=1);

namespace Box\Mod\Sites\Tests;

use FOSSBilling\InformationException;

final class ServiceAdminTest extends SitesTestCase
{
    protected function setUp(): void
    {
        parent::setUp();
        $this->configure(['allowlist' => [7, 8]]);
    }

    public function testListFiltersAndPaginates(): void
    {
        $a = $this->create();
        $this->create(8);
        $this->db->execute("UPDATE sites_project SET status = 'live' WHERE id = :id", ['id' => $a['id']]);

        self::assertSame(2, $this->service->adminList([])['total']);
        $live = $this->service->adminList(['status' => 'live']);
        self::assertSame(1, $live['total']);
        self::assertSame(7, $live['list'][0]['client_id']);
        self::assertSame(1, $this->service->adminList(['per_page' => 1])['per_page']);
        self::assertCount(1, $this->service->adminList(['per_page' => 1, 'page' => 2])['list']);
        self::assertSame(1, $this->service->adminList(['q' => (string) $a['project_no']])['total']);
        self::assertSame(2, $this->service->adminList(['q' => 'Rong'])['total']);
        self::assertSame(2, $this->service->adminList(['q' => '%'])['total'], 'wildcards are stripped, so an empty search lists everything');
        $this->expectException(InformationException::class);
        $this->service->adminList(['status' => 'bogus']);
    }

    public function testSuspendAndUnsuspendCallShopNexAndChangeStatus(): void
    {
        $p = $this->create();
        $this->service->adminSuspend($p['id']);
        self::assertSame('suspended', $this->project($p['id'])['status']);
        self::assertSame('suspended', $this->shopnex->shops['shp_1']['status']);

        $this->service->adminUnsuspend($p['id']);
        self::assertSame('preview', $this->project($p['id'])['status']);
    }

    public function testAdminCanSuspendAnUnpublishedSite(): void
    {
        $p = $this->create();
        $this->db->execute("UPDATE sites_project SET status = 'unpublished', order_id = 42 WHERE id = :id", ['id' => $p['id']]);
        $this->service->adminSuspend($p['id']);
        self::assertSame('suspended', $this->project($p['id'])['status']);
        self::assertSame('suspended', $this->shopnex->shops['shp_1']['status']);
    }

    public function testAdminSuspendFailsLoudlyWhenShopNexIsDownAndChangesNothing(): void
    {
        $p = $this->create();
        $this->shopnex->mode = 'down';
        try {
            $this->service->adminSuspend($p['id']);
            self::fail('expected exception');
        } catch (InformationException $e) {
            self::assertSame(7103, $e->getCode());
        }
        self::assertSame('preview', $this->project($p['id'])['status']);
    }

    public function testExtendPreviewReactivatesAnExpiredPreview(): void
    {
        $p = $this->create();
        $this->now += 30 * 3600;
        $this->service->runCron();
        self::assertSame('expired', $this->project($p['id'])['status']);

        $r = $this->service->adminExtendPreview($p['id'], 168);

        self::assertSame('preview', $r['status']);
        self::assertSame(168, $r['hours_left']);
        $this->expectException(InformationException::class);
        $this->service->adminExtendPreview($p['id'], 5000);
    }

    public function testTestConnectionReportsVersionAndFailures(): void
    {
        self::assertSame(['ok' => true, 'version' => 'sim-1'], $this->service->testConnection());
        $this->shopnex->mode = 'down';
        $this->expectException(InformationException::class);
        $this->service->testConnection();
    }

    public function testWrongSecretIsReportedAsConnectionFailureWithoutLeakingIt(): void
    {
        $this->configure(['shopnex_secret' => 'a-completely-different-secret-value']);
        try {
            $this->service->testConnection();
            self::fail('expected exception');
        } catch (InformationException $e) {
            self::assertStringContainsString('bad_signature', $e->getMessage());
            self::assertStringNotContainsString('a-completely-different-secret-value', $e->getMessage());
        }
    }

    public function testCreatePlanProductsIsIdempotentAndNeverTouchesExistingProducts(): void
    {
        $this->db->execute("INSERT INTO product (title, type, status, config) VALUES ('Existing hosting', 'hosting', 'enabled', '{}')");

        $first = $this->service->createPlanProducts();
        $second = $this->service->createPlanProducts();

        self::assertSame(['business', 'store', 'store_pro'], $first['created']);
        self::assertSame([], $second['created']);
        self::assertSame(['business', 'store', 'store_pro'], $second['existing']);
        self::assertSame(4, (int) $this->db->fetchOne('SELECT COUNT(*) FROM product'));
        self::assertSame('{}', $this->db->fetchOne("SELECT config FROM product WHERE title = 'Existing hosting'"));
        self::assertSame('disabled', $this->db->fetchOne("SELECT status FROM product WHERE config LIKE '%store_pro%'"), 'new plan products start disabled');
        self::assertSame(1, (int) $this->db->fetchOne("SELECT COUNT(*) FROM product_category WHERE title = 'Websites'"));
    }

    public function testInstallIsIdempotentAndUninstallKeepsData(): void
    {
        $this->create();
        self::assertTrue($this->service->install());
        self::assertTrue($this->service->uninstall());
        self::assertSame(1, (int) $this->db->fetchOne('SELECT COUNT(*) FROM sites_project'));
    }
}
