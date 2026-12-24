<?php

declare(strict_types=1);

namespace Box\Mod\Sites\Tests;

use FOSSBilling\InformationException;

final class ServiceClientTest extends SitesTestCase
{
    protected function setUp(): void
    {
        parent::setUp();
        $this->configure(['allowlist' => [7, 8]]);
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

    public function testCreatePreviewProvisionsShopAndStoresIt(): void
    {
        $p = $this->create();

        self::assertSame('preview', $p['status']);
        self::assertSame('store', $p['kind']);
        self::assertSame('Rong Bazar', $p['name']);
        self::assertSame(24, $p['hours_left']);
        self::assertStringStartsWith('https://p', (string) $p['preview_url']);
        self::assertGreaterThanOrEqual(10001, $p['project_no']);
        self::assertNull($p['plan']);
        self::assertNull($p['live_url']);

        $call = $this->shopnex->calls[0];
        self::assertSame('/api/softochain/shops', $call['path']);
        self::assertSame($p['project_no'], $call['body']['project_no']);
        self::assertSame(24, $call['body']['trial_hours']);
        self::assertSame('BDT', $call['body']['currency']);
        self::assertSame(['ref' => 'fb_client_7', 'email' => 'rahim@example.test', 'name' => 'Rahim Uddin'], $call['body']['owner']);
        self::assertSame('create-' . $p['project_no'], FakeTransport::headerMap($this->transport->requests[0]['headers'])['idempotency-key']);
    }

    public function testShopNexDownLeavesNoHalfMadeProjectAndShowsAFriendlyError(): void
    {
        $this->shopnex->mode = 'down';

        $this->expectCode(7103, fn () => $this->create());

        // Nothing the customer can see; the row stays as a deleted marker for the reconcile job (M3)
        self::assertSame(0, (int) $this->db->fetchOne("SELECT COUNT(*) FROM sites_project WHERE status <> 'deleted'"));
        self::assertSame(1, (int) $this->db->fetchOne("SELECT COUNT(*) FROM sites_job WHERE action = 'reconcile_create' AND status = 'pending'"));
    }

    public function testShopNex503IsAlsoFriendlyAndLeavesNothing(): void
    {
        $this->shopnex->mode = '500';

        try {
            $this->create();
            self::fail('expected exception');
        } catch (InformationException $e) {
            self::assertSame(7103, $e->getCode());
            self::assertStringNotContainsString('maintenance', $e->getMessage());
            self::assertStringNotContainsString('shopnex', strtolower($e->getMessage()));
        }
        // Nothing the customer can see; the row stays as a deleted marker for the reconcile job (M3)
        self::assertSame(0, (int) $this->db->fetchOne("SELECT COUNT(*) FROM sites_project WHERE status <> 'deleted'"));
        self::assertSame(1, (int) $this->db->fetchOne("SELECT COUNT(*) FROM sites_job WHERE action = 'reconcile_create' AND status = 'pending'"));
    }

    public function testShopNexLimitMapsToCode7104(): void
    {
        $this->shopnex->mode = '422';
        $this->expectCode(7104, fn () => $this->create());
    }

    public function testFlagOffBlocksEveryClientCall(): void
    {
        $this->configure(['enabled' => false]);
        foreach ([
            fn () => $this->service->listForClient(7),
            fn () => $this->service->getForClient(7, 1),
            fn () => $this->service->createPreviewForClient(7, ['kind' => 'store', 'prompt' => 'x shop']),
            fn () => $this->service->ssoLink(7, 1, 'builder'),
            fn () => $this->service->domainCheck(7, 'example.com'),
            fn () => $this->service->domainAttach(7, 1, 'example.com'),
            fn () => $this->service->domainStatus(7, 1),
            fn () => $this->service->usage(7, 1),
            fn () => $this->service->rename(7, 1, 'x'),
            fn () => $this->service->deletePreview(7, 1),
            fn () => $this->service->unpublishSite(7, 1),
            fn () => $this->service->publishSite(7, 1),
            fn () => $this->service->deleteSite(7, 1),
            fn () => $this->service->domainDetach(7, 1),
            fn () => $this->service->claim(7, str_repeat('a', 48)),
        ] as $call) {
            $this->expectCode(7101, $call);
        }
        self::assertSame([], $this->shopnex->calls, 'ShopNex must not be contacted while the flag is off');
    }

    public function testClientOutsideTheAllowlistIsBlocked(): void
    {
        $this->configure(['allowlist' => [7]]);
        $this->expectCode(7101, fn () => $this->service->createPreviewForClient(8, ['kind' => 'store', 'prompt' => 'my shop']));
    }

    public function testOwnershipOtherClientsGetNotFoundOnEveryCall(): void
    {
        $mine = $this->create(7);
        $id = $mine['id'];
        $callsBefore = count($this->shopnex->calls);

        foreach ([
            fn () => $this->service->getForClient(8, $id),
            fn () => $this->service->ssoLink(8, $id, 'builder'),
            fn () => $this->service->domainAttach(8, $id, 'example.com'),
            fn () => $this->service->domainStatus(8, $id),
            fn () => $this->service->usage(8, $id),
            fn () => $this->service->rename(8, $id, 'hijacked'),
            fn () => $this->service->deletePreview(8, $id),
            fn () => $this->service->unpublishSite(8, $id),
            fn () => $this->service->publishSite(8, $id),
            fn () => $this->service->deleteSite(8, $id),
            fn () => $this->service->domainDetach(8, $id),
        ] as $call) {
            $this->expectCode(7102, $call);
        }

        self::assertSame($callsBefore, count($this->shopnex->calls), 'no ShopNex call may be made for a foreign project');
        self::assertSame('Rong Bazar', $this->project($id)['name']);
        self::assertSame([], $this->service->listForClient(8)['list']);
        self::assertCount(1, $this->service->listForClient(7)['list']);
    }

    public function testProjectIdMustBePositive(): void
    {
        $this->expectCode(7102, fn () => $this->service->getForClient(7, 0));
    }

    public function testValidation(): void
    {
        foreach ([
            ['kind' => 'weird', 'prompt' => 'my shop'],
            ['kind' => 'store', 'prompt' => 'ab'],
            ['kind' => 'store', 'prompt' => str_repeat('x', 2001)],
            ['kind' => 'store', 'prompt' => 'my shop', 'language' => 'fr'],
            ['kind' => 'store', 'prompt' => 'my shop', 'name' => str_repeat('n', 81)],
        ] as $data) {
            $this->expectCode(7105, fn () => $this->service->createPreviewForClient(7, $data));
        }
    }

    public function testNameDefaultsToStartOfPromptAndControlCharsAreStripped(): void
    {
        $p = $this->service->createPreviewForClient(7, ['kind' => 'business', 'prompt' => "Dhaka   coaching\n centre for HSC"]);
        self::assertSame('Dhaka coaching centre for HSC', $p['name']);
        $r = $this->service->rename(7, $p['id'], "New\x00 name\x1F");
        self::assertSame('New name', $r['name']);
    }

    public function testSqlInjectionLikeInputIsStoredAsPlainText(): void
    {
        $p = $this->service->createPreviewForClient(7, ['kind' => 'store', 'prompt' => "x'); DROP TABLE sites_project;--", 'name' => "Bob'); DROP TABLE sites_project;--"]);
        self::assertSame("Bob'); DROP TABLE sites_project;--", $p['name']);
        self::assertSame(1, (int) $this->db->fetchOne('SELECT COUNT(*) FROM sites_project'));
    }

    public function testActivePreviewLimitPerClient(): void
    {
        $first = $this->create();
        $this->expectCode(7104, fn () => $this->create());
        // Another client can still create their own 1 site
        $this->create(8);
        // Deleting the preview frees the slot for a new one
        $this->service->deletePreview(7, (int) $first['id']);
        $this->create();
    }

    public function testM2DeletingPreviewsDoesNotResetTheDailyCreateLimit(): void
    {
        for ($i = 0; $i < 10; ++$i) {
            $p = $this->create();
            $this->service->deletePreview(7, (int) $p['id']);
        }
        $this->expectCode(7104, fn () => $this->create());
        // Other clients are not affected, and the next UTC day starts a new count
        $this->create(8);
        $this->now += 24 * 3600;
        $this->create();
    }

    public function testM2ShopNexFailureDoesNotUseTheClientsDailyAllowance(): void
    {
        $this->shopnex->mode = 'down';
        for ($i = 0; $i < 12; ++$i) {
            $this->expectCode(7103, fn () => $this->create());
        }
        $this->shopnex->mode = 'up';
        $this->create();
        self::assertSame(1, (int) $this->db->fetchOne("SELECT hits FROM sites_rate WHERE bucket = 'client:7'"));
    }

    public function testExpiredPreviewIsReportedAsExpiredEvenBeforeCronRuns(): void
    {
        $p = $this->create();
        $this->now += 25 * 3600;

        $again = $this->service->getForClient(7, $p['id']);

        self::assertSame('expired', $again['status']);
        self::assertNull($again['hours_left']);
        self::assertSame('preview', $this->project($p['id'])['status']);
    }

    public function testHoursLeftRoundsUp(): void
    {
        $p = $this->create();
        $this->now += 3600 + 60;
        self::assertSame(23, $this->service->getForClient(7, $p['id'])['hours_left']);
    }

    public function testSsoLinkWithTargetAiOpensTheChatBuilder(): void
    {
        $p = $this->create();

        $link = $this->service->ssoLink(7, $p['id'], 'ai');

        parse_str((string) parse_url($link['url'], PHP_URL_QUERY), $q);
        self::assertSame('/admin/builder', $q['next'], '"Build with AI" lands in the AI chat builder');
        self::assertSame(60, $link['expires_in']);
    }

    public function testSsoLinkIsSignedShortLivedAndPointsToTheBuilder(): void
    {
        $p = $this->create();

        $link = $this->service->ssoLink(7, $p['id'], 'builder');

        self::assertSame(60, $link['expires_in']);
        $parts = parse_url($link['url']);
        self::assertSame('app.shopnex.test', $parts['host']);
        self::assertSame('/api/sso/fossbilling', $parts['path']);
        parse_str($parts['query'], $q);
        self::assertSame('/admin/online-store', $q['next']);
        [$payloadB64, $sig] = explode('.', $q['token']);
        $payload = json_decode(base64_decode(strtr($payloadB64, '-_', '+/')), true);
        self::assertSame('shp_1', $payload['shop_id']);
        self::assertSame('rahim@example.test', $payload['email']);
        self::assertSame('fb_client_7', $payload['ref'], 'ShopNex binds the sign-in to the client ref, not the email (C1)');
        self::assertSame(60, $payload['exp'] - $payload['iat']);
        self::assertSame(rtrim(strtr(base64_encode(hash_hmac('sha256', $payloadB64, \Box\Mod\Sites\Shopnex\ShopnexClient::deriveKey(self::SECRET, 'sso'), true)), '+/', '-_'), '='), $sig);
        self::assertSame('/admin', $this->query($this->service->ssoLink(7, $p['id'], 'admin')['url'])['next']);
    }

    /** @return array<string, string> */
    private function query(string $url): array
    {
        parse_str((string) parse_url($url, PHP_URL_QUERY), $q);

        return $q;
    }

    public function testSsoLinkRejectsUnknownTargetAndExpiredSite(): void
    {
        $p = $this->create();
        $this->expectCode(7105, fn () => $this->service->ssoLink(7, $p['id'], 'database'));
        $this->now += 30 * 3600;
        $this->expectCode(7106, fn () => $this->service->ssoLink(7, $p['id'], 'builder'));
    }

    public function testDeletePreviewCallsShopNexAndHidesTheProject(): void
    {
        $p = $this->create();
        $this->service->deletePreview(7, $p['id']);

        self::assertSame([], $this->shopnex->shops);
        self::assertSame([], $this->service->listForClient(7)['list']);
        $this->expectCode(7102, fn () => $this->service->getForClient(7, $p['id']));
    }

    public function testDeleteKeepsProjectWhenShopNexIsDown(): void
    {
        $p = $this->create();
        $this->shopnex->mode = 'down';

        $this->expectCode(7103, fn () => $this->service->deletePreview(7, $p['id']));

        self::assertSame('preview', $this->project($p['id'])['status']);
    }

    public function testLiveSiteCannotBeDeletedByTheCustomer(): void
    {
        $p = $this->create();
        $this->db->execute("UPDATE sites_project SET status = 'live', order_id = 55 WHERE id = :id", ['id' => $p['id']]);
        $this->expectCode(7106, fn () => $this->service->deletePreview(7, $p['id']));
    }

    public function testUnpublishAndPublishSiteLifecycleAndSafetyGuards(): void
    {
        $p = $this->create();
        $id = (int) $p['id'];
        // Preview cannot be unpublished or published directly
        $this->expectCode(7106, fn () => $this->service->unpublishSite(7, $id));
        $this->expectCode(7106, fn () => $this->service->publishSite(7, $id));

        $orderId = $this->insertOrder(7, $this->insertPlanProduct('business'), ['sites_project_id' => $id]);
        $this->db->execute("UPDATE sites_project SET status = 'live', order_id = :o WHERE id = :id", ['o' => $orderId, 'id' => $id]);
        $shopId = (string) $this->project($id)['shopnex_shop_id'];

        $unpub = $this->service->unpublishSite(7, $id);
        self::assertSame('unpublished', $unpub['status']);
        self::assertSame('suspended', $this->shopnex->shops[$shopId]['status']);
        // Unpublished counts toward active limit and appears in admin filter
        self::assertSame(1, $this->service->adminList(['status' => 'unpublished'])['total']);
        // Cannot unpublish twice
        $this->expectCode(7106, fn () => $this->service->unpublishSite(7, $id));

        // Inactive client_order blocks publish
        $this->db->execute("UPDATE client_order SET status = 'suspended' WHERE id = :o", ['o' => $orderId]);
        $this->expectCode(7106, fn () => $this->service->publishSite(7, $id));
        self::assertSame('unpublished', $this->project($id)['status']);

        // Active client_order allows publish
        $this->db->execute("UPDATE client_order SET status = 'active' WHERE id = :o", ['o' => $orderId]);
        $pub = $this->service->publishSite(7, $id);
        self::assertSame('live', $pub['status']);
        self::assertSame('active', $this->shopnex->shops[$shopId]['status']);

        // Billing suspend overwrites unpublished -> suspended, and client publish MUST NOT bypass it
        $this->service->unpublishSite(7, $id);
        $this->fireOrderEvent('onAfterAdminOrderSuspend', $orderId);
        self::assertSame('suspended', $this->project($id)['status']);
        $this->expectCode(7106, fn () => $this->service->publishSite(7, $id));
    }

    public function testUnpublishFailureDoesNotChangeLocalStatus(): void
    {
        $p = $this->create();
        $id = (int) $p['id'];
        $this->db->execute("UPDATE sites_project SET status = 'live', order_id = 55 WHERE id = :id", ['id' => $id]);
        $this->shopnex->mode = 'down';
        $this->expectCode(7103, fn () => $this->service->unpublishSite(7, $id));
        self::assertSame('live', $this->project($id)['status']);
    }

    public function testDeleteSiteHandlesPreviewLiveUnpublishedAndSuspendedAndIgnores404(): void
    {
        // Preview delegates to deletePreview
        $preview = $this->create();
        self::assertTrue($this->service->deleteSite(7, (int) $preview['id'])['ok']);
        self::assertSame('deleted', $this->project((int) $preview['id'])['status']);
        self::assertSame([], $this->shopnex->shops);

        // Live site calls terminate
        $live = $this->create();
        $liveId = (int) $live['id'];
        $liveShop = (string) $this->project($liveId)['shopnex_shop_id'];
        $this->db->execute("UPDATE sites_project SET status = 'live', order_id = 101 WHERE id = :id", ['id' => $liveId]);
        self::assertTrue($this->service->deleteSite(7, $liveId)['ok']);
        self::assertSame('deleted', $this->project($liveId)['status']);
        self::assertSame('deleted', $this->shopnex->shops[$liveShop]['status']);

        // Unpublished site calls terminate; ownership enforced
        $unpub = $this->create();
        $unpubId = (int) $unpub['id'];
        $unpubShop = (string) $this->project($unpubId)['shopnex_shop_id'];
        $this->db->execute("UPDATE sites_project SET status = 'unpublished', order_id = 102 WHERE id = :id", ['id' => $unpubId]);
        $this->expectCode(7102, fn () => $this->service->deleteSite(8, $unpubId));
        self::assertTrue($this->service->deleteSite(7, $unpubId)['ok']);
        self::assertSame('deleted', $this->project($unpubId)['status']);
        self::assertSame('deleted', $this->shopnex->shops[$unpubShop]['status']);

        // Suspended site with missing ShopNex shop (404) still marks deleted
        $susp = $this->create();
        $suspId = (int) $susp['id'];
        $suspShop = (string) $this->project($suspId)['shopnex_shop_id'];
        $this->db->execute("UPDATE sites_project SET status = 'suspended', order_id = 103 WHERE id = :id", ['id' => $suspId]);
        unset($this->shopnex->shops[$suspShop]);
        self::assertTrue($this->service->deleteSite(7, $suspId)['ok']);
        self::assertSame('deleted', $this->project($suspId)['status']);
    }

    public function testDomainAttachAndDetachOnLiveAndUnpublishedSites(): void
    {
        $p = $this->create();
        $id = (int) $p['id'];
        $this->expectCode(7106, fn () => $this->service->domainDetach(7, $id));

        $this->db->execute("UPDATE sites_project SET status = 'unpublished', order_id = 88 WHERE id = :id", ['id' => $id]);
        $shopId = (string) $this->project($id)['shopnex_shop_id'];
        // Detaching when no domain is attached is a no-op
        self::assertTrue($this->service->domainDetach(7, $id)['ok']);

        // Attach works on unpublished site
        $res = $this->service->domainAttach(7, $id, 'unpub.example.com');
        self::assertSame('unpub.example.com', $res['domain']);
        self::assertSame('unpub.example.com', $this->project($id)['domain']);

        // Detach removes domain remotely and clears DB
        self::assertTrue($this->service->domainDetach(7, $id)['ok']);
        self::assertNull($this->project($id)['domain']);
        self::assertSame('none', $this->project($id)['domain_status']);
        self::assertSame([], $this->shopnex->shops[$shopId]['domains']);
    }

    public function testActiveLimitIncludesUnpublishedSites(): void
    {
        $p = $this->create();
        $this->db->execute("UPDATE sites_project SET status = 'unpublished', order_id = 99 WHERE id = :id", ['id' => $p['id']]);
        $this->expectCode(7104, fn () => $this->create());
    }

    public function testDomainAttachNeedsALiveSiteAndValidDomain(): void
    {
        $p = $this->create();
        $this->expectCode(7106, fn () => $this->service->domainAttach(7, $p['id'], 'shop.example.com'));

        $this->db->execute("UPDATE sites_project SET status = 'live', order_id = 55 WHERE id = :id", ['id' => $p['id']]);
        foreach (['not a domain', 'http://example.com', 'example', '-bad.com', 'a..com', str_repeat('a', 70) . '.com'] as $bad) {
            $this->expectCode(7105, fn () => $this->service->domainAttach(7, $p['id'], $bad));
        }

        $res = $this->service->domainAttach(7, $p['id'], 'Shop.Example.COM');
        self::assertSame('shop.example.com', $res['domain']);
        self::assertSame('pending', $res['status']);
        self::assertSame('A', $res['records'][0]['type']);
        self::assertSame('shop.example.com', $this->project($p['id'])['domain']);

        $status = $this->service->domainStatus(7, $p['id']);
        self::assertSame('verified', $status['status']);
        self::assertSame('verified', $this->project($p['id'])['domain_status']);
    }

    public function testSameDomainCannotBeConnectedToTwoSites(): void
    {
        $a = $this->create(7);
        $b = $this->create(8);
        $this->db->execute("UPDATE sites_project SET status = 'live', order_id = 50 + id WHERE id IN (:a, :b)", ['a' => $a['id'], 'b' => $b['id']]);
        $this->service->domainAttach(7, $a['id'], 'shop.example.com');
        $this->expectCode(7106, fn () => $this->service->domainAttach(8, $b['id'], 'shop.example.com'));
    }

    public function testUsageStoresTodayAndFallsBackToStoredNumbersWhenShopNexIsDown(): void
    {
        $p = $this->create();

        $u = $this->service->usage(7, $p['id']);
        self::assertSame(2, $u['ai_builds_today']);
        self::assertSame(20, $u['ai_edits_limit']);
        self::assertSame(140, $u['visitors_7d']);
        self::assertSame(11, $u['history'][0]['ai_edits']);

        $this->shopnex->mode = 'down';
        $fallback = $this->service->usage(7, $p['id']);
        self::assertSame(11, $fallback['ai_edits_today']);
        self::assertNull($fallback['ai_edits_limit']);
        self::assertNull($fallback['visitors_7d']);
    }

    public function testBuildStatusAndRetryOfTheAiSiteBuild(): void
    {
        $p = $this->create();
        self::assertSame('queued', $this->service->buildStatus(7, $p['id'])['status']);

        $shopId = (string) $this->project($p['id'])['shopnex_shop_id'];
        $this->shopnex->shops[$shopId]['build']['status'] = 'succeeded';
        self::assertSame('succeeded', $this->service->buildStatus(7, $p['id'], true)['status'], 'a finished build is not rerun');

        $this->shopnex->shops[$shopId]['build']['status'] = 'failed';
        self::assertSame('queued', $this->service->buildStatus(7, $p['id'], true)['status']);

        unset($this->shopnex->shops[$shopId]['build']);
        self::assertSame('none', $this->service->buildStatus(7, $p['id'])['status'], 'a shop from before the builder');
        $this->expectCode(7102, fn () => $this->service->buildStatus(8, $p['id']));
    }

    public function testPlansListOnlySitesProductsWithPrices(): void
    {
        $this->insertPlanProduct('business', 3990.0);
        $this->insertPlanProduct('store', 9990.0);
        $this->db->execute("INSERT INTO product (title, type, status, config) VALUES ('Hosting', 'hosting', 'enabled', '{}')");
        $this->db->execute("INSERT INTO product (title, type, status, config) VALUES ('Other custom', 'custom', 'enabled', '{\"x\":1}')");
        $this->db->execute("INSERT INTO product (title, type, status, config) VALUES ('Off plan', 'custom', 'disabled', '{\"sites_plan\":\"store_pro\"}')");

        $list = $this->service->plans()['list'];

        self::assertSame(['business', 'store'], array_column($list, 'key'));
        self::assertSame(3990.0, $list[0]['price']);
        self::assertSame(['1Y' => 3990.0], $list[0]['prices']);
        self::assertSame('BDT', $list[0]['currency']);
        self::assertSame('1Y', $list[0]['period']);
        self::assertSame(['One', 'Two'], $list[0]['features']);
    }

    public function testPlansReturnMultiPeriodPricesWhenEnabled(): void
    {
        $this->db->execute(
            "INSERT INTO product_payment (type, m_price, m_enabled, q_price, q_enabled, a_price, a_enabled)
             VALUES ('recurrent', 499.0, 1, 1399.0, 1, 4990.0, 1)"
        );
        $pay = $this->db->lastInsertId();
        $this->db->execute(
            "INSERT INTO product (title, type, status, config, product_payment_id)
             VALUES ('Plan business', 'custom', 'enabled', :c, :pp)",
            ['c' => json_encode(['sites_plan' => 'business', 'sites_features' => ['One']]), 'pp' => $pay]
        );

        $this->db->execute(
            "INSERT INTO product_payment (type, m_price, m_enabled, q_price, q_enabled, a_price, a_enabled)
             VALUES ('recurrent', 999.0, 1, 2500.0, 0, 0.0, 1)"
        );
        $pay2 = $this->db->lastInsertId();
        $this->db->execute(
            "INSERT INTO product (title, type, status, config, product_payment_id)
             VALUES ('Plan store', 'custom', 'enabled', :c, :pp)",
            ['c' => json_encode(['sites_plan' => 'store', 'sites_features' => ['Two']]), 'pp' => $pay2]
        );

        $list = $this->service->plans()['list'];
        self::assertSame(['1M' => 499.0, '3M' => 1399.0, '1Y' => 4990.0], $list[0]['prices']);
        self::assertSame(4990.0, $list[0]['price']);
        self::assertSame('1Y', $list[0]['period']);
        self::assertSame(['1M' => 999.0], $list[1]['prices']);
    }

    public function testClaimGuestPreviewAfterLogin(): void
    {
        $this->configure(['public_build' => true, 'allowlist' => [7, 8]]);
        $this->routes['https://challenges.cloudflare.com'] = fn (): array => ['status' => 200, 'headers' => [], 'body' => '{"success":true}', 'error' => null];
        $guest = $this->service->createGuestPreview('203.0.113.9', ['kind' => 'business', 'prompt' => 'Dental clinic in Mirpur', 'turnstile_token' => 'tok']);

        self::assertMatchesRegularExpression('/^[a-f0-9]{48}$/', $guest['claim_token']);
        $row = $this->db->fetchRow('SELECT * FROM sites_project WHERE project_no = :n', ['n' => $guest['project_no']]);
        self::assertNull($row['client_id']);
        self::assertNotSame($guest['claim_token'], $row['claim_token_hash'], 'only a hash of the token is stored');
        self::assertSame(hash('sha256', $guest['claim_token']), $row['claim_token_hash']);
        self::assertNull($this->shopnex->shops['shp_1']['owner']);

        $this->expectCode(7102, fn () => $this->service->claim(7, str_repeat('0', 48)));
        $claimed = $this->service->claim(7, $guest['claim_token']);

        self::assertSame($row['id'] + 0, $claimed['id']);
        self::assertSame('rahim@example.test', $this->shopnex->shops['shp_1']['owner']['email']);
        self::assertSame(7, (int) $this->project($claimed['id'])['client_id']);
        self::assertNull($this->project($claimed['id'])['claim_token_hash']);
        $this->expectCode(7102, fn () => $this->service->claim(8, $guest['claim_token']));
    }

    public function testClaimRefusesAnAlreadyOwnedOrExpiredPreview(): void
    {
        $this->configure(['public_build' => true, 'allowlist' => [7, 8]]);
        $this->routes['https://challenges.cloudflare.com'] = fn (): array => ['status' => 200, 'headers' => [], 'body' => '{"success":true}', 'error' => null];
        $guest = $this->service->createGuestPreview('203.0.113.9', ['kind' => 'business', 'prompt' => 'Dental clinic', 'turnstile_token' => 'tok']);
        $this->now += 30 * 3600;
        $this->expectCode(7102, fn () => $this->service->claim(7, $guest['claim_token']));
    }
}
