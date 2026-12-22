<?php

declare(strict_types=1);

/**
 * FOSSBilling Sites Module - Admin API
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

class Admin extends \FOSSBilling\Api\AbstractApi
{
    /** @param array<string, mixed> $data */
    public function project_list(array $data = []): array
    {
        return $this->sites()->adminList($data);
    }

    /** @param array<string, mixed> $data */
    public function project_get(array $data = []): array
    {
        return $this->sites()->adminGet((int) ($data['id'] ?? 0));
    }

    /** @param array<string, mixed> $data */
    public function project_suspend(array $data = []): array
    {
        $this->requirePermission('manage_projects');
        return $this->sites()->adminSuspend((int) ($data['id'] ?? 0));
    }

    /** @param array<string, mixed> $data */
    public function project_unsuspend(array $data = []): array
    {
        $this->requirePermission('manage_projects');
        return $this->sites()->adminUnsuspend((int) ($data['id'] ?? 0));
    }

    /** @param array<string, mixed> $data */
    public function project_features(array $data = []): array
    {
        return $this->sites()->adminFeatures((int) ($data['id'] ?? 0));
    }

    /** @param array<string, mixed> $data `enabled`: true, false, or null/absent to release the override */
    public function project_feature_set(array $data = []): array
    {
        $this->requirePermission('manage_projects');
        $enabled = $data['enabled'] ?? null;
        $enabled = $enabled === null || $enabled === '' ? null : filter_var($enabled, FILTER_VALIDATE_BOOLEAN);

        return $this->sites()->adminSetFeature((int) ($data['id'] ?? 0), (string) ($data['feature'] ?? ''), $enabled);
    }

    /** @param array<string, mixed> $data */
    public function project_extend_preview(array $data = []): array
    {
        $this->requirePermission('manage_projects');
        return $this->sites()->adminExtendPreview((int) ($data['id'] ?? 0), (int) ($data['hours'] ?? 0));
    }

    /** @param array<string, mixed> $data */
    public function settings_get(array $data = []): array
    {
        return $this->sites()->getPublicSettings();
    }

    /** @param array<string, mixed> $data */
    public function settings_save(array $data = []): bool
    {
        $this->requirePermission('manage_settings');
        return $this->sites()->saveSettings($data);
    }

    /** @param array<string, mixed> $data */
    public function test_connection(array $data = []): array
    {
        $this->requirePermission('manage_settings');
        return $this->sites()->testConnection();
    }

    /** @param array<string, mixed> $data */
    public function plan_products_create(array $data = []): array
    {
        $this->requirePermission('manage_settings');
        return $this->sites()->createPlanProducts();
    }

    /** @param array<string, mixed> $data */
    public function job_list(array $data = []): array
    {
        return $this->sites()->adminJobs((int) ($data['limit'] ?? 50));
    }

    /** @param array<string, mixed> $data */
    public function job_retry(array $data = []): array
    {
        $this->requirePermission('manage_projects');
        return $this->sites()->adminRetryJob((int) ($data['id'] ?? 0));
    }

    /**
     * Staff permission check (M1). FOSSBilling only checks that a staff member may open the module at all; the finer
     * keys from Service::getModulePermissions() are enforced here. Super admins (and cron) pass inside the Staff
     * service. Fails closed: when the Staff service cannot be reached the call is refused.
     */
    private function requirePermission(string $key): void
    {
        $staff = null;
        if ($this->di !== null && isset($this->di['mod_service'])) {
            try {
                $staff = $this->di['mod_service']('Staff');
            } catch (\Throwable) {
                $staff = null;
            }
        }
        if (!is_object($staff) || !method_exists($staff, 'checkPermissionsAndThrowException')) {
            throw new InformationException('You do not have permission to perform this action', [], 403);
        }
        $staff->checkPermissionsAndThrowException('sites', $key);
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

        throw new InformationException('Sites service is unavailable.', null, 500);
    }
}
