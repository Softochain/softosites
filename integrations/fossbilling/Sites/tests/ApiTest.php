<?php

declare(strict_types=1);

namespace Box\Mod\Sites\Tests;

use Box\Mod\Sites\Api\Admin as AdminApi;
use Box\Mod\Sites\Api\Client as ClientApi;
use Box\Mod\Sites\Api\Guest as GuestApi;
use FOSSBilling\InformationException;

final class ApiTest extends SitesTestCase
{
    protected function setUp(): void
    {
        parent::setUp();
        $this->configure(['allowlist' => [7], 'public_build' => true]);
        $this->routes['https://challenges.cloudflare.com'] = fn (): array => ['status' => 200, 'headers' => [], 'body' => '{"success":true}', 'error' => null];
    }

    private function client(?int $clientId): ClientApi
    {
        $api = new ClientApi();
        $di = new \Pimple\Container();
        if ($clientId !== null) {
            $di['loggedin_client'] = (object) ['id' => $clientId];
        }
        $api->setDi($di);
        $api->setService($this->service);

        return $api;
    }

    public function testClientCallsNeedALoggedInClient(): void
    {
        try {
            $this->client(null)->get_list([]);
            self::fail('expected exception');
        } catch (InformationException $e) {
            self::assertSame(201, $e->getCode());
        }
    }

    public function testFlagNeverThrowsForAllowedOrBlockedClients(): void
    {
        self::assertTrue($this->client(7)->flag()['enabled']);
        self::assertFalse($this->client(8)->flag()['enabled']);
    }

    public function testFullClientRoundTripThroughTheApiLayer(): void
    {
        $api = $this->client(7);

        $created = $api->create_preview(['kind' => 'store', 'prompt' => 'Online saree shop', 'name' => 'Saree House']);
        self::assertSame('Saree House', $api->get(['id' => $created['id']])['name']);
        self::assertCount(1, $api->get_list()['list']);
        self::assertSame(60, $api->sso_link(['id' => (string) $created['id']])['expires_in']);
        self::assertSame('New', $api->rename(['id' => $created['id'], 'name' => 'New'])['name']);
        self::assertTrue($api->delete_preview(['id' => $created['id']])['ok']);
    }

    public function testClientLifecycleMethodsThroughApiLayer(): void
    {
        $api = $this->client(7);
        $created = $api->create_preview(['kind' => 'store', 'prompt' => 'Online saree shop', 'name' => 'Lifecycle Shop']);
        $id = $created['id'];
        $orderId = $this->insertOrder(7, $this->insertPlanProduct('business'), ['sites_project_id' => $id]);
        $this->db->execute("UPDATE sites_project SET status = 'live', order_id = :o WHERE id = :id", ['o' => $orderId, 'id' => $id]);

        $attached = $api->domain_attach(['id' => $id, 'domain' => 'lifecycle.example.com']);
        self::assertSame('lifecycle.example.com', $attached['domain']);

        $unpublished = $api->unpublish(['id' => $id]);
        self::assertSame('unpublished', $unpublished['status']);

        self::assertTrue($api->domain_detach(['id' => $id])['ok']);
        self::assertNull($api->get(['id' => $id])['domain']);

        $published = $api->publish(['id' => $id]);
        self::assertSame('live', $published['status']);

        self::assertTrue($api->delete_site(['id' => $id])['ok']);
        self::assertSame([], $api->get_list()['list']);
    }

    /** @return iterable<string, array{0: mixed}> */
    public static function badIds(): iterable
    {
        yield 'array' => [[1]];
        yield 'negative string' => ['-1'];
        yield 'sql' => ['1 OR 1=1'];
        yield 'float' => [1.5];
        yield 'missing' => [null];
    }

    #[\PHPUnit\Framework\Attributes\DataProvider('badIds')]
    public function testIdParameterMustBeADigitString(mixed $id): void
    {
        $this->expectException(InformationException::class);
        $this->client(7)->get(['id' => $id]);
    }

    public function testBlockedClientGetsFlagOffErrorOnEveryMethod(): void
    {
        $api = $this->client(8);
        foreach (['get_list', 'plans', 'create_preview', 'domain_check', 'domain_detach', 'unpublish', 'publish', 'delete_site', 'claim'] as $method) {
            try {
                $api->$method(['kind' => 'store', 'prompt' => 'abc def', 'domain' => 'example.com', 'claim_token' => str_repeat('a', 48)]);
                self::fail($method . ' should have been blocked');
            } catch (InformationException $e) {
                self::assertSame(7101, $e->getCode(), $method);
            }
        }
    }

    public function testGuestApi(): void
    {
        $guest = new GuestApi();
        $di = new \Pimple\Container();
        $di['request'] = new class () {
            public function getClientIp(): string
            {
                return '198.51.100.7';
            }
        };
        $guest->setDi($di);
        $guest->setService($this->service);

        self::assertSame(['public_build' => true], $guest->flag());
        $r = $guest->create_preview(['kind' => 'business', 'prompt' => 'Law firm in Dhaka', 'turnstile_token' => 'x']);
        self::assertArrayHasKey('claim_token', $r);
        self::assertSame([], $guest->plans()['list']);

        $this->configure(['public_build' => false]);
        $guest->setService($this->service);
        self::assertSame(['public_build' => false], $guest->flag());
        $this->expectException(InformationException::class);
        $guest->create_preview(['kind' => 'business', 'prompt' => 'Law firm in Dhaka', 'turnstile_token' => 'x']);
    }

    public function testAdminApiSettingsNeverReturnSecrets(): void
    {
        $api = new AdminApi();
        $api->setDi($this->di);
        $api->setService($this->service);

        $json = (string) json_encode($api->settings_get());
        self::assertStringNotContainsString(self::SECRET, $json);
        self::assertTrue($api->settings_save(['preview_hours' => 72]));
        self::assertSame(72, $api->settings_get()['preview_hours']);
        self::assertSame(['created' => ['business', 'store', 'store_pro'], 'existing' => []], $api->plan_products_create());
    }

    private function adminApi(): AdminApi
    {
        $api = new AdminApi();
        $api->setDi($this->di);
        $api->setService($this->service);

        return $api;
    }

    public function testStaffWithoutManageSettingsCannotChangeSettings(): void
    {
        $this->configure(['preview_hours' => 24]);
        $this->staff->denied = ['sites:manage_settings'];
        $api = $this->adminApi();
        foreach ([
            fn () => $api->settings_save(['preview_hours' => 1, 'shopnex_url' => 'https://evil.example']),
            fn () => $api->test_connection(),
            fn () => $api->plan_products_create(),
        ] as $call) {
            try {
                $call();
                self::fail('the call must be refused');
            } catch (InformationException $e) {
                self::assertSame(403, $e->getCode());
            }
        }
        self::assertSame(24, $api->settings_get()['preview_hours'], 'nothing was saved');
        self::assertStringNotContainsString('evil.example', (string) json_encode($this->ext->config));
        self::assertSame(0, (int) $this->db->fetchOne('SELECT COUNT(*) FROM product'));
    }

    public function testStaffWithoutManageProjectsCanReadButNotChangeProjects(): void
    {
        $this->staff->denied = ['sites:manage_projects'];
        $api = $this->adminApi();
        self::assertIsArray($api->project_list());
        self::assertIsArray($api->job_list());
        foreach (['project_suspend', 'project_unsuspend', 'project_feature_set', 'project_extend_preview', 'job_retry'] as $method) {
            try {
                $api->{$method}(['id' => 1, 'feature' => 'x', 'hours' => 24]);
                self::fail($method . ' must be refused');
            } catch (InformationException $e) {
                self::assertSame(403, $e->getCode(), $method);
            }
        }
        self::assertContains('sites:manage_projects', $this->staff->checked);
    }

    public function testPermissionCheckFailsClosedWithoutTheStaffService(): void
    {
        $this->di['mod_service'] = $this->di->protect(fn (string $name): object => $name === 'Extension' ? $this->ext : $this->service);
        $this->expectException(InformationException::class);
        $this->expectExceptionCode(403);
        $this->adminApi()->settings_save(['preview_hours' => 1]);
    }

    public function testAllowedStaffIsCheckedAgainstTheSitesModuleKeys(): void
    {
        $api = $this->adminApi();
        self::assertTrue($api->settings_save(['preview_hours' => 48]));
        self::assertSame(['sites:manage_settings'], $this->staff->checked);
        $perms = $this->service->getModulePermissions();
        self::assertArrayHasKey('manage_settings', $perms);
        self::assertSame('bool', $perms['manage_projects']['type']);
    }
}
