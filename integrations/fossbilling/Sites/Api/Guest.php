<?php

declare(strict_types=1);

/**
 * FOSSBilling Sites Module - Guest API (public /build)
 *
 * create_preview needs the public-build flag, a Turnstile token and is limited per IP per day.
 *
 * @copyright SoftoChain (https://softochain.com)
 * @license   Apache-2.0
 */

namespace Box\Mod\Sites\Api;

use Box\Mod\Sites\Service as SitesService;
use FOSSBilling\InformationException;

if (!class_exists('\FOSSBilling\Api\AbstractApi') && class_exists('\Api_Abstract')) {
    class_alias('\Api_Abstract', '\FOSSBilling\Api\AbstractApi');
}

class Guest extends \FOSSBilling\Api\AbstractApi
{
    /** @param array<string, mixed> $data */
    public function flag(array $data = []): array
    {
        return ['public_build' => $this->sites()->isPublicBuildEnabled()];
    }

    /** @param array<string, mixed> $data */
    public function plans(array $data = []): array
    {
        $this->sites()->requirePublicBuild();

        return $this->sites()->plans();
    }

    /** @param array<string, mixed> $data */
    public function create_preview(array $data = []): array
    {
        return $this->sites()->createGuestPreview($this->getRequestIp(), $data);
    }

    /**
     * Public AI builder page: parks the visitor's prompt before they log in. Text only (no ShopNex, no AI), limited
     * per network per day, kept 24 hours. Answers a token the page hands to client/sites/draft_take after login.
     *
     * @param array<string, mixed> $data
     */
    public function draft_save(array $data = []): array
    {
        return $this->sites()->saveGuestDraft($this->getRequestIp(), $data);
    }

    private function sites(): SitesService
    {
        $service = $this->getService();
        if ($service instanceof SitesService) {
            return $service;
        }
        if ($this->di !== null && isset($this->di['mod_service'])) {
            $svc = $this->di['mod_service']('Sites');
            if ($svc instanceof SitesService) {
                return $svc;
            }
        }

        throw new InformationException('Sites is not available', null, SitesService::ERR_DISABLED);
    }

    private function getRequestIp(): string
    {
        if ($this->di !== null && isset($this->di['request']) && method_exists($this->di['request'], 'getClientIp')) {
            return (string) ($this->di['request']->getClientIp() ?? '');
        }

        return (string) ($_SERVER['REMOTE_ADDR'] ?? '');
    }
}
