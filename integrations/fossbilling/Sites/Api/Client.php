<?php

declare(strict_types=1);

/**
 * FOSSBilling Sites Module - Client API
 *
 * Every call needs a logged-in client, re-checks the feature flag and loads projects by id AND session client id.
 * Contract: docs/softochain/contracts/sites-client-api.md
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

class Client extends \FOSSBilling\Api\AbstractApi
{
    /** @param array<string, mixed> $data */
    public function flag(array $data = []): array
    {
        return $this->sites()->clientFlag($this->requireClientId());
    }

    /** @param array<string, mixed> $data */
    public function get_list(array $data = []): array
    {
        $clientId = $this->requireClientId();
        $this->sites()->requireEnabledForClient($clientId);

        return $this->sites()->listForClient($clientId);
    }

    /** @param array<string, mixed> $data */
    public function get(array $data = []): array
    {
        $clientId = $this->requireClientId();
        $this->sites()->requireEnabledForClient($clientId);

        return $this->sites()->getForClient($clientId, $this->intParam($data, 'id'));
    }

    /** @param array<string, mixed> $data */
    public function plans(array $data = []): array
    {
        $this->sites()->requireEnabledForClient($this->requireClientId());

        return $this->sites()->plans();
    }

    /** @param array<string, mixed> $data */
    public function create_preview(array $data = []): array
    {
        return $this->sites()->createPreviewForClient($this->requireClientId(), $data);
    }

    /**
     * Takes back (once) the prompt parked on the public AI builder page before login.
     *
     * @param array<string, mixed> $data draft_token
     */
    public function draft_take(array $data = []): array
    {
        $draft = $this->sites()->takeDraft($this->requireClientId(), (string) ($data['draft_token'] ?? ''));

        return $draft ?? ['prompt' => null];
    }

    /** @param array<string, mixed> $data */
    public function sso_link(array $data = []): array
    {
        return $this->sites()->ssoLink(
            $this->requireClientId(),
            $this->intParam($data, 'id'),
            (string) ($data['target'] ?? 'builder')
        );
    }

    /** @param array<string, mixed> $data */
    public function domain_check(array $data = []): array
    {
        return $this->sites()->domainCheck($this->requireClientId(), (string) ($data['domain'] ?? ''));
    }

    /** @param array<string, mixed> $data */
    public function domain_attach(array $data = []): array
    {
        return $this->sites()->domainAttach($this->requireClientId(), $this->intParam($data, 'id'), (string) ($data['domain'] ?? ''));
    }

    /** @param array<string, mixed> $data */
    public function domain_status(array $data = []): array
    {
        return $this->sites()->domainStatus($this->requireClientId(), $this->intParam($data, 'id'));
    }

    /**
     * The AI site build status of a project (queued, running, succeeded, fallback, failed, none); poll while it is queued or running.
     *
     * @param array<string, mixed> $data
     */
    public function build_status(array $data = []): array
    {
        return $this->sites()->buildStatus($this->requireClientId(), $this->intParam($data, 'id'));
    }

    /**
     * Runs a failed AI site build again; answers with the new status.
     *
     * @param array<string, mixed> $data
     */
    public function build_retry(array $data = []): array
    {
        return $this->sites()->buildStatus($this->requireClientId(), $this->intParam($data, 'id'), true);
    }

    /** @param array<string, mixed> $data */
    public function usage(array $data = []): array
    {
        return $this->sites()->usage($this->requireClientId(), $this->intParam($data, 'id'));
    }

    /** @param array<string, mixed> $data */
    public function rename(array $data = []): array
    {
        return $this->sites()->rename($this->requireClientId(), $this->intParam($data, 'id'), (string) ($data['name'] ?? ''));
    }

    /** @param array<string, mixed> $data */
    public function domain_detach(array $data = []): array
    {
        return $this->sites()->domainDetach($this->requireClientId(), $this->intParam($data, 'id'));
    }

    /** @param array<string, mixed> $data */
    public function unpublish(array $data = []): array
    {
        return $this->sites()->unpublishSite($this->requireClientId(), $this->intParam($data, 'id'));
    }

    /** @param array<string, mixed> $data */
    public function publish(array $data = []): array
    {
        return $this->sites()->publishSite($this->requireClientId(), $this->intParam($data, 'id'));
    }

    /** @param array<string, mixed> $data */
    public function delete_site(array $data = []): array
    {
        return $this->sites()->deleteSite($this->requireClientId(), $this->intParam($data, 'id'));
    }

    /** @param array<string, mixed> $data */
    public function delete_preview(array $data = []): array
    {
        return $this->sites()->deletePreview($this->requireClientId(), $this->intParam($data, 'id'));
    }

    /** @param array<string, mixed> $data */
    public function claim(array $data = []): array
    {
        return $this->sites()->claim($this->requireClientId(), (string) ($data['claim_token'] ?? ''));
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

    /** @param array<string, mixed> $data */
    private function intParam(array $data, string $key): int
    {
        $v = $data[$key] ?? 0;
        if (!is_int($v) && !(is_string($v) && ctype_digit($v))) {
            throw new InformationException('Invalid request.', null, SitesService::ERR_VALIDATION);
        }

        return (int) $v;
    }

    private function requireClientId(): int
    {
        if ($this->di === null) {
            throw new InformationException('Client authentication is required.', null, 201);
        }
        if (isset($this->di['loggedin_client'])) {
            $c = $this->di['loggedin_client'];
            if (is_object($c) && isset($c->id) && (int) $c->id > 0) {
                return (int) $c->id;
            }
            if (is_object($c) && method_exists($c, 'getId') && (int) $c->getId() > 0) {
                return (int) $c->getId();
            }
        }
        $identity = method_exists($this, 'getIdentity') ? $this->getIdentity() : null;
        if (is_object($identity) && isset($identity->id) && (int) $identity->id > 0) {
            return (int) $identity->id;
        }

        throw new InformationException('Authentication Failed', null, 201);
    }
}
