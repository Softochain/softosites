<?php

declare(strict_types=1);

namespace Box\Mod\Sites\Tests;

use Box\Mod\Sites\Service;
use FOSSBilling\InformationException;

final class ServiceCategoryTest extends SitesTestCase
{
    protected function setUp(): void
    {
        parent::setUp();
        $this->configure();
    }

    /** @param array<string, mixed> $data @return array<string, mixed> */
    private function make(array $data): array
    {
        return $this->service->createPreviewForClient(7, $data + ['prompt' => 'My new site', 'name' => 'Rong Bazar']);
    }

    public function testCategoryIsSentToShopNex(): void
    {
        $p = $this->make(['kind' => 'business', 'category' => 'blog']);
        self::assertSame('blog', $this->shopnex->shops['shp_1']['category']);
        self::assertFalse($this->service->adminFeatures($p['id'])['features']['ecommerce']['enabled']);
    }

    public function testNoCategoryFallsBackToTheKind(): void
    {
        self::assertSame('ecommerce', Service::categoryForKind('store'));
        self::assertSame('other', Service::categoryForKind('wordpress'));
        self::assertSame('portfolio', Service::categoryForKind('portfolio'));
        $this->make(['kind' => 'store']);
        self::assertSame('ecommerce', $this->shopnex->shops['shp_1']['category']);
    }

    public function testUnknownCategoryIsRejectedBeforeAnyShopNexCall(): void
    {
        try {
            $this->make(['kind' => 'store', 'category' => 'spaceship']);
            self::fail('expected a validation error');
        } catch (InformationException $e) {
            self::assertSame(Service::ERR_VALIDATION, $e->getCode());
        }
        self::assertSame([], $this->shopnex->shops);
        self::assertSame(0, (int) $this->db->fetchOne('SELECT COUNT(*) FROM sites_project'));
    }

    public function testAdminForcesEcommerceOffAndReleasesIt(): void
    {
        $p = $this->make(['kind' => 'store']);
        $off = $this->service->adminSetFeature($p['id'], 'ecommerce', false);
        self::assertFalse($off['features']['ecommerce']['enabled']);
        self::assertSame('platform', $off['features']['ecommerce']['source']);

        $back = $this->service->adminSetFeature($p['id'], 'ecommerce', null);
        self::assertTrue($back['features']['ecommerce']['enabled']);
        self::assertSame('category', $back['features']['ecommerce']['source']);
        self::assertSame(['feature' => 'ecommerce', 'enabled' => null], $this->shopnex->shops['shp_1']['feature_calls'][1]);
    }

    public function testUnknownFeatureIsRejected(): void
    {
        $p = $this->make(['kind' => 'store']);
        $this->expectException(InformationException::class);
        $this->service->adminSetFeature($p['id'], 'telepathy', true);
    }
}
