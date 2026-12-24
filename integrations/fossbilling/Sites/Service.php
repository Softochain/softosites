<?php

declare(strict_types=1);

/**
 * FOSSBilling Sites Module - Service
 *
 * SoftoSites: AI website and store builder. Previews, paid plans, domains and single sign-on are provisioned on the
 * ShopNex platform through a signed API (docs/softochain/contracts/provisioning-api.md). FOSSBilling stays the source
 * of truth for ownership, orders and billing status. Additive only: own tables, no core or existing-module edits.
 *
 * @copyright SoftoChain (https://softochain.com)
 * @license   Apache-2.0
 */

namespace Box\Mod\Sites;

use Box\Mod\Sites\Db\DbalDb;
use Box\Mod\Sites\Db\DbInterface;
use Box\Mod\Sites\Shopnex\CurlHttpTransport;
use Box\Mod\Sites\Shopnex\HttpTransportInterface;
use Box\Mod\Sites\Shopnex\ShopnexClient;
use Box\Mod\Sites\Shopnex\ShopnexException;
use FOSSBilling\InformationException;
use FOSSBilling\InjectionAwareInterface;
use Pimple\Container;

require_once __DIR__ . '/Db/DbInterface.php';
require_once __DIR__ . '/Db/NamedParams.php';
require_once __DIR__ . '/Db/DbalDb.php';
require_once __DIR__ . '/Shopnex/HttpTransportInterface.php';
require_once __DIR__ . '/Shopnex/CurlHttpTransport.php';
require_once __DIR__ . '/Shopnex/ShopnexException.php';
require_once __DIR__ . '/Shopnex/ShopnexClient.php';

class Service implements InjectionAwareInterface
{
    public const string EXT = 'mod_sites';

    public const array KINDS = ['store', 'business', 'portfolio', 'wordpress'];

    /** What a site is for. ShopNex turns the ecommerce features on only for `ecommerce` (the owner or an admin can change that later) */
    public const array CATEGORIES = ['ecommerce', 'business', 'portfolio', 'blog', 'restaurant', 'education', 'nonprofit', 'other'];
    public const array PLANS = ['business', 'store', 'store_pro'];
    public const array LANGUAGES = ['bn', 'en'];
    public const array ROLLOUTS = ['allowlist', 'everyone'];

    public const int ERR_DISABLED = 7101;
    public const int ERR_NOT_FOUND = 7102;
    public const int ERR_UNAVAILABLE = 7103;
    public const int ERR_LIMIT = 7104;
    public const int ERR_VALIDATION = 7105;
    public const int ERR_STATE = 7106;
    public const int ERR_TURNSTILE = 7107;

    /** Current per-account cap on active AI websites (preview/activating/live/unpublished/suspended). Raise later as needed. */
    public const int MAX_PREVIEWS_PER_CLIENT = 1;
    public const int GUEST_PREVIEWS_PER_IP_PER_DAY = 3;
    /** L5: version of the module's tables (sites_meta.schema_version); upgradeSchema brings older installs up to it */
    public const int SCHEMA_VERSION = 2;
    /** M2: previews a logged-in client may create per UTC day, deleted ones included (stops create/delete churn) */
    public const int CLIENT_PREVIEWS_PER_DAY = 10;
    /** Public AI builder page: prompts a visitor may park before logging in (no AI runs until they do) */
    public const int GUEST_DRAFTS_PER_IP_PER_DAY = 20;
    public const int DRAFT_TTL_SECONDS = 86400;
    /** M7: an expired preview is hidden as deleted after this many days (ShopNex purges the shop after the same time) */
    public const int EXPIRED_PREVIEW_KEEP_DAYS = 14;
    /** M7: finished jobs (done, superseded) are kept this long; failed ones, which an admin may retry, 90 days */
    public const int JOB_KEEP_DAYS = 30;
    public const int FAILED_JOB_KEEP_DAYS = 90;
    /** M7: daily usage kept for the usage charts */
    public const int USAGE_KEEP_DAYS = 400;
    public const int DEFAULT_PREVIEW_HOURS = 24;
    public const int MAX_JOB_ATTEMPTS = 8;
    public const int JOB_BATCH = 20;
    public const int JOB_LEASE_SECONDS = 300;
    public const string TURNSTILE_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

    /** Minutes to wait before retry number N (1-based); the last value repeats. */
    private const array JOB_BACKOFF_MINUTES = [1, 5, 15, 60, 360];
    /** A lost create is reconciled only after this long: any request still in flight is over by then (M3) */
    public const int ORPHAN_GRACE_SECONDS = 600;

    private const string DOMAIN_REGEX = '/^(?=.{4,190}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$/';
    private const string SLUG_REGEX = '/^[a-z0-9](?:[a-z0-9-]{1,38})[a-z0-9]$/';

    protected ?Container $di = null;
    private ?DbInterface $db = null;
    private ?HttpTransportInterface $transport = null;

    /** @var (callable(): int)|null */
    private $clock = null;

    /** @var array<string, mixed>|null */
    private ?array $settingsCache = null;

    private bool $schemaChecked = false;

    /** Actions that set a site's state; a newer one makes older queued ones obsolete (H2) */
    private const STATE_ACTIONS = ['activate' => true, 'suspend' => true, 'unsuspend' => true, 'terminate' => true, 'restore' => true];

    public function setDi(Container $di): void
    {
        $this->di = $di;
    }

    public function getDi(): ?Container
    {
        return $this->di;
    }

    public function setDb(DbInterface $db): void
    {
        $this->db = $db;
    }

    public function setHttpTransport(HttpTransportInterface $transport): void
    {
        $this->transport = $transport;
    }

    /** @param callable(): int $clock unix seconds */
    public function setClock(callable $clock): void
    {
        $this->clock = $clock;
    }

    public function getModulePermissions(): array
    {
        // 'manage_settings' => [] is the FOSSBilling convention for the settings checkbox; the API checks both keys.
        return [
            'manage_projects' => [
                'type' => 'bool',
                'display_name' => 'Manage sites',
                'description' => 'Suspend, unsuspend, terminate and reconcile sites, change features, extend previews and retry sync jobs.',
            ],
            'manage_settings' => [],
        ];
    }

    // ---------------------------------------------------------------------
    // Lifecycle
    // ---------------------------------------------------------------------

    public function install(): bool
    {
        $this->ensureTables();

        return true;
    }

    public function uninstall(): bool
    {
        // Tables are kept on purpose: they hold customers' projects and the retry queue.
        return true;
    }

    public function ensureTables(): void
    {
        $db = $this->db();
        if ($db->isSqlite()) {
            $statements = [
                'CREATE TABLE IF NOT EXISTS sites_project (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    client_id INTEGER DEFAULT NULL,
                    project_no INTEGER NOT NULL UNIQUE,
                    kind TEXT NOT NULL,
                    name TEXT NOT NULL DEFAULT \'\',
                    prompt TEXT DEFAULT NULL,
                    language TEXT NOT NULL DEFAULT \'bn\',
                    shopnex_shop_id TEXT DEFAULT NULL,
                    slug TEXT DEFAULT NULL,
                    status TEXT NOT NULL DEFAULT \'preview\',
                    preview_expires_at TEXT DEFAULT NULL,
                    order_id INTEGER DEFAULT NULL,
                    plan TEXT DEFAULT NULL,
                    domain TEXT DEFAULT NULL,
                    domain_status TEXT NOT NULL DEFAULT \'none\',
                    preview_url TEXT DEFAULT NULL,
                    live_url TEXT DEFAULT NULL,
                    thumbnail_url TEXT DEFAULT NULL,
                    claim_token_hash TEXT DEFAULT NULL,
                    created_ip_hash TEXT DEFAULT NULL,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                )',
                'CREATE INDEX IF NOT EXISTS idx_sites_project_client ON sites_project (client_id, status)',
                'CREATE INDEX IF NOT EXISTS idx_sites_project_expiry ON sites_project (status, preview_expires_at)',
                'CREATE INDEX IF NOT EXISTS idx_sites_project_order ON sites_project (order_id)',
                'CREATE INDEX IF NOT EXISTS idx_sites_project_claim ON sites_project (claim_token_hash)',
                'CREATE INDEX IF NOT EXISTS idx_sites_project_ip ON sites_project (created_ip_hash, created_at)',
                'CREATE TABLE IF NOT EXISTS sites_usage (
                    project_id INTEGER NOT NULL,
                    day TEXT NOT NULL,
                    ai_builds INTEGER NOT NULL DEFAULT 0,
                    ai_edits INTEGER NOT NULL DEFAULT 0,
                    PRIMARY KEY (project_id, day)
                )',
                'CREATE TABLE IF NOT EXISTS sites_job (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    project_id INTEGER NOT NULL,
                    action TEXT NOT NULL,
                    payload TEXT DEFAULT NULL,
                    status TEXT NOT NULL DEFAULT \'pending\',
                    attempts INTEGER NOT NULL DEFAULT 0,
                    last_error TEXT DEFAULT NULL,
                    next_attempt_at TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                )',
                'CREATE INDEX IF NOT EXISTS idx_sites_job_due ON sites_job (status, next_attempt_at)',
            ];
        } else {
            $statements = [
                'CREATE TABLE IF NOT EXISTS sites_project (
                    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
                    client_id BIGINT DEFAULT NULL,
                    project_no INT UNSIGNED NOT NULL,
                    kind VARCHAR(16) NOT NULL,
                    name VARCHAR(120) NOT NULL DEFAULT \'\',
                    prompt TEXT DEFAULT NULL,
                    language VARCHAR(2) NOT NULL DEFAULT \'bn\',
                    shopnex_shop_id VARCHAR(64) DEFAULT NULL,
                    slug VARCHAR(64) DEFAULT NULL,
                    status VARCHAR(16) NOT NULL DEFAULT \'preview\',
                    preview_expires_at DATETIME DEFAULT NULL,
                    order_id BIGINT DEFAULT NULL,
                    plan VARCHAR(16) DEFAULT NULL,
                    domain VARCHAR(190) DEFAULT NULL,
                    domain_status VARCHAR(16) NOT NULL DEFAULT \'none\',
                    preview_url VARCHAR(255) DEFAULT NULL,
                    live_url VARCHAR(255) DEFAULT NULL,
                    thumbnail_url VARCHAR(255) DEFAULT NULL,
                    claim_token_hash CHAR(64) DEFAULT NULL,
                    created_ip_hash CHAR(64) DEFAULT NULL,
                    created_at DATETIME NOT NULL,
                    updated_at DATETIME NOT NULL,
                    PRIMARY KEY (id),
                    UNIQUE KEY uq_sites_project_no (project_no),
                    KEY idx_sites_project_client (client_id, status),
                    KEY idx_sites_project_expiry (status, preview_expires_at),
                    KEY idx_sites_project_order (order_id),
                    KEY idx_sites_project_claim (claim_token_hash),
                    KEY idx_sites_project_ip (created_ip_hash, created_at)
                ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci',
                'CREATE TABLE IF NOT EXISTS sites_usage (
                    project_id BIGINT UNSIGNED NOT NULL,
                    day DATE NOT NULL,
                    ai_builds INT UNSIGNED NOT NULL DEFAULT 0,
                    ai_edits INT UNSIGNED NOT NULL DEFAULT 0,
                    PRIMARY KEY (project_id, day)
                ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci',
                'CREATE TABLE IF NOT EXISTS sites_job (
                    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
                    project_id BIGINT UNSIGNED NOT NULL,
                    action VARCHAR(24) NOT NULL,
                    payload TEXT DEFAULT NULL,
                    status VARCHAR(12) NOT NULL DEFAULT \'pending\',
                    attempts INT UNSIGNED NOT NULL DEFAULT 0,
                    last_error VARCHAR(255) DEFAULT NULL,
                    next_attempt_at DATETIME NOT NULL,
                    created_at DATETIME NOT NULL,
                    updated_at DATETIME NOT NULL,
                    PRIMARY KEY (id),
                    KEY idx_sites_job_due (status, next_attempt_at)
                ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci',
            ];
        }

        foreach ($statements as $sql) {
            $db->execute($sql);
        }
        $this->upgradeSchema();
    }

    /** FOSSBilling calls this when the module is updated */
    public function update(): bool
    {
        $this->ensureTables();

        return true;
    }

    /**
     * Brings an older install's tables up to SCHEMA_VERSION (L5). Every step is idempotent (columns are probed, indexes
     * created only when missing), so this is safe to run on every install, update and (once per process) cron run; once
     * the version is current it is one small query.
     */
    public function upgradeSchema(): void
    {
        $db = $this->db();
        $sqlite = $db->isSqlite();
        // L5: the schema version, so a current install skips every probe below
        $db->execute($sqlite
            ? 'CREATE TABLE IF NOT EXISTS sites_meta (name TEXT PRIMARY KEY, value TEXT NOT NULL)'
            : 'CREATE TABLE IF NOT EXISTS sites_meta (name VARCHAR(64) NOT NULL, value VARCHAR(255) NOT NULL, PRIMARY KEY (name)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci');
        if ($this->schemaVersion() >= self::SCHEMA_VERSION) {
            return;
        }

        // Version 1: columns added after the first release (H1-H3) and the M2 rate counters
        $columns = [
            ['sites_project', 'sync_seq', $sqlite ? 'INTEGER NOT NULL DEFAULT 0' : 'INT UNSIGNED NOT NULL DEFAULT 0'],
            ['sites_project', 'sync_error', $sqlite ? 'TEXT DEFAULT NULL' : 'VARCHAR(255) DEFAULT NULL'],
            ['sites_job', 'seq', $sqlite ? 'INTEGER NOT NULL DEFAULT 0' : 'INT UNSIGNED NOT NULL DEFAULT 0'],
            ['sites_job', 'idem_key', $sqlite ? 'TEXT DEFAULT NULL' : 'VARCHAR(200) DEFAULT NULL'],
        ];
        foreach ($columns as [$table, $column, $type]) {
            try {
                $db->fetchOne('SELECT ' . $column . ' FROM ' . $table . ' LIMIT 1');
            } catch (\Throwable) {
                $db->execute('ALTER TABLE ' . $table . ' ADD COLUMN ' . $column . ' ' . $type);
            }
        }
        // M2: preview creation counters (one row per bucket and UTC day), taken atomically
        $db->execute($sqlite
            ? 'CREATE TABLE IF NOT EXISTS sites_rate (bucket TEXT NOT NULL, period TEXT NOT NULL, hits INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (bucket, period))'
            : 'CREATE TABLE IF NOT EXISTS sites_rate (bucket VARCHAR(100) NOT NULL, period VARCHAR(10) NOT NULL, hits INT UNSIGNED NOT NULL DEFAULT 0, PRIMARY KEY (bucket, period)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci');

        // Version 2 (L5): what the code assumed but the database did not enforce. One ShopNex shop, one order and one
        // live domain per project; a deleted project frees its domain. Rows that already break a rule are left alone:
        // the step is logged and retried on the next run, and the version stays until it succeeds.
        $ok = true;
        $steps = $sqlite
            ? [
                'uq_sites_project_shop' => 'CREATE UNIQUE INDEX IF NOT EXISTS uq_sites_project_shop ON sites_project (shopnex_shop_id)',
                'uq_sites_project_order_id' => 'CREATE UNIQUE INDEX IF NOT EXISTS uq_sites_project_order_id ON sites_project (order_id)',
                'uq_sites_project_domain' => "CREATE UNIQUE INDEX IF NOT EXISTS uq_sites_project_domain ON sites_project (domain) WHERE status <> 'deleted' AND domain IS NOT NULL",
                'idx_sites_job_cleanup' => 'CREATE INDEX IF NOT EXISTS idx_sites_job_cleanup ON sites_job (status, updated_at)',
            ]
            : [
                'uq_sites_project_shop' => 'ALTER TABLE sites_project ADD UNIQUE KEY uq_sites_project_shop (shopnex_shop_id)',
                'uq_sites_project_order_id' => 'ALTER TABLE sites_project ADD UNIQUE KEY uq_sites_project_order_id (order_id)',
                // MySQL/MariaDB have no partial index: a stored column holds the domain only while the project is not deleted
                'uq_sites_project_domain' => "ALTER TABLE sites_project ADD COLUMN domain_live VARCHAR(190) GENERATED ALWAYS AS (CASE WHEN status <> 'deleted' THEN domain END) STORED, ADD UNIQUE KEY uq_sites_project_domain (domain_live)",
                'idx_sites_job_cleanup' => 'ALTER TABLE sites_job ADD KEY idx_sites_job_cleanup (status, updated_at)',
            ];
        foreach ($steps as $name => $sql) {
            if (!$sqlite && $this->mysqlIndexExists($name)) {
                continue;
            }
            try {
                $db->execute($sql);
            } catch (\Throwable $e) {
                $ok = false;
                self::log($this->di, 'Sites schema: ' . $name . ' could not be added (existing rows break it?): ' . $e->getMessage());
            }
        }
        if ($ok) {
            $db->execute(
                ($sqlite ? 'INSERT OR REPLACE' : 'REPLACE') . " INTO sites_meta (name, value) VALUES ('schema_version', :v)",
                ['v' => (string) self::SCHEMA_VERSION]
            );
        }
    }

    public function schemaVersion(): int
    {
        try {
            return (int) $this->db()->fetchOne("SELECT value FROM sites_meta WHERE name = 'schema_version'");
        } catch (\Throwable) {
            return 0;
        }
    }

    private function mysqlIndexExists(string $name): bool
    {
        $table = $name === 'idx_sites_job_cleanup' ? 'sites_job' : 'sites_project';

        return (int) $this->db()->fetchOne(
            'SELECT COUNT(*) FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = :t AND index_name = :i',
            ['t' => $table, 'i' => $name]
        ) > 0;
    }

    /**
     * M2: take one unit of a per-day quota. The conditional UPDATE is atomic, so parallel requests cannot pass a
     * check-then-insert race, and every attempt counts whether or not provisioning succeeds.
     */
    private function takeQuota(string $bucket, int $cap): bool
    {
        $db = $this->db();
        $period = gmdate('Y-m-d', $this->now());
        $db->execute(
            ($db->isSqlite() ? 'INSERT OR IGNORE' : 'INSERT IGNORE') . ' INTO sites_rate (bucket, period, hits) VALUES (:b, :p, 0)',
            ['b' => $bucket, 'p' => $period]
        );

        return $db->execute(
            'UPDATE sites_rate SET hits = hits + 1 WHERE bucket = :b AND period = :p AND hits < :cap',
            ['b' => $bucket, 'p' => $period, 'cap' => $cap]
        ) === 1;
    }

    private function releaseQuota(string $bucket): void
    {
        $this->db()->execute(
            'UPDATE sites_rate SET hits = hits - 1 WHERE bucket = :b AND period = :p AND hits > 0',
            ['b' => $bucket, 'p' => gmdate('Y-m-d', $this->now())]
        );
    }

    /**
     * M2: the network a guest limit applies to. IPv4 is one address; IPv6 is its /64 (one customer line usually owns a
     * whole /64, so per-address limits are trivially bypassed); an IPv4-mapped IPv6 address counts as the IPv4 one.
     * The hash for IPv4 is unchanged from before, so stored hashes stay comparable.
     */
    public static function guestIpHash(string $ip): string
    {
        $ip = trim($ip);
        $bin = @inet_pton($ip);
        if ($bin !== false && strlen($bin) === 16) {
            if (str_starts_with($bin, str_repeat("\0", 10) . "\xff\xff")) {
                $ip = (string) inet_ntop(substr($bin, 12));
            } else {
                $ip = bin2hex(substr($bin, 0, 8)) . '::/64';
            }
        }

        return hash('sha256', 'sites-ip|' . $ip);
    }

    // ---------------------------------------------------------------------
    // Settings and feature flag
    // ---------------------------------------------------------------------

    /**
     * Normalized settings. The secrets are returned here for server-side use only; never pass this array to a client.
     *
     * @return array<string, mixed>
     */
    public function getSettings(): array
    {
        if ($this->settingsCache !== null) {
            return $this->settingsCache;
        }

        $raw = [];
        if ($this->di !== null && isset($this->di['mod_service'])) {
            try {
                $ext = $this->di['mod_service']('Extension');
                if (is_object($ext) && method_exists($ext, 'getConfig')) {
                    $loaded = $ext->getConfig(self::EXT);
                    $raw = is_array($loaded) ? $loaded : [];
                }
            } catch (\Throwable $e) {
                self::log($this->di, 'Sites settings could not be read: ' . $e->getMessage());
            }
        }

        $allowlist = [];
        $listRaw = $raw['allowlist'] ?? [];
        if (is_string($listRaw)) {
            $listRaw = preg_split('/[\s,;]+/', $listRaw) ?: [];
        }
        if (is_array($listRaw)) {
            foreach ($listRaw as $id) {
                if (is_int($id) || (is_string($id) && ctype_digit(trim($id)))) {
                    $n = (int) $id;
                    if ($n > 0) {
                        $allowlist[$n] = $n;
                    }
                }
            }
        }

        $rollout = (string) ($raw['rollout'] ?? 'allowlist');
        $hours = (int) ($raw['preview_hours'] ?? self::DEFAULT_PREVIEW_HOURS);

        $this->settingsCache = [
            'enabled' => !empty($raw['enabled']),
            'public_build' => !empty($raw['public_build']),
            'rollout' => in_array($rollout, self::ROLLOUTS, true) ? $rollout : 'allowlist',
            'allowlist' => array_values($allowlist),
            'shopnex_url' => trim((string) ($raw['shopnex_url'] ?? '')),
            'shopnex_secret' => (string) ($raw['shopnex_secret'] ?? ''),
            'allow_http' => !empty($raw['allow_http']),
            'turnstile_sitekey' => trim((string) ($raw['turnstile_sitekey'] ?? '')),
            'turnstile_secret' => (string) ($raw['turnstile_secret'] ?? ''),
            'preview_hours' => max(1, min(336, $hours > 0 ? $hours : self::DEFAULT_PREVIEW_HOURS)),
            'new_until' => $this->validDate((string) ($raw['new_until'] ?? '')),
        ];

        return $this->settingsCache;
    }

    /** Settings that are safe to show in the admin UI: secrets are reported as set / not set only. @return array<string, mixed> */
    public function getPublicSettings(): array
    {
        $s = $this->getSettings();

        return [
            'enabled' => $s['enabled'],
            'public_build' => $s['public_build'],
            'rollout' => $s['rollout'],
            'allowlist' => $s['allowlist'],
            'shopnex_url' => $s['shopnex_url'],
            'shopnex_secret_set' => $s['shopnex_secret'] !== '',
            'allow_http' => $s['allow_http'],
            'turnstile_sitekey' => $s['turnstile_sitekey'],
            'turnstile_secret_set' => $s['turnstile_secret'] !== '',
            'preview_hours' => $s['preview_hours'],
            'new_until' => $s['new_until'],
            'configured' => $this->isConfigured(),
        ];
    }

    /**
     * @param array<string, mixed> $data
     */
    public function saveSettings(array $data): bool
    {
        if ($this->di === null || !isset($this->di['mod_service'])) {
            throw new InformationException('Extension service is unavailable.', null, 500);
        }
        $current = $this->getSettings();

        $url = array_key_exists('shopnex_url', $data) ? trim((string) $data['shopnex_url']) : $current['shopnex_url'];
        $allowHttp = array_key_exists('allow_http', $data) ? $this->toBool($data['allow_http']) : $current['allow_http'];
        if ($url !== '') {
            $this->assertShopnexUrl($url, $allowHttp);
        }

        $secret = $current['shopnex_secret'];
        if (isset($data['shopnex_secret']) && trim((string) $data['shopnex_secret']) !== '') {
            $secret = trim((string) $data['shopnex_secret']);
            if (strlen($secret) < 24) {
                throw new InformationException('The shared secret must be at least 24 characters.', null, self::ERR_VALIDATION);
            }
        }
        $turnstileSecret = $current['turnstile_secret'];
        if (isset($data['turnstile_secret']) && trim((string) $data['turnstile_secret']) !== '') {
            $turnstileSecret = trim((string) $data['turnstile_secret']);
        }

        $rollout = array_key_exists('rollout', $data) ? (string) $data['rollout'] : $current['rollout'];
        if (!in_array($rollout, self::ROLLOUTS, true)) {
            throw new InformationException('Rollout must be allowlist or everyone.', null, self::ERR_VALIDATION);
        }

        $allowlist = $current['allowlist'];
        if (array_key_exists('allowlist', $data)) {
            $allowlist = $this->parseIdList($data['allowlist']);
        }

        $hours = array_key_exists('preview_hours', $data) ? (int) $data['preview_hours'] : $current['preview_hours'];
        if ($hours < 1 || $hours > 336) {
            throw new InformationException('Preview hours must be between 1 and 336.', null, self::ERR_VALIDATION);
        }

        $newUntil = array_key_exists('new_until', $data) ? trim((string) $data['new_until']) : (string) ($current['new_until'] ?? '');
        if ($newUntil !== '' && $this->validDate($newUntil) === null) {
            throw new InformationException('New badge date must look like 2027-01-31.', null, self::ERR_VALIDATION);
        }

        $enabled = array_key_exists('enabled', $data) ? $this->toBool($data['enabled']) : $current['enabled'];
        if ($enabled && ($url === '' || $secret === '')) {
            throw new InformationException('Set the ShopNex URL and shared secret before turning Sites on.', null, self::ERR_VALIDATION);
        }

        $extService = $this->di['mod_service']('Extension');
        $extService->setConfig([
            'ext' => self::EXT,
            'enabled' => $enabled,
            'public_build' => array_key_exists('public_build', $data) ? $this->toBool($data['public_build']) : $current['public_build'],
            'rollout' => $rollout,
            'allowlist' => $allowlist,
            'shopnex_url' => $url,
            'shopnex_secret' => $secret,
            'allow_http' => $allowHttp,
            'turnstile_sitekey' => array_key_exists('turnstile_sitekey', $data) ? trim((string) $data['turnstile_sitekey']) : $current['turnstile_sitekey'],
            'turnstile_secret' => $turnstileSecret,
            'preview_hours' => $hours,
            'new_until' => $newUntil,
        ]);
        $this->settingsCache = null;

        return true;
    }

    public function isConfigured(): bool
    {
        $s = $this->getSettings();

        return $s['shopnex_url'] !== '' && $s['shopnex_secret'] !== '';
    }

    /** The global switch, ignoring who is asking. */
    public function isEnabled(): bool
    {
        $s = $this->getSettings();

        return $s['enabled'] === true && $this->isConfigured();
    }

    public function isEnabledForClient(int $clientId): bool
    {
        if ($clientId <= 0 || !$this->isEnabled()) {
            return false;
        }
        $s = $this->getSettings();
        if ($s['rollout'] === 'everyone') {
            return true;
        }

        return in_array($clientId, $s['allowlist'], true);
    }

    public function isPublicBuildEnabled(): bool
    {
        return $this->isEnabled() && $this->getSettings()['public_build'] === true;
    }

    public function requireEnabledForClient(int $clientId): void
    {
        if (!$this->isEnabledForClient($clientId)) {
            throw new InformationException('Sites is not available', null, self::ERR_DISABLED);
        }
    }

    public function requirePublicBuild(): void
    {
        if (!$this->isPublicBuildEnabled()) {
            throw new InformationException('Sites is not available', null, self::ERR_DISABLED);
        }
    }

    /** @return array{enabled: bool, new_until: ?string} */
    public function clientFlag(int $clientId): array
    {
        $enabled = $this->isEnabledForClient($clientId);

        return ['enabled' => $enabled, 'new_until' => $enabled ? $this->getSettings()['new_until'] : null];
    }

    // ---------------------------------------------------------------------
    // Client / guest operations
    // ---------------------------------------------------------------------

    /** @return array<string, mixed> */
    public function listForClient(int $clientId): array
    {
        $this->requireEnabledForClient($clientId);
        $rows = $this->db()->fetchAll(
            "SELECT * FROM sites_project WHERE client_id = :cid AND status <> 'deleted' ORDER BY id DESC",
            ['cid' => $clientId]
        );

        return ['list' => array_map(fn (array $r): array => $this->toApi($r), $rows)];
    }

    /** @return array<string, mixed> */
    public function getForClient(int $clientId, int $id): array
    {
        $this->requireEnabledForClient($clientId);
        return $this->toApi($this->requireOwnedRow($clientId, $id));
    }

    /**
     * @param array<string, mixed> $data
     * @return array<string, mixed>
     */
    public function createPreviewForClient(int $clientId, array $data): array
    {
        $this->requireEnabledForClient($clientId);
        $input = $this->validateCreateInput($data, false);

        $active = (int) $this->db()->fetchOne(
            "SELECT COUNT(*) FROM sites_project WHERE client_id = :cid AND status IN ('preview', 'activating', 'live', 'unpublished', 'suspended')",
            ['cid' => $clientId]
        );
        if ($active >= self::MAX_PREVIEWS_PER_CLIENT) {
            throw new InformationException('You can create 1 AI website per account for now. Delete your existing site to create a new one.', null, self::ERR_LIMIT);
        }
        $bucket = 'client:' . $clientId;
        if (!$this->takeQuota($bucket, self::CLIENT_PREVIEWS_PER_DAY)) {
            throw new InformationException('You have created many previews today. Please try again tomorrow.', null, self::ERR_LIMIT);
        }

        $owner = $this->ownerForClient($clientId);
        try {
            $row = $this->provisionPreview($input, $clientId, $owner, null, null);
        } catch (\Throwable $e) {
            // A failure on our side should not use up a paying customer's daily allowance
            $this->releaseQuota($bucket);
            throw $e;
        }

        return $this->toApi($row);
    }

    /**
     * @param array<string, mixed> $data
     * @return array{project_no: int, preview_url: ?string, hours_left: ?int, claim_token: string}
     */
    public function createGuestPreview(string $ip, array $data): array
    {
        $this->requirePublicBuild();
        $input = $this->validateCreateInput($data, true);

        if (!$this->verifyTurnstile((string) ($data['turnstile_token'] ?? ''), $ip)) {
            throw new InformationException('Human check failed. Please try again.', null, self::ERR_TURNSTILE);
        }

        // M2: counted atomically per UTC day, per IPv4 address or IPv6 /64, failed attempts included
        $ipHash = self::guestIpHash($ip);
        if (!$this->takeQuota('guest:' . $ipHash, self::GUEST_PREVIEWS_PER_IP_PER_DAY)) {
            throw new InformationException('Too many previews today. Please try again tomorrow or log in.', null, self::ERR_LIMIT);
        }

        $claimToken = bin2hex(random_bytes(24));
        $row = $this->provisionPreview($input, null, null, hash('sha256', $claimToken), $ipHash);

        $api = $this->toApi($row);

        return [
            'project_no' => (int) $row['project_no'],
            'preview_url' => $api['preview_url'],
            'hours_left' => $api['hours_left'],
            'claim_token' => $claimToken,
        ];
    }

    /** @return array<string, mixed> */
    public function claim(int $clientId, string $claimToken): array
    {
        $this->requireEnabledForClient($clientId);
        if (!preg_match('/^[a-f0-9]{48}$/', $claimToken)) {
            throw new InformationException('This preview can no longer be claimed.', null, self::ERR_NOT_FOUND);
        }
        $row = $this->db()->fetchRow(
            "SELECT * FROM sites_project WHERE claim_token_hash = :h AND client_id IS NULL AND status = 'preview' LIMIT 1",
            ['h' => hash('sha256', $claimToken)]
        );
        if ($row === null || $this->effectiveStatus($row) !== 'preview' || (string) ($row['shopnex_shop_id'] ?? '') === '') {
            throw new InformationException('This preview can no longer be claimed.', null, self::ERR_NOT_FOUND);
        }

        $owner = $this->ownerForClient($clientId);
        try {
            $this->shopnex()->claim((string) $row['shopnex_shop_id'], $owner, 'claim-' . $row['id']);
        } catch (ShopnexException $e) {
            throw $this->customerError($e);
        }

        $this->db()->execute(
            'UPDATE sites_project SET client_id = :cid, claim_token_hash = NULL, updated_at = :now WHERE id = :id AND client_id IS NULL',
            ['cid' => $clientId, 'now' => $this->utc(), 'id' => $row['id']]
        );

        return $this->toApi($this->requireOwnedRow($clientId, (int) $row['id']));
    }

    // ── Prompt drafts (public AI builder page) ───────────────────────────────────────────────────────────────────
    // A visitor types a prompt on the public page; submitting it before logging in parks it here and in the browser,
    // then sends them to log in or sign up. After that the page takes the draft back and creates the preview. Nothing
    // here calls ShopNex or the AI: a draft is only text, rate-limited per network, and expires after a day.

    private function ensureDraftTable(): void
    {
        $db = $this->db();
        $db->execute($db->isSqlite()
            ? 'CREATE TABLE IF NOT EXISTS sites_prompt_draft (token_hash TEXT PRIMARY KEY, prompt TEXT NOT NULL, kind TEXT NOT NULL, language TEXT NOT NULL, ip_hash TEXT NOT NULL, expires_at INTEGER NOT NULL)'
            : 'CREATE TABLE IF NOT EXISTS sites_prompt_draft (token_hash CHAR(64) NOT NULL, prompt TEXT NOT NULL, kind VARCHAR(20) NOT NULL, language VARCHAR(5) NOT NULL, ip_hash CHAR(64) NOT NULL, expires_at INT UNSIGNED NOT NULL, PRIMARY KEY (token_hash), KEY idx_sites_prompt_draft_exp (expires_at)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci');
    }

    /**
     * @param array<string, mixed> $data prompt, kind (optional), language (optional)
     * @return array{draft_token: string, expires_in: int}
     */
    public function saveGuestDraft(string $ip, array $data): array
    {
        $prompt = trim((string) ($data['prompt'] ?? ''));
        $len = mb_strlen($prompt);
        if ($len < 3 || $len > 2000) {
            throw new InformationException('Describe your business in 3 to 2000 characters.', null, self::ERR_VALIDATION);
        }
        $kind = strtolower(trim((string) ($data['kind'] ?? 'store')));
        if (!in_array($kind, self::KINDS, true)) {
            $kind = 'store';
        }
        $language = strtolower(trim((string) ($data['language'] ?? 'bn')));
        if (!in_array($language, self::LANGUAGES, true)) {
            $language = 'bn';
        }
        $ipHash = self::guestIpHash($ip);
        if (!$this->takeQuota('draft:' . $ipHash, self::GUEST_DRAFTS_PER_IP_PER_DAY)) {
            throw new InformationException('Too many tries today. Please log in to continue.', null, self::ERR_LIMIT);
        }
        $this->ensureDraftTable();
        $now = $this->now();
        $this->db()->execute('DELETE FROM sites_prompt_draft WHERE expires_at < :now', ['now' => $now]);
        $token = bin2hex(random_bytes(24));
        $this->db()->execute(
            'INSERT INTO sites_prompt_draft (token_hash, prompt, kind, language, ip_hash, expires_at) VALUES (:t, :p, :k, :l, :ip, :e)',
            ['t' => hash('sha256', $token), 'p' => $prompt, 'k' => $kind, 'l' => $language, 'ip' => $ipHash, 'e' => $now + self::DRAFT_TTL_SECONDS]
        );

        return ['draft_token' => $token, 'expires_in' => self::DRAFT_TTL_SECONDS];
    }

    /**
     * A signed-in client takes their parked prompt back (once). Null when it expired or was taken already.
     *
     * @return array{prompt: string, kind: string, language: string}|null
     */
    public function takeDraft(int $clientId, string $token): ?array
    {
        $this->requireEnabledForClient($clientId);
        if (!preg_match('/^[0-9a-f]{48}$/', $token)) {
            return null;
        }
        $this->ensureDraftTable();
        $hash = hash('sha256', $token);
        $row = $this->db()->fetchRow(
            'SELECT prompt, kind, language FROM sites_prompt_draft WHERE token_hash = :t AND expires_at >= :now',
            ['t' => $hash, 'now' => $this->now()]
        );
        $this->db()->execute('DELETE FROM sites_prompt_draft WHERE token_hash = :t', ['t' => $hash]);
        if (!$row) {
            return null;
        }

        return ['prompt' => (string) $row['prompt'], 'kind' => (string) $row['kind'], 'language' => (string) $row['language']];
    }

    /** @return array{url: string, expires_in: int} */
    public function ssoLink(int $clientId, int $id, string $target): array
    {
        $this->requireEnabledForClient($clientId);
        if (!in_array($target, ['builder', 'admin', 'ai'], true)) {
            throw new InformationException('Unknown target.', null, self::ERR_VALIDATION);
        }
        $row = $this->requireOwnedRow($clientId, $id);
        $status = $this->effectiveStatus($row);
        if (!in_array($status, ['preview', 'activating', 'live'], true) || (string) ($row['shopnex_shop_id'] ?? '') === '') {
            throw new InformationException('This site cannot be opened right now.', null, self::ERR_STATE);
        }

        $owner = $this->ownerForClient($clientId);
        // builder: the theme editor (Online store); ai: the AI chat builder ("Build with AI"); admin: the dashboard.
        // /builder/<slug> is not a route in the admin app.
        $next = match ($target) {
            'admin' => '/admin',
            'ai' => '/admin/builder',
            default => '/admin/online-store',
        };

        $client = $this->shopnex();
        $token = $client->ssoToken([
            'shop_id' => (string) $row['shopnex_shop_id'],
            'ref' => $owner['ref'],
            'email' => $owner['email'],
            'name' => $owner['name'],
            'role' => 'owner',
        ]);

        return ['url' => $client->ssoUrl($token, $next), 'expires_in' => ShopnexClient::SSO_TTL_SECONDS];
    }

    /**
     * @return array{domain: string, own: bool, registered: bool, available: bool, price: ?float}
     */
    public function domainCheck(int $clientId, string $domain): array
    {
        $this->requireEnabledForClient($clientId);
        $domain = $this->validateDomain($domain);
        [$sld, $tld] = explode('.', $domain, 2);

        $available = false;
        $price = null;
        if ($this->di !== null && isset($this->di['api_guest'])) {
            try {
                $guest = $this->di['api_guest'];
                $available = (bool) $guest->servicedomain_check(['sld' => $sld, 'tld' => '.' . $tld]);
                if ($available) {
                    foreach ((array) $guest->servicedomain_tlds([]) as $t) {
                        if (is_array($t) && ltrim((string) ($t['tld'] ?? ''), '.') === $tld && isset($t['price_registration'])) {
                            $price = (float) $t['price_registration'];
                            break;
                        }
                    }
                }
            } catch (\Throwable $e) {
                self::log($this->di, 'Sites domain_check failed for ' . $domain . ': ' . $e->getMessage());
                throw new InformationException('Domain check is unavailable right now. Try again in a minute.', null, self::ERR_UNAVAILABLE);
            }
        }

        return [
            'domain' => $domain,
            'own' => !$available,
            'registered' => !$available,
            'available' => $available,
            'price' => $price,
        ];
    }

    /**
     * @return array{domain: string, status: string, records: list<array<string, string>>}
     */
    public function domainAttach(int $clientId, int $id, string $domain): array
    {
        $this->requireEnabledForClient($clientId);
        $row = $this->requireOwnedRow($clientId, $id);
        $domain = $this->validateDomain($domain);
        if (!in_array($this->effectiveStatus($row), ['live', 'unpublished'], true) || (string) ($row['shopnex_shop_id'] ?? '') === '') {
            throw new InformationException('Go live with a plan before connecting a domain.', null, self::ERR_STATE);
        }
        $taken = $this->db()->fetchOne(
            "SELECT COUNT(*) FROM sites_project WHERE domain = :d AND id <> :id AND status <> 'deleted'",
            ['d' => $domain, 'id' => $id]
        );
        if ((int) $taken > 0) {
            throw new InformationException('This domain is already connected to another site.', null, self::ERR_STATE);
        }

        try {
            $res = $this->shopnex()->addDomain((string) $row['shopnex_shop_id'], $domain, 'domain-' . $id . '-' . bin2hex(random_bytes(4)));
        } catch (ShopnexException $e) {
            throw $this->customerError($e);
        }

        $status = $this->normalizeDomainStatus((string) ($res['status'] ?? 'pending'));
        try {
            $this->db()->execute(
                'UPDATE sites_project SET domain = :d, domain_status = :s, updated_at = :now WHERE id = :id',
                ['d' => $domain, 's' => $status, 'now' => $this->utc(), 'id' => $id]
            );
        } catch (\Throwable $e) {
            if (!self::isDuplicateKey($e)) {
                throw $e;
            }
            // L5: another site took the domain between the check above and this write; undo it on ShopNex too
            try {
                $this->shopnex()->removeDomain((string) $row['shopnex_shop_id'], $domain, 'domain-undo-' . $id . '-' . bin2hex(random_bytes(4)));
            } catch (\Throwable) {
            }
            throw new InformationException('This domain is already connected to another site.', null, self::ERR_STATE);
        }

        return ['domain' => $domain, 'status' => $status, 'records' => $this->normalizeRecords($res['records'] ?? [])];
    }

    /**
     * @return array{domain: string, status: string, records: list<array<string, string>>}
     */
    public function domainStatus(int $clientId, int $id): array
    {
        $this->requireEnabledForClient($clientId);
        $row = $this->requireOwnedRow($clientId, $id);
        $domain = (string) ($row['domain'] ?? '');
        if ($domain === '' || (string) ($row['shopnex_shop_id'] ?? '') === '') {
            return ['domain' => '', 'status' => 'none', 'records' => []];
        }

        try {
            $res = $this->shopnex()->getDomain((string) $row['shopnex_shop_id'], $domain);
        } catch (ShopnexException $e) {
            throw $this->customerError($e);
        }
        $status = $this->normalizeDomainStatus((string) ($res['status'] ?? 'pending'));
        if ($status !== $row['domain_status']) {
            $this->db()->execute(
                'UPDATE sites_project SET domain_status = :s, updated_at = :now WHERE id = :id',
                ['s' => $status, 'now' => $this->utc(), 'id' => $id]
            );
        }

        return ['domain' => $domain, 'status' => $status, 'records' => $this->normalizeRecords($res['records'] ?? [])];
    }

    /**
     * A4: the AI site build of a project's preview, for the Websites page to show while it is made:
     * status is queued, running, succeeded, fallback (the category template was used), failed, or none (no shop yet, or a
     * shop made before the builder). `retry` runs a failed build again.
     *
     * @return array{status: string, updated_at: ?string}
     */
    public function buildStatus(int $clientId, int $id, bool $retry = false): array
    {
        $this->requireEnabledForClient($clientId);
        $row = $this->requireOwnedRow($clientId, $id);
        $shopId = (string) ($row['shopnex_shop_id'] ?? '');
        if ($shopId === '') {
            return ['status' => 'none', 'updated_at' => null];
        }
        try {
            $shop = $retry
                ? $this->shopnex()->retryBuild($shopId, 'build-' . $id . '-' . bin2hex(random_bytes(4)))
                : $this->shopnex()->getShop($shopId);
        } catch (ShopnexException $e) {
            throw $this->customerError($e);
        }
        $build = is_array($shop['build'] ?? null) ? $shop['build'] : null;
        $status = (string) ($build['status'] ?? 'none');
        if (!in_array($status, ['queued', 'running', 'succeeded', 'fallback', 'failed'], true)) {
            $status = 'none';
        }

        return ['status' => $status, 'updated_at' => isset($build['updated_at']) ? (string) $build['updated_at'] : null];
    }

    /** @return array<string, mixed> */
    public function usage(int $clientId, int $id): array
    {
        $this->requireEnabledForClient($clientId);
        $row = $this->requireOwnedRow($clientId, $id);
        $shopId = (string) ($row['shopnex_shop_id'] ?? '');
        $today = gmdate('Y-m-d', $this->now());

        if ($shopId !== '') {
            try {
                $res = $this->shopnex()->usage($shopId, 7);
                $builds = max(0, (int) ($res['ai_builds_today'] ?? 0));
                $edits = max(0, (int) ($res['ai_edits_today'] ?? 0));
                $this->saveUsageDay($id, $today, $builds, $edits);

                return [
                    'ai_builds_today' => $builds,
                    'ai_builds_limit' => isset($res['ai_builds_limit']) ? (int) $res['ai_builds_limit'] : null,
                    'ai_edits_today' => $edits,
                    'ai_edits_limit' => isset($res['ai_edits_limit']) ? (int) $res['ai_edits_limit'] : null,
                    'visitors_7d' => isset($res['visitors_7d']) ? (int) $res['visitors_7d'] : null,
                    'orders_7d' => isset($res['orders_7d']) ? (int) $res['orders_7d'] : null,
                    'history' => $this->usageHistory($id),
                ];
            } catch (ShopnexException $e) {
                self::log($this->di, 'Sites usage fell back to stored numbers for project #' . $id . ': ' . $e->getErrorCode());
            }
        }

        $todayRow = $this->db()->fetchRow('SELECT ai_builds, ai_edits FROM sites_usage WHERE project_id = :p AND day = :d', ['p' => $id, 'd' => $today]);

        return [
            'ai_builds_today' => (int) ($todayRow['ai_builds'] ?? 0),
            'ai_builds_limit' => null,
            'ai_edits_today' => (int) ($todayRow['ai_edits'] ?? 0),
            'ai_edits_limit' => null,
            'visitors_7d' => null,
            'orders_7d' => null,
            'history' => $this->usageHistory($id),
        ];
    }

    /** @return array<string, mixed> */
    public function rename(int $clientId, int $id, string $name): array
    {
        $this->requireEnabledForClient($clientId);
        $this->requireOwnedRow($clientId, $id);
        $name = $this->validateName($name);
        if ($name === '') {
            throw new InformationException('Please enter a name.', null, self::ERR_VALIDATION);
        }
        $this->db()->execute(
            'UPDATE sites_project SET name = :n, updated_at = :now WHERE id = :id AND client_id = :cid',
            ['n' => $name, 'now' => $this->utc(), 'id' => $id, 'cid' => $clientId]
        );

        return $this->toApi($this->requireOwnedRow($clientId, $id));
    }

    /** @return array{ok: bool} */
    public function domainDetach(int $clientId, int $id): array
    {
        $this->requireEnabledForClient($clientId);
        $row = $this->requireOwnedRow($clientId, $id);
        $status = $this->effectiveStatus($row);
        if (!in_array($status, ['live', 'unpublished'], true)) {
            throw new InformationException('This site cannot disconnect a domain right now.', null, self::ERR_STATE);
        }

        $domain = (string) ($row['domain'] ?? '');
        if ($domain === '') {
            return ['ok' => true];
        }

        $shopId = (string) ($row['shopnex_shop_id'] ?? '');
        if ($shopId !== '') {
            try {
                $this->shopnex()->removeDomain($shopId, $domain, 'domain-rm-' . $id . '-' . bin2hex(random_bytes(4)));
            } catch (ShopnexException $e) {
                if ($e->getHttpStatus() !== 404) {
                    throw $this->customerError($e);
                }
            }
        }
        $this->db()->execute(
            "UPDATE sites_project SET domain = NULL, domain_status = 'none', updated_at = :now WHERE id = :id AND client_id = :cid",
            ['now' => $this->utc(), 'id' => $id, 'cid' => $clientId]
        );

        return ['ok' => true];
    }

    /** @return array<string, mixed> */
    public function unpublishSite(int $clientId, int $id): array
    {
        $this->requireEnabledForClient($clientId);
        $row = $this->requireOwnedRow($clientId, $id);
        $shopId = (string) ($row['shopnex_shop_id'] ?? '');
        if ($this->effectiveStatus($row) !== 'live' || $shopId === '') {
            throw new InformationException('Only a live site can be unpublished.', null, self::ERR_STATE);
        }

        try {
            $this->shopnex()->suspend($shopId, 'unpublish-' . $id . '-' . bin2hex(random_bytes(4)));
        } catch (ShopnexException $e) {
            throw $this->customerError($e);
        }
        $this->db()->execute(
            "UPDATE sites_project SET status = 'unpublished', updated_at = :now WHERE id = :id AND client_id = :cid",
            ['now' => $this->utc(), 'id' => $id, 'cid' => $clientId]
        );

        return $this->toApi($this->requireOwnedRow($clientId, $id));
    }

    /** @return array<string, mixed> */
    public function publishSite(int $clientId, int $id): array
    {
        $this->requireEnabledForClient($clientId);
        $row = $this->requireOwnedRow($clientId, $id);
        $shopId = (string) ($row['shopnex_shop_id'] ?? '');
        if ((string) $row['status'] !== 'unpublished' || $shopId === '') {
            throw new InformationException('Only an unpublished site can be published.', null, self::ERR_STATE);
        }

        $orderId = (int) ($row['order_id'] ?? 0);
        if ($orderId > 0) {
            $orderStatus = $this->db()->fetchOne('SELECT status FROM client_order WHERE id = :oid', ['oid' => $orderId]);
            if ($orderStatus !== null && (string) $orderStatus !== 'active') {
                throw new InformationException('Your subscription is not active. Please check your invoices.', null, self::ERR_STATE);
            }
        }

        try {
            $this->shopnex()->unsuspend($shopId, 'publish-' . $id . '-' . bin2hex(random_bytes(4)));
        } catch (ShopnexException $e) {
            throw $this->customerError($e);
        }
        $this->db()->execute(
            "UPDATE sites_project SET status = 'live', updated_at = :now WHERE id = :id AND client_id = :cid",
            ['now' => $this->utc(), 'id' => $id, 'cid' => $clientId]
        );

        return $this->toApi($this->requireOwnedRow($clientId, $id));
    }

    /** @return array{ok: bool} */
    public function deleteSite(int $clientId, int $id): array
    {
        $this->requireEnabledForClient($clientId);
        $row = $this->requireOwnedRow($clientId, $id);
        $status = $this->effectiveStatus($row);
        if (in_array($status, ['preview', 'expired'], true) && (int) ($row['order_id'] ?? 0) === 0) {
            return $this->deletePreview($clientId, $id);
        }
        if (!in_array($status, ['live', 'unpublished', 'suspended'], true)) {
            throw new InformationException('This site cannot be deleted right now.', null, self::ERR_STATE);
        }

        $shopId = (string) ($row['shopnex_shop_id'] ?? '');
        if ($shopId !== '') {
            try {
                $this->shopnex()->terminate($shopId, 'terminate-' . $id . '-' . bin2hex(random_bytes(4)));
            } catch (ShopnexException $e) {
                if ($e->getHttpStatus() !== 404) {
                    throw $this->customerError($e);
                }
            }
        }
        $this->db()->execute(
            "UPDATE sites_project SET status = 'deleted', updated_at = :now WHERE id = :id AND client_id = :cid",
            ['now' => $this->utc(), 'id' => $id, 'cid' => $clientId]
        );

        return ['ok' => true];
    }

    /** @return array{ok: bool} */
    public function deletePreview(int $clientId, int $id): array
    {
        $this->requireEnabledForClient($clientId);
        $row = $this->requireOwnedRow($clientId, $id);
        $status = $this->effectiveStatus($row);
        if (!in_array($status, ['preview', 'expired'], true) || (int) ($row['order_id'] ?? 0) > 0) {
            throw new InformationException('Only a preview can be deleted. Contact support for a live site.', null, self::ERR_STATE);
        }

        $shopId = (string) ($row['shopnex_shop_id'] ?? '');
        if ($shopId !== '') {
            try {
                $this->shopnex()->deleteShop($shopId, 'delete-' . $id . '-' . bin2hex(random_bytes(4)));
            } catch (ShopnexException $e) {
                if ($e->getHttpStatus() !== 404) {
                    throw $this->customerError($e);
                }
            }
        }
        $this->db()->execute(
            "UPDATE sites_project SET status = 'deleted', updated_at = :now WHERE id = :id AND client_id = :cid",
            ['now' => $this->utc(), 'id' => $id, 'cid' => $clientId]
        );

        return ['ok' => true];
    }

    /**
     * Plans for the go-live step, read from products that carry config sites_plan.
     *
     * @return array{list: list<array<string, mixed>>}
     */
    public function plans(): array
    {
        $rows = $this->db()->fetchAll(
            "SELECT p.id, p.title, p.config, p.status, pp.type AS pay_type, pp.once_price,
                    pp.m_enabled, pp.m_price, pp.q_enabled, pp.q_price, pp.a_price, pp.a_enabled
             FROM product p LEFT JOIN product_payment pp ON pp.id = p.product_payment_id
             WHERE p.type = 'custom' AND p.status = 'enabled' ORDER BY p.id ASC"
        );
        $currency = (string) ($this->db()->fetchOne('SELECT code FROM currency WHERE is_default = 1 LIMIT 1') ?: 'BDT');

        $list = [];
        foreach ($rows as $r) {
            $cfg = json_decode((string) ($r['config'] ?? ''), true);
            $key = is_array($cfg) ? (string) ($cfg['sites_plan'] ?? '') : '';
            if (!in_array($key, self::PLANS, true)) {
                continue;
            }
            $price = (float) ($r['a_price'] ?? 0);
            if ($price <= 0 && (string) ($r['pay_type'] ?? '') === 'once') {
                $price = (float) ($r['once_price'] ?? 0);
            }
            $prices = [];
            if (!empty($r['m_enabled']) && (float) ($r['m_price'] ?? 0) > 0) {
                $prices['1M'] = (float) $r['m_price'];
            }
            if (!empty($r['q_enabled']) && (float) ($r['q_price'] ?? 0) > 0) {
                $prices['3M'] = (float) $r['q_price'];
            }
            if (!empty($r['a_enabled']) && (float) ($r['a_price'] ?? 0) > 0) {
                $prices['1Y'] = (float) $r['a_price'];
            }
            $features = [];
            foreach ((array) ($cfg['sites_features'] ?? []) as $f) {
                if (is_string($f) && $f !== '') {
                    $features[] = $f;
                }
            }
            $list[] = [
                'key' => $key,
                'product_id' => (int) $r['id'],
                'name' => (string) $r['title'],
                'description' => (string) ($cfg['sites_description'] ?? ''),
                'price' => $price,
                'prices' => $prices,
                'currency' => $currency,
                'period' => '1Y',
                'features' => $features,
            ];
        }

        return ['list' => $list];
    }

    // ---------------------------------------------------------------------
    // Admin operations
    // ---------------------------------------------------------------------

    /**
     * @param array<string, mixed> $data
     * @return array<string, mixed>
     */
    public function adminList(array $data): array
    {
        $page = max(1, (int) ($data['page'] ?? 1));
        $perPage = max(1, min(100, (int) ($data['per_page'] ?? 25)));
        $where = ['1 = 1'];
        $params = [];
        $status = (string) ($data['status'] ?? '');
        if ($status !== '') {
            if (!in_array($status, ['preview', 'activating', 'live', 'unpublished', 'suspended', 'expired', 'deleted'], true)) {
                throw new InformationException('Unknown status filter.', null, self::ERR_VALIDATION);
            }
            $where[] = 'status = :status';
            $params['status'] = $status;
        }
        $q = trim((string) ($data['q'] ?? ''));
        if ($q !== '') {
            $where[] = '(name LIKE :q OR domain LIKE :q OR CAST(project_no AS CHAR) = :exact OR CAST(client_id AS CHAR) = :exact)';
            $params['q'] = '%' . str_replace(['%', '_', '\\'], '', $q) . '%';
            $params['exact'] = $q;
        }
        $whereSql = implode(' AND ', $where);
        $total = (int) $this->db()->fetchOne('SELECT COUNT(*) FROM sites_project WHERE ' . $whereSql, $params);
        $rows = $this->db()->fetchAll(
            'SELECT * FROM sites_project WHERE ' . $whereSql . ' ORDER BY id DESC LIMIT ' . $perPage . ' OFFSET ' . (($page - 1) * $perPage),
            $params
        );

        return [
            'list' => array_map(fn (array $r): array => $this->toApi($r) + ['client_id' => $r['client_id'] !== null ? (int) $r['client_id'] : null, 'sync_error' => self::nullIfEmpty($r['sync_error'] ?? null)], $rows),
            'total' => $total,
            'page' => $page,
            'per_page' => $perPage,
        ];
    }

    /** @return array<string, mixed> */
    public function adminGet(int $id): array
    {
        $row = $this->requireRow($id);

        return $this->toApi($row) + ['client_id' => $row['client_id'] !== null ? (int) $row['client_id'] : null, 'sync_error' => self::nullIfEmpty($row['sync_error'] ?? null)];
    }

    /**
     * What the site's category is and which features are on, read live from ShopNex (the single source of truth).
     *
     * @return array<string, mixed>
     */
    public function adminFeatures(int $id): array
    {
        $row = $this->requireRow($id);
        $shopId = (string) ($row['shopnex_shop_id'] ?? '');
        if ($shopId === '') {
            throw new InformationException('This project has no ShopNex site yet.', null, self::ERR_STATE);
        }
        try {
            $shop = $this->shopnex()->getShop($shopId);
        } catch (ShopnexException $e) {
            throw $this->customerError($e);
        }

        return [
            'id' => $id,
            'category' => (string) ($shop['category'] ?? self::categoryForKind((string) $row['kind'])),
            'features' => is_array($shop['features'] ?? null) ? $shop['features'] : [],
        ];
    }

    /**
     * Platform override of a feature for one site: true or false forces it, null hands the choice back to the owner.
     * Turning ecommerce off hides it and never deletes data.
     *
     * @return array<string, mixed>
     */
    public function adminSetFeature(int $id, string $feature, ?bool $enabled): array
    {
        if ($feature !== 'ecommerce') {
            throw new InformationException('Unknown feature.', null, self::ERR_VALIDATION);
        }
        $row = $this->requireRow($id);
        $shopId = (string) ($row['shopnex_shop_id'] ?? '');
        if ($shopId === '') {
            throw new InformationException('This project has no ShopNex site yet.', null, self::ERR_STATE);
        }
        try {
            $this->shopnex()->setFeature($shopId, $feature, $enabled, 'feature-' . $id . '-' . bin2hex(random_bytes(4)));
        } catch (ShopnexException $e) {
            throw $this->customerError($e);
        }

        return $this->adminFeatures($id);
    }

    /** @return array<string, mixed> */
    public function adminSuspend(int $id): array
    {
        $row = $this->requireRow($id);
        if (!in_array((string) $row['status'], ['live', 'unpublished', 'preview'], true)) {
            throw new InformationException('Only a live, unpublished or preview site can be suspended.', null, self::ERR_STATE);
        }
        $this->callShopnexNow($row, 'suspend');
        $this->setStatus($id, 'suspended');
        $this->beginSync($id);

        return $this->adminGet($id);
    }

    /** @return array<string, mixed> */
    public function adminUnsuspend(int $id): array
    {
        $row = $this->requireRow($id);
        if ((string) $row['status'] !== 'suspended') {
            throw new InformationException('This site is not suspended.', null, self::ERR_STATE);
        }
        $this->callShopnexNow($row, 'unsuspend');
        $this->setStatus($id, (int) ($row['order_id'] ?? 0) > 0 ? 'live' : 'preview');
        $this->beginSync($id);

        return $this->adminGet($id);
    }

    /** @return array<string, mixed> */
    public function adminExtendPreview(int $id, int $hours): array
    {
        $row = $this->requireRow($id);
        if ($hours < 1 || $hours > 720) {
            throw new InformationException('Hours must be between 1 and 720.', null, self::ERR_VALIDATION);
        }
        if (!in_array((string) $row['status'], ['preview', 'expired'], true)) {
            throw new InformationException('Only a preview can be extended.', null, self::ERR_STATE);
        }
        $shopId = (string) ($row['shopnex_shop_id'] ?? '');
        if ($shopId === '') {
            throw new InformationException('This project has no ShopNex site yet.', null, self::ERR_STATE);
        }
        try {
            $res = $this->shopnex()->extendPreview($shopId, $hours, 'extend-' . $id . '-' . bin2hex(random_bytes(4)));
        } catch (ShopnexException $e) {
            throw $this->customerError($e);
        }
        $expires = $this->parseIso((string) ($res['trial_ends_at'] ?? ''));
        if ($expires === null) {
            $expires = max($this->now(), $this->parseSql((string) ($row['preview_expires_at'] ?? '')) ?? 0) + $hours * 3600;
        }
        $this->db()->execute(
            "UPDATE sites_project SET status = 'preview', preview_expires_at = :e, updated_at = :now WHERE id = :id",
            ['e' => $this->utc($expires), 'now' => $this->utc(), 'id' => $id]
        );

        return $this->adminGet($id);
    }

    /** @return array{ok: bool, version: string} */
    public function testConnection(): array
    {
        try {
            $res = $this->shopnex()->health();
        } catch (ShopnexException $e) {
            throw new InformationException('ShopNex did not accept the connection: ' . $e->getErrorCode(), null, self::ERR_UNAVAILABLE);
        }

        return ['ok' => (bool) ($res['ok'] ?? false), 'version' => (string) ($res['version'] ?? '')];
    }

    /** @return array<string, mixed> */
    public function adminJobs(int $limit = 50): array
    {
        $limit = max(1, min(200, $limit));
        $rows = $this->db()->fetchAll(
            "SELECT id, project_id, action, status, attempts, last_error, next_attempt_at, created_at FROM sites_job ORDER BY (status = 'pending') DESC, id DESC LIMIT " . $limit
        );

        return ['list' => $rows];
    }

    /** @return array{ok: bool} */
    public function adminRetryJob(int $jobId): array
    {
        $n = $this->db()->execute(
            "UPDATE sites_job SET status = 'pending', attempts = 0, next_attempt_at = :now, updated_at = :now WHERE id = :id AND status = 'failed'",
            ['now' => $this->utc(), 'id' => $jobId]
        );
        if ($n < 1) {
            throw new InformationException('Only a failed job can be retried.', null, self::ERR_STATE);
        }

        return ['ok' => true];
    }

    /**
     * Idempotently create the three plan products (disabled and hidden, no price) through the normal admin product API.
     * Existing products are never modified.
     *
     * @return array{created: list<string>, existing: list<string>}
     */
    public function createPlanProducts(): array
    {
        if ($this->di === null || !isset($this->di['api_admin'])) {
            throw new InformationException('The admin API is unavailable.', null, 500);
        }
        $api = $this->di['api_admin'];

        $existing = [];
        foreach ($this->db()->fetchAll("SELECT config FROM product WHERE type = 'custom'") as $r) {
            $cfg = json_decode((string) ($r['config'] ?? ''), true);
            if (is_array($cfg) && in_array((string) ($cfg['sites_plan'] ?? ''), self::PLANS, true)) {
                $existing[(string) $cfg['sites_plan']] = true;
            }
        }

        $definitions = [
            'business' => ['title' => 'Business Site', 'features' => ['Subdomain and custom domain', 'Pages and contact form', 'AI edits every day']],
            'store' => ['title' => 'Online Store', 'features' => ['Products and orders', 'COD and mobile wallets', 'Courier support']],
            'store_pro' => ['title' => 'Store Pro', 'features' => ['More products and staff', 'More AI edits', 'Custom sections']],
        ];

        $categoryId = $this->ensureProductCategory($api);
        $created = [];
        $found = [];
        foreach ($definitions as $key => $def) {
            if (isset($existing[$key])) {
                $found[] = $key;
                continue;
            }
            $productId = (int) $api->product_prepare([
                'title' => $def['title'],
                'type' => 'custom',
                'product_category_id' => $categoryId,
            ]);
            $api->product_update([
                'id' => $productId,
                'status' => 'disabled',
                'hidden' => 1,
                'config' => ['sites_plan' => $key, 'sites_features' => $def['features']],
            ]);
            $created[] = $key;
        }

        return ['created' => $created, 'existing' => $found];
    }

    // ---------------------------------------------------------------------
    // Events (every hook is wrapped so a ShopNex or module fault can never break order or cron processing)
    // ---------------------------------------------------------------------

    public static function onAfterAdminOrderActivate(\Box_Event $event): void
    {
        self::dispatchOrderEvent($event, 'activate');
    }

    public static function onAfterAdminOrderSuspend(\Box_Event $event): void
    {
        self::dispatchOrderEvent($event, 'suspend');
    }

    public static function onAfterAdminOrderUnsuspend(\Box_Event $event): void
    {
        self::dispatchOrderEvent($event, 'unsuspend');
    }

    public static function onAfterAdminOrderCancel(\Box_Event $event): void
    {
        self::dispatchOrderEvent($event, 'cancel');
    }

    /** M4: a deleted order ends the site like a cancel; the order row is already gone, the project still names it */
    public static function onAfterAdminOrderDelete(\Box_Event $event): void
    {
        self::dispatchOrderEvent($event, 'delete');
    }

    /** M4: an uncancelled order is active again, so its terminated site is restored while ShopNex still has it */
    public static function onAfterAdminOrderUncancel(\Box_Event $event): void
    {
        self::dispatchOrderEvent($event, 'uncancel');
    }

    /** M4: a renewal reactivates the order without an unsuspend event, so a suspended site is brought back here */
    public static function onAfterAdminOrderRenew(\Box_Event $event): void
    {
        self::dispatchOrderEvent($event, 'renew');
    }

    public static function onBeforeAdminCronRun(\Box_Event $event): void
    {
        $di = $event->getDi();
        if ($di === null || !isset($di['mod_service'])) {
            return;
        }
        try {
            $service = $di['mod_service']('Sites');
            if ($service instanceof self) {
                $service->runCron();
            }
        } catch (\Throwable $e) {
            self::log($di, 'Sites cron hook failed: ' . $e->getMessage());
        }
    }

    private static function dispatchOrderEvent(\Box_Event $event, string $kind): void
    {
        $di = $event->getDi();
        if ($di === null || !isset($di['mod_service'])) {
            return;
        }
        $params = $event->getParameters();
        $orderId = (int) (is_array($params) ? ($params['id'] ?? 0) : 0);
        if ($orderId <= 0) {
            return;
        }
        try {
            $service = $di['mod_service']('Sites');
            if ($service instanceof self) {
                $service->handleOrderEvent($orderId, $kind);
            }
        } catch (\Throwable $e) {
            self::log($di, 'Sites order ' . $kind . ' hook failed for order #' . $orderId . ': ' . $e->getMessage());
        }
    }

    /**
     * React to an order lifecycle change. Never throws for ShopNex faults: the change is applied locally and a retry
     * job is queued.
     */
    public function handleOrderEvent(int $orderId, string $kind): void
    {
        if ($kind === 'activate') {
            $this->onOrderActivated($orderId);

            return;
        }

        $project = $this->db()->fetchRow('SELECT * FROM sites_project WHERE order_id = :o ORDER BY id DESC LIMIT 1', ['o' => $orderId]);
        if ($project === null) {
            return;
        }
        $id = (int) $project['id'];

        switch ($kind) {
            case 'suspend':
                if ((string) $project['status'] === 'deleted') {
                    return;
                }
                $this->setStatus($id, 'suspended');
                $this->syncOrQueue($project, 'suspend', []);
                break;
            case 'unsuspend':
                // Only a suspended site comes back; a deleted one stays deleted (M4)
                if ((string) $project['status'] !== 'suspended') {
                    return;
                }
                $this->setStatus($id, 'live');
                $this->syncOrQueue($project, 'unsuspend', []);
                break;
            case 'cancel':
                $this->setStatus($id, 'deleted');
                $this->syncOrQueue($project, 'terminate', []);
                break;
            case 'delete':
                // Usually the order was cancelled first and the site is already terminated (or queued to be)
                if ((string) $project['status'] === 'deleted') {
                    return;
                }
                $this->setStatus($id, 'deleted');
                $this->syncOrQueue($project, 'terminate', []);
                break;
            case 'uncancel':
                if ((string) $project['status'] !== 'deleted') {
                    return;
                }
                if ((string) ($project['shopnex_shop_id'] ?? '') === '') {
                    $this->alertSyncFailure($id, 'restore', 'Order #' . $orderId . ' was uncancelled but the project has no ShopNex site', null);

                    return;
                }
                // Not live until ShopNex confirms the restore (H1); a shop that was never activated is activated next
                $this->db()->execute(
                    "UPDATE sites_project SET status = 'activating', sync_error = NULL, updated_at = :now WHERE id = :id",
                    ['now' => $this->utc(), 'id' => $id]
                );
                $this->syncOrQueue($project, 'restore', ['order_id' => $orderId]);
                break;
            case 'renew':
                $status = (string) $project['status'];
                if ($status === 'suspended') {
                    $this->setStatus($id, 'live');
                    $this->syncOrQueue($project, 'unsuspend', []);
                } elseif ($status === 'activating' && (string) ($project['sync_error'] ?? '') !== '') {
                    // An activation that failed for good is tried again with the renewed order
                    $this->onOrderActivated($orderId);
                } elseif ($status === 'deleted') {
                    $this->alertSyncFailure($id, 'renew', 'Order #' . $orderId . ' was renewed but its site was terminated; uncancel the order or recreate the site', null);
                }
                break;
        }
    }

    private function onOrderActivated(int $orderId): void
    {
        $order = $this->db()->fetchRow('SELECT id, client_id, product_id, config FROM client_order WHERE id = :id', ['id' => $orderId]);
        if ($order === null) {
            return;
        }
        $product = $this->db()->fetchRow('SELECT config FROM product WHERE id = :id', ['id' => $order['product_id']]);
        $productCfg = $product !== null ? json_decode((string) ($product['config'] ?? ''), true) : null;
        $plan = is_array($productCfg) ? (string) ($productCfg['sites_plan'] ?? '') : '';
        if (!in_array($plan, self::PLANS, true)) {
            return;
        }

        $orderCfg = json_decode((string) ($order['config'] ?? ''), true);
        $projectId = is_array($orderCfg) ? (int) ($orderCfg['sites_project_id'] ?? 0) : 0;
        if ($projectId <= 0) {
            self::log($this->di, 'Sites plan order #' . $orderId . ' has no sites_project_id; nothing to activate.');

            return;
        }

        $project = $this->requireRowOrNull($projectId);
        if ($project === null || (int) ($project['client_id'] ?? 0) !== (int) $order['client_id']) {
            self::log($this->di, 'Sites plan order #' . $orderId . ' does not match an owned project; ignored.');

            return;
        }
        $linked = (int) ($project['order_id'] ?? 0);
        if ($linked > 0 && $linked !== $orderId && in_array((string) $project['status'], ['activating', 'live', 'suspended'], true)) {
            self::log($this->di, 'Sites project #' . $projectId . ' already has order #' . $linked . '; order #' . $orderId . ' left unlinked.');

            return;
        }
        if ((string) $project['status'] === 'deleted') {
            self::log($this->di, 'Sites project #' . $projectId . ' was deleted; order #' . $orderId . ' needs manual handling.');

            return;
        }

        $slug = is_array($orderCfg) && is_string($orderCfg['sites_slug'] ?? null) && preg_match(self::SLUG_REGEX, $orderCfg['sites_slug']) === 1
            ? $orderCfg['sites_slug'] : null;
        $domain = is_array($orderCfg) && is_string($orderCfg['sites_domain'] ?? null) && preg_match(self::DOMAIN_REGEX, strtolower($orderCfg['sites_domain'])) === 1
            ? strtolower($orderCfg['sites_domain']) : null;

        // Paid, but not live until ShopNex confirms (H1): the site stays 'activating' and becomes 'live' only from the
        // ShopNex response.
        $this->db()->execute(
            "UPDATE sites_project SET status = 'activating', order_id = :o, plan = :p, preview_expires_at = NULL,
                sync_error = NULL, updated_at = :now WHERE id = :id",
            ['o' => $orderId, 'p' => $plan, 'now' => $this->utc(), 'id' => $projectId]
        );
        $this->syncOrQueue($project, 'activate', [
            'plan' => $plan,
            'order_id' => $orderId,
            'slug' => $slug,
            'custom_domain' => $domain,
        ]);
    }

    // ---------------------------------------------------------------------
    // Cron: retry queue and preview expiry
    // ---------------------------------------------------------------------

    /**
     * M7: keeps the tables from growing forever. Expired previews past EXPIRED_PREVIEW_KEEP_DAYS become `deleted` (ShopNex
     * purges those shops after the same time), and old jobs, usage days and rate counters are removed. Returns the rows
     * changed.
     */
    public function pruneOldRows(): int
    {
        $db = $this->db();
        $now = $this->now();
        $day = 86400;
        $n = $db->execute(
            "UPDATE sites_project SET status = 'deleted', updated_at = :now
             WHERE status = 'expired' AND preview_expires_at IS NOT NULL AND preview_expires_at < :cutoff",
            ['now' => $this->utc($now), 'cutoff' => $this->utc($now - self::EXPIRED_PREVIEW_KEEP_DAYS * $day)]
        );
        $n += $db->execute(
            "DELETE FROM sites_job WHERE status IN ('done', 'superseded') AND updated_at < :cutoff",
            ['cutoff' => $this->utc($now - self::JOB_KEEP_DAYS * $day)]
        );
        $n += $db->execute(
            "DELETE FROM sites_job WHERE status = 'failed' AND updated_at < :cutoff",
            ['cutoff' => $this->utc($now - self::FAILED_JOB_KEEP_DAYS * $day)]
        );
        $n += $db->execute('DELETE FROM sites_usage WHERE day < :cutoff', ['cutoff' => gmdate('Y-m-d', $now - self::USAGE_KEEP_DAYS * $day)]);
        $n += $db->execute('DELETE FROM sites_rate WHERE period < :cutoff', ['cutoff' => gmdate('Y-m-d', $now - 2 * $day)]);

        return $n;
    }

    /** @return array{expired: int, jobs_done: int, jobs_retry: int, jobs_failed: int, pruned: int} */
    public function runCron(): array
    {
        if (!$this->schemaChecked) {
            $this->schemaChecked = true;
            try {
                $this->upgradeSchema();
            } catch (\Throwable $e) {
                self::log($this->di, 'Sites schema upgrade failed: ' . $e->getMessage());
            }
        }
        $expired = $this->db()->execute(
            "UPDATE sites_project SET status = 'expired', updated_at = :now
             WHERE status = 'preview' AND preview_expires_at IS NOT NULL AND preview_expires_at < :now",
            ['now' => $this->utc()]
        );

        $stats = ['expired' => $expired, 'jobs_done' => 0, 'jobs_retry' => 0, 'jobs_failed' => 0, 'pruned' => 0];
        try {
            $stats['pruned'] = $this->pruneOldRows();
        } catch (\Throwable $e) {
            self::log($this->di, 'Sites cleanup failed: ' . $e->getMessage());
        }
        if (!$this->isConfigured()) {
            return $stats;
        }

        $due = $this->db()->fetchAll(
            "SELECT * FROM sites_job WHERE status = 'pending' AND next_attempt_at <= :now ORDER BY id ASC LIMIT " . self::JOB_BATCH,
            ['now' => $this->utc()]
        );
        foreach ($due as $job) {
            $leased = $this->db()->execute(
                "UPDATE sites_job SET next_attempt_at = :lease, updated_at = :now WHERE id = :id AND status = 'pending' AND next_attempt_at = :seen",
                [
                    'lease' => $this->utc($this->now() + self::JOB_LEASE_SECONDS),
                    'now' => $this->utc(),
                    'id' => $job['id'],
                    'seen' => $job['next_attempt_at'],
                ]
            );
            if ($leased !== 1) {
                continue;
            }
            $outcome = $this->runJob($job);
            $stats['jobs_' . $outcome]++;
        }
        try {
            $this->reconcileUnlinked();
        } catch (\Throwable $e) {
            self::log($this->di, 'Sites reconcile failed: ' . $e->getMessage());
        }

        return $stats;
    }

    /**
     * @param array<string, mixed> $job
     * @return 'done'|'retry'|'failed'
     */
    private function runJob(array $job): string
    {
        $jobId = (int) $job['id'];
        $attempts = (int) $job['attempts'] + 1;
        $project = $this->requireRowOrNull((int) $job['project_id']);
        $payload = json_decode((string) ($job['payload'] ?? ''), true);
        $payload = is_array($payload) ? $payload : [];

        $action = (string) $job['action'];
        $reconcile = $action === 'reconcile_create';
        if (!$reconcile && ($project === null || (string) ($project['shopnex_shop_id'] ?? '') === '')) {
            $this->finishJob($jobId, 'failed', $attempts, 'Project or ShopNex site not found');

            return 'failed';
        }

        // Reconcile to the desired state (H2): a job from an older sync generation, or one that no longer matches the
        // project's current status (a suspend queued before a successful unsuspend), is dropped instead of replayed.
        if (!$reconcile && !$this->jobStillWanted($job, $project)) {
            $this->finishJob($jobId, 'superseded', (int) $job['attempts'], 'Superseded by a newer change');

            return 'done';
        }
        $key = (string) ($job['idem_key'] ?? '') !== '' ? (string) $job['idem_key'] : 'job-' . $jobId;

        try {
            if ($reconcile) {
                $this->reconcileCreate((int) $job['project_id'], $payload);
                $this->finishJob($jobId, 'done', $attempts, null);

                return 'done';
            }
            $res = $this->performRemoteRecovering($project, $action, $payload, $key);
            $this->applyShopResponse((int) $project['id'], $action, $res, $payload);
            $this->finishJob($jobId, 'done', $attempts, null);

            return 'done';
        } catch (ShopnexException $e) {
            $final = !$e->isRetryable() || $attempts >= self::MAX_JOB_ATTEMPTS;
            if ($final) {
                $this->alertSyncFailure((int) $job['project_id'], $action, $e->getErrorCode() . ': ' . $e->getMessage(), $jobId);
                $this->finishJob($jobId, 'failed', $attempts, $e->getErrorCode() . ': ' . $e->getMessage());

                return 'failed';
            }
            $wait = self::JOB_BACKOFF_MINUTES[min($attempts, count(self::JOB_BACKOFF_MINUTES)) - 1] * 60;
            $this->db()->execute(
                "UPDATE sites_job SET attempts = :a, last_error = :err, next_attempt_at = :next, updated_at = :now WHERE id = :id",
                [
                    'a' => $attempts,
                    'err' => mb_substr($e->getErrorCode() . ': ' . $e->getMessage(), 0, 250),
                    'next' => $this->utc($this->now() + $wait),
                    'now' => $this->utc(),
                    'id' => $jobId,
                ]
            );

            return 'retry';
        } catch (\Throwable $e) {
            self::log($this->di, 'Sites job #' . $jobId . ' crashed: ' . $e->getMessage());
            $this->finishJob($jobId, 'failed', $attempts, 'internal error');

            return 'failed';
        }
    }

    // ---------------------------------------------------------------------
    // Internals
    // ---------------------------------------------------------------------

    /**
     * Try the remote call now; on any failure queue it so it is retried by cron. Never throws for ShopNex faults.
     *
     * @param array<string, mixed> $project
     * @param array<string, mixed> $payload
     */
    private function syncOrQueue(array $project, string $action, array $payload): void
    {
        $id = (int) $project['id'];
        // A new desired state: older queued state changes for this project can no longer run (H2)
        $seq = self::STATE_ACTIONS[$action] ?? false ? $this->beginSync($id) : 0;
        // One key per logical operation, reused by every retry (H3): the server replays its first answer instead of
        // running the operation twice. Activation is keyed by project and order.
        $key = $action === 'activate'
            ? 'activate-' . $id . '-' . (int) ($payload['order_id'] ?? 0)
            : $action . '-' . $id . '-' . $seq . '-' . bin2hex(random_bytes(4));
        if ((string) ($project['shopnex_shop_id'] ?? '') === '' || !$this->isConfigured()) {
            self::log($this->di, 'Sites ' . $action . ' for project #' . $id . ' queued: ShopNex site or settings missing.');
            $this->enqueueJob($id, $action, $payload, 'Not configured', $seq, $key);

            return;
        }
        try {
            $res = $this->performRemoteRecovering($project, $action, $payload, $key);
            $this->applyShopResponse($id, $action, $res, $payload);
        } catch (ShopnexException $e) {
            self::log($this->di, 'Sites ' . $action . ' for project #' . $id . ' queued after ShopNex error: ' . $e->getErrorCode());
            $this->enqueueJob($id, $action, $payload, $e->getErrorCode() . ': ' . $e->getMessage(), $seq, $key);
        } catch (\InvalidArgumentException $e) {
            self::log($this->di, 'Sites ' . $action . ' for project #' . $id . ' queued: ' . $e->getMessage());
            $this->enqueueJob($id, $action, $payload, $e->getMessage(), $seq, $key);
        }
    }

    /**
     * Starts a new sync generation for the project: bumps its sequence and supersedes every pending state-change job
     * queued before. Returns the new sequence.
     */
    private function beginSync(int $projectId): int
    {
        $this->db()->execute('UPDATE sites_project SET sync_seq = sync_seq + 1 WHERE id = :id', ['id' => $projectId]);
        $seq = (int) $this->db()->fetchOne('SELECT sync_seq FROM sites_project WHERE id = :id', ['id' => $projectId]);
        $this->db()->execute(
            "UPDATE sites_job SET status = 'superseded', last_error = 'Superseded by a newer change', updated_at = :now
             WHERE project_id = :p AND status IN ('pending', 'failed') AND action IN ('activate', 'suspend', 'unsuspend', 'terminate', 'restore') AND seq < :s",
            ['now' => $this->utc(), 'p' => $projectId, 's' => $seq]
        );

        return $seq;
    }

    /**
     * @param array<string, mixed> $job
     * @param array<string, mixed> $project
     */
    private function jobStillWanted(array $job, array $project): bool
    {
        $action = (string) $job['action'];
        $status = (string) $project['status'];
        if (!isset(self::STATE_ACTIONS[$action])) {
            // A plan change still matters while the site exists
            return $status !== 'deleted';
        }
        if ((int) ($job['seq'] ?? 0) < (int) ($project['sync_seq'] ?? 0)) {
            return false;
        }

        return match ($action) {
            'activate' => $status === 'activating' || $status === 'live',
            'suspend' => $status === 'suspended',
            'unsuspend' => $status === 'live' || $status === 'preview',
            'terminate' => $status === 'deleted',
            'restore' => $status === 'activating' || $status === 'live',
            default => false,
        };
    }

    /**
     * performRemote, plus one recovery for an old ShopNex that answers a repeated activation with "domain already added"
     * (409) after the first try committed: the shop's current state is read and accepted when it is already active.
     *
     * @param array<string, mixed> $project
     * @param array<string, mixed> $payload
     * @return array<string, mixed>
     */
    private function performRemoteRecovering(array $project, string $action, array $payload, string $key): array
    {
        try {
            return $this->performRemote($project, $action, $payload, $key);
        } catch (ShopnexException $e) {
            if ($action !== 'activate' || $e->getErrorCode() !== 'conflict' || stripos($e->getMessage(), 'already added this domain') === false) {
                throw $e;
            }
            $shop = $this->shopnex()->getShop((string) $project['shopnex_shop_id']);
            if (($shop['status'] ?? '') !== 'active') {
                throw $e;
            }

            return $shop;
        }
    }

    /** A sync that will not be retried any more: logged as an error and shown on the project in the admin list (H1) */
    private function alertSyncFailure(int $projectId, string $action, string $error, ?int $jobId): void
    {
        self::log($this->di, 'Sites ' . $action . ' for project #' . $projectId . ($jobId !== null ? ' (job #' . $jobId . ')' : '') . ' FAILED FOR GOOD, needs staff: ' . $error);
        $this->db()->execute(
            'UPDATE sites_project SET sync_error = :e, updated_at = :now WHERE id = :id',
            ['e' => mb_substr($action . ': ' . $error, 0, 250), 'now' => $this->utc(), 'id' => $projectId]
        );
    }

    /**
     * @param array<string, mixed> $project
     * @param array<string, mixed> $payload
     * @return array<string, mixed>
     */
    private function performRemote(array $project, string $action, array $payload, string $key): array
    {
        $client = $this->shopnex();
        $shopId = (string) $project['shopnex_shop_id'];

        return match ($action) {
            'activate' => $client->activate(
                $shopId,
                (string) ($payload['plan'] ?? ''),
                (int) ($payload['order_id'] ?? 0),
                isset($payload['slug']) ? (string) $payload['slug'] : null,
                isset($payload['custom_domain']) ? (string) $payload['custom_domain'] : null,
                $key
            ),
            'suspend' => $client->suspend($shopId, $key),
            'unsuspend' => $client->unsuspend($shopId, $key),
            'terminate' => $client->terminate($shopId, $key),
            'restore' => $client->restore($shopId, $key),
            'plan' => $client->changePlan($shopId, (string) ($payload['plan'] ?? ''), $key),
            default => throw new \InvalidArgumentException('Unknown job action ' . $action),
        };
    }

    /**
     * @param array<string, mixed> $res
     * @param array<string, mixed> $payload
     */
    private function applyShopResponse(int $projectId, string $action, array $res, array $payload = []): void
    {
        if ($action === 'restore') {
            if (($res['status'] ?? '') === 'active') {
                $this->db()->execute(
                    "UPDATE sites_project SET sync_error = NULL, status = CASE WHEN status = 'activating' THEN 'live' ELSE status END,
                        updated_at = :now WHERE id = :id",
                    ['now' => $this->utc(), 'id' => $projectId]
                );
            } else {
                // Cancelled before it was ever activated: the restored shop is back in its preview, so activate it now
                $this->onOrderActivated((int) ($payload['order_id'] ?? 0));
            }

            return;
        }
        if ($action !== 'activate') {
            $this->db()->execute('UPDATE sites_project SET sync_error = NULL WHERE id = :id', ['id' => $projectId]);

            return;
        }
        $liveUrl = isset($res['live_url']) && is_string($res['live_url']) ? mb_substr($res['live_url'], 0, 255) : null;
        $slug = isset($res['slug']) && is_string($res['slug']) ? mb_substr($res['slug'], 0, 64) : null;
        // ShopNex confirmed: only now is the site live (H1). A project that moved on meanwhile (suspended, deleted) keeps
        // its newer status.
        $this->db()->execute(
            "UPDATE sites_project SET live_url = COALESCE(:l, live_url), slug = COALESCE(:s, slug), sync_error = NULL,
                status = CASE WHEN status = 'activating' THEN 'live' ELSE status END, updated_at = :now WHERE id = :id",
            ['l' => $liveUrl, 's' => $slug, 'now' => $this->utc(), 'id' => $projectId]
        );
    }

    /** @param array<string, mixed> $payload */
    private function enqueueJob(int $projectId, string $action, array $payload, string $error, int $seq = 0, ?string $key = null, int $delaySeconds = 60): void
    {
        $now = $this->utc();
        $this->db()->execute(
            "INSERT INTO sites_job (project_id, action, payload, status, attempts, last_error, next_attempt_at, created_at, updated_at, seq, idem_key)
             VALUES (:p, :a, :pl, 'pending', 0, :e, :next, :now, :now, :seq, :key)",
            [
                'seq' => $seq,
                'key' => $key,
                'p' => $projectId,
                'a' => $action,
                'pl' => (string) json_encode($payload, JSON_UNESCAPED_SLASHES),
                'e' => mb_substr($error, 0, 250),
                'next' => $this->utc($this->now() + $delaySeconds),
                'now' => $now,
            ]
        );
    }

    private function finishJob(int $jobId, string $status, int $attempts, ?string $error): void
    {
        $this->db()->execute(
            'UPDATE sites_job SET status = :s, attempts = :a, last_error = :e, updated_at = :now WHERE id = :id',
            ['s' => $status, 'a' => $attempts, 'e' => $error !== null ? mb_substr($error, 0, 250) : null, 'now' => $this->utc(), 'id' => $jobId]
        );
    }

    /**
     * Admin actions are synchronous so the admin sees the failure instead of getting a silent queue.
     *
     * @param array<string, mixed> $row
     */
    private function callShopnexNow(array $row, string $action): void
    {
        $shopId = (string) ($row['shopnex_shop_id'] ?? '');
        if ($shopId === '') {
            return;
        }
        try {
            $this->performRemote($row, $action, [], $action . '-' . $row['id'] . '-' . bin2hex(random_bytes(4)));
        } catch (ShopnexException $e) {
            throw $this->customerError($e);
        }
    }

    /**
     * Create the local row, then the ShopNex shop. When ShopNex refused the create (a definitive answer) the row is removed
     * again. When the outcome is unknown (timeout, 5xx, a lost answer) or the project number already has a shop, the row
     * is kept as a deleted marker and a reconcile job removes whatever ShopNex made under that number (M3), so no orphan
     * shop is left behind and the number is never handed out again.
     *
     * @param array{kind: string, category: string, name: string, prompt: string, language: string} $input
     * @param array{ref: string, email: string, name: string}|null $owner
     * @return array<string, mixed>
     */
    private function provisionPreview(array $input, ?int $clientId, ?array $owner, ?string $claimHash, ?string $ipHash): array
    {
        $hours = $this->getSettings()['preview_hours'];
        $now = $this->now();
        for ($try = 0; ; $try++) {
            [$id, $projectNo] = $this->insertPreviewRow($input, $clientId, $claimHash, $ipHash, $now, $hours);
            try {
                $shop = $this->shopnex()->createShop([
                    'project_no' => $projectNo,
                    'kind' => $input['kind'],
                    'category' => $input['category'],
                    'name' => $input['name'],
                    'prompt' => $input['prompt'],
                    'language' => $input['language'],
                    'currency' => 'BDT',
                    'trial_hours' => $hours,
                    'owner' => $owner,
                ], 'create-' . $projectNo);
            } catch (ShopnexException $e) {
                self::log($this->di, 'Sites create_preview failed for project_no ' . $projectNo . ': ' . $e->getErrorCode());
                if ($e->isRetryable() || $e->getErrorCode() === 'conflict') {
                    $this->markCreateOrphan($id, $projectNo, $e->getErrorCode());
                    // The number is taken by a shop this side lost track of: reconcile it and take a fresh number once
                    if (!$e->isRetryable() && $try === 0) {
                        continue;
                    }
                } else {
                    $this->db()->execute('DELETE FROM sites_project WHERE id = :id', ['id' => $id]);
                }
                throw $this->customerError($e);
            }
            break;
        }

        if ((string) ($shop['shop_id'] ?? '') === '') {
            $this->markCreateOrphan($id, $projectNo, 'no_shop_id');
            throw new InformationException('The site could not be created. Please try again in a minute.', null, self::ERR_UNAVAILABLE);
        }

        $expires = $this->parseIso((string) ($shop['trial_ends_at'] ?? ''));
        $this->db()->execute(
            'UPDATE sites_project SET shopnex_shop_id = :sid, slug = :slug, preview_url = :url, preview_expires_at = :exp, updated_at = :now WHERE id = :id',
            [
                'sid' => mb_substr((string) ($shop['shop_id'] ?? ''), 0, 64),
                'slug' => isset($shop['slug']) ? mb_substr((string) $shop['slug'], 0, 64) : null,
                'url' => isset($shop['preview_url']) ? mb_substr((string) $shop['preview_url'], 0, 255) : null,
                'exp' => $this->utc($expires ?? ($now + $hours * 3600)),
                'now' => $this->utc(),
                'id' => $id,
            ]
        );
        return $this->requireRow($id);
    }

    /**
     * @param array{kind: string, category: string, name: string, prompt: string, language: string} $input
     * @return array{0: int, 1: int} row id and project number
     */
    private function insertPreviewRow(array $input, ?int $clientId, ?string $claimHash, ?string $ipHash, int $now, int $hours): array
    {
        for ($attempt = 0; ; $attempt++) {
            $projectNo = $this->nextProjectNo();
            try {
                $this->db()->execute(
                    "INSERT INTO sites_project (client_id, project_no, kind, name, prompt, language, status, preview_expires_at, claim_token_hash, created_ip_hash, created_at, updated_at)
                     VALUES (:cid, :no, :kind, :name, :prompt, :lang, 'preview', :exp, :claim, :ip, :now, :now)",
                    [
                        'cid' => $clientId,
                        'no' => $projectNo,
                        'kind' => $input['kind'],
                        'name' => $input['name'],
                        'prompt' => $input['prompt'],
                        'lang' => $input['language'],
                        'exp' => $this->utc($now + $hours * 3600),
                        'claim' => $claimHash,
                        'ip' => $ipHash,
                        'now' => $this->utc($now),
                    ]
                );

                return [$this->db()->lastInsertId(), $projectNo];
            } catch (\Throwable $e) {
                if (!self::isDuplicateKey($e) || $attempt === 5) {
                    throw $e;
                }
            }
        }
    }

    /**
     * A create whose result is unknown (M3): the row stays as a hidden deleted marker (its project number is never reused)
     * and a reconcile job looks the number up on ShopNex once any request still in flight is surely over.
     */
    private function markCreateOrphan(int $id, int $projectNo, string $reason): void
    {
        $this->db()->execute(
            "UPDATE sites_project SET status = 'deleted', shopnex_shop_id = NULL, claim_token_hash = NULL,
                sync_error = :e, updated_at = :now WHERE id = :id",
            ['e' => mb_substr('create: outcome unknown (' . $reason . '), reconciling', 0, 250), 'now' => $this->utc(), 'id' => $id]
        );
        $this->enqueueJob($id, 'reconcile_create', ['project_no' => $projectNo], 'create ' . $reason, 0, 'reconcile-create-' . $projectNo, self::ORPHAN_GRACE_SECONDS);
    }

    /**
     * Reconciles one create whose answer was lost (M3), idempotently: whatever ShopNex holds under the project number is
     * removed when it is still a preview; a shop that is anything else is never touched and goes to staff instead.
     * Throws ShopnexException to be retried (or, when final, reported) by the job runner.
     *
     * @param array<string, mixed> $payload
     */
    private function reconcileCreate(int $projectId, array $payload): void
    {
        $projectNo = (int) ($payload['project_no'] ?? 0);
        if ($projectNo <= 0) {
            throw new ShopnexException('Reconcile job without a project number', 'validation_failed', 400, false);
        }
        $client = $this->shopnex();
        try {
            $shop = $client->findByProjectNo($projectNo);
        } catch (ShopnexException $e) {
            if ($e->getErrorCode() !== 'not_found') {
                throw $e;
            }
            $shop = null;
        }
        if ($shop !== null) {
            $shopId = (string) ($shop['shop_id'] ?? '');
            $status = (string) ($shop['status'] ?? '');
            if ($shopId === '' || !in_array($status, ['trial', 'expired'], true)) {
                throw new ShopnexException('ShopNex shop ' . $shopId . ' for project_no ' . $projectNo . ' is ' . $status . '; left for staff', 'conflict', 409, false);
            }
            try {
                $client->deleteShop($shopId, 'reconcile-delete-' . $projectNo);
            } catch (ShopnexException $e) {
                if ($e->getErrorCode() !== 'not_found') {
                    throw $e;
                }
            }
        }
        $this->db()->execute(
            "UPDATE sites_project SET sync_error = NULL, updated_at = :now WHERE id = :id AND status = 'deleted' AND (shopnex_shop_id IS NULL OR shopnex_shop_id = '')",
            ['now' => $this->utc(), 'id' => $projectId]
        );
    }

    /**
     * The other direction (M3): a paid project with no ShopNex shop linked. The shop is looked up by project number; when
     * it exists it is linked (and an activation still owed is run again), otherwise staff are told. A bounded batch per
     * run, and a project already flagged is not looked up again until staff clear it.
     *
     * @return array{linked: int, flagged: int}
     */
    public function reconcileUnlinked(int $limit = 10): array
    {
        $out = ['linked' => 0, 'flagged' => 0];
        if (!$this->isConfigured()) {
            return $out;
        }
        $rows = $this->db()->fetchAll(
            "SELECT * FROM sites_project WHERE status IN ('activating', 'live', 'suspended')
               AND (shopnex_shop_id IS NULL OR shopnex_shop_id = '') AND sync_error IS NULL ORDER BY id ASC LIMIT " . max(1, min(50, $limit))
        );
        foreach ($rows as $row) {
            $id = (int) $row['id'];
            try {
                $shop = $this->shopnex()->findByProjectNo((int) $row['project_no']);
            } catch (ShopnexException $e) {
                if ($e->isRetryable()) {
                    break;
                }
                $this->alertSyncFailure($id, 'reconcile', 'No ShopNex shop for project_no ' . (int) $row['project_no'] . ' (' . $e->getErrorCode() . ')', null);
                $out['flagged']++;

                continue;
            }
            $shopId = mb_substr((string) ($shop['shop_id'] ?? ''), 0, 64);
            if ($shopId === '') {
                continue;
            }
            $this->db()->execute(
                "UPDATE sites_project SET shopnex_shop_id = :sid, updated_at = :now WHERE id = :id AND (shopnex_shop_id IS NULL OR shopnex_shop_id = '')",
                ['sid' => $shopId, 'now' => $this->utc(), 'id' => $id]
            );
            $out['linked']++;
            if ((string) $row['status'] === 'activating' && (int) ($row['order_id'] ?? 0) > 0) {
                $this->onOrderActivated((int) $row['order_id']);
            } elseif ((string) $row['status'] === 'suspended') {
                $this->syncOrQueue($this->requireRow($id), 'suspend', []);
            }
        }

        return $out;
    }

    private function nextProjectNo(): int
    {
        $max = (int) $this->db()->fetchOne('SELECT COALESCE(MAX(project_no), 10000) FROM sites_project');

        return max(10000, $max) + random_int(1, 37);
    }

    /**
     * @param array<string, mixed> $data
     * @return array{kind: string, category: string, name: string, prompt: string, language: string}
     */
    private function validateCreateInput(array $data, bool $guest): array
    {
        $kind = strtolower(trim((string) ($data['kind'] ?? '')));
        if (!in_array($kind, self::KINDS, true)) {
            throw new InformationException('Please choose a site type.', null, self::ERR_VALIDATION);
        }
        $category = strtolower(trim((string) ($data['category'] ?? '')));
        if ($category === '') {
            $category = self::categoryForKind($kind);
        } elseif (!in_array($category, self::CATEGORIES, true)) {
            throw new InformationException('Please choose a valid website category.', null, self::ERR_VALIDATION);
        }
        $prompt = trim((string) ($data['prompt'] ?? ''));
        $len = mb_strlen($prompt);
        if ($len < 3 || $len > 2000) {
            throw new InformationException('Describe your business in 3 to 2000 characters.', null, self::ERR_VALIDATION);
        }
        $language = strtolower(trim((string) ($data['language'] ?? 'bn')));
        if (!in_array($language, self::LANGUAGES, true)) {
            throw new InformationException('Language must be bn or en.', null, self::ERR_VALIDATION);
        }
        $name = $this->validateName((string) ($data['name'] ?? ''));
        if ($name === '') {
            $name = trim(mb_substr(preg_replace('/\s+/u', ' ', $prompt) ?? $prompt, 0, 40));
        }

        return ['kind' => $kind, 'category' => $category, 'name' => $name, 'prompt' => $prompt, 'language' => $language];
    }

    /** The category a caller gets when it sends only the old `kind` */
    public static function categoryForKind(string $kind): string
    {
        return match ($kind) {
            'store' => 'ecommerce',
            'wordpress' => 'other',
            default => $kind,
        };
    }

    private function validateName(string $name): string
    {
        $name = trim(preg_replace('/[\x00-\x1F\x7F\s]+/u', ' ', $name) ?? '');
        if (mb_strlen($name) > 80) {
            throw new InformationException('The name can be at most 80 characters.', null, self::ERR_VALIDATION);
        }

        return $name;
    }

    private function validateDomain(string $domain): string
    {
        $domain = strtolower(trim($domain));
        if (preg_match(self::DOMAIN_REGEX, $domain) !== 1) {
            throw new InformationException('Enter a domain such as example.com.', null, self::ERR_VALIDATION);
        }

        return $domain;
    }

    /** @return array{ref: string, email: string, name: string} */
    private function ownerForClient(int $clientId): array
    {
        $c = $this->db()->fetchRow('SELECT email, first_name, last_name FROM client WHERE id = :id', ['id' => $clientId]);
        if ($c === null || trim((string) $c['email']) === '') {
            throw new InformationException('Your account needs an email address first.', null, self::ERR_VALIDATION);
        }
        $name = trim((string) ($c['first_name'] ?? '') . ' ' . (string) ($c['last_name'] ?? ''));

        return ['ref' => 'fb_client_' . $clientId, 'email' => (string) $c['email'], 'name' => $name !== '' ? $name : (string) $c['email']];
    }

    /** @return array<string, mixed> */
    private function requireOwnedRow(int $clientId, int $id): array
    {
        $row = $clientId > 0 && $id > 0
            ? $this->db()->fetchRow('SELECT * FROM sites_project WHERE id = :id AND client_id = :cid', ['id' => $id, 'cid' => $clientId])
            : null;
        if ($row === null || (string) $row['status'] === 'deleted') {
            throw new InformationException('Site not found', null, self::ERR_NOT_FOUND);
        }

        return $row;
    }

    /** @return array<string, mixed> */
    private function requireRow(int $id): array
    {
        $row = $this->requireRowOrNull($id);
        if ($row === null) {
            throw new InformationException('Site not found', null, self::ERR_NOT_FOUND);
        }

        return $row;
    }

    /** @return array<string, mixed>|null */
    private function requireRowOrNull(int $id): ?array
    {
        return $id > 0 ? $this->db()->fetchRow('SELECT * FROM sites_project WHERE id = :id', ['id' => $id]) : null;
    }

    private function setStatus(int $id, string $status): void
    {
        $this->db()->execute('UPDATE sites_project SET status = :s, updated_at = :now WHERE id = :id', ['s' => $status, 'now' => $this->utc(), 'id' => $id]);
    }

    /** @param array<string, mixed> $row */
    private function effectiveStatus(array $row): string
    {
        $status = (string) $row['status'];
        if ($status === 'preview') {
            $exp = $this->parseSql((string) ($row['preview_expires_at'] ?? ''));
            if ($exp !== null && $exp < $this->now()) {
                return 'expired';
            }
        }

        return $status;
    }

    /**
     * @param array<string, mixed> $row
     * @return array<string, mixed>
     */
    private function toApi(array $row): array
    {
        $status = $this->effectiveStatus($row);
        $exp = $this->parseSql((string) ($row['preview_expires_at'] ?? ''));
        $hoursLeft = null;
        if ($status === 'preview' && $exp !== null) {
            $hoursLeft = max(0, (int) ceil(($exp - $this->now()) / 3600));
        }
        $planRaw = (string) ($row['plan'] ?? '');

        return [
            'id' => (int) $row['id'],
            'project_no' => (int) $row['project_no'],
            'name' => (string) $row['name'],
            'kind' => (string) $row['kind'],
            'status' => $status,
            'preview_url' => self::nullIfEmpty($row['preview_url'] ?? null),
            'live_url' => self::nullIfEmpty($row['live_url'] ?? null),
            'domain' => self::nullIfEmpty($row['domain'] ?? null),
            'domain_status' => (string) ($row['domain_status'] ?? 'none'),
            'plan' => in_array($planRaw, self::PLANS, true) ? $planRaw : null,
            'order_id' => (int) ($row['order_id'] ?? 0) > 0 ? (int) $row['order_id'] : null,
            'preview_expires_at' => $exp !== null && $status === 'preview' ? gmdate('Y-m-d\TH:i:s\Z', $exp) : null,
            'hours_left' => $hoursLeft,
            'thumbnail_url' => self::nullIfEmpty($row['thumbnail_url'] ?? null),
            'created_at' => $this->isoFromSql((string) $row['created_at']),
            'updated_at' => $this->isoFromSql((string) $row['updated_at']),
        ];
    }

    private function customerError(ShopnexException $e): InformationException
    {
        if ($e->isRetryable()) {
            return new InformationException('The site service is busy. Please try again in a minute.', null, self::ERR_UNAVAILABLE);
        }
        $code = match ($e->getErrorCode()) {
            'limit_reached' => self::ERR_LIMIT,
            'not_found' => self::ERR_NOT_FOUND,
            'conflict' => self::ERR_STATE,
            'validation_failed' => self::ERR_VALIDATION,
            default => self::ERR_UNAVAILABLE,
        };
        $message = match ($code) {
            self::ERR_LIMIT => 'Your plan limit has been reached.',
            self::ERR_NOT_FOUND => 'Site not found',
            self::ERR_STATE => 'This action is not possible in the current state of the site.',
            self::ERR_VALIDATION => 'Some details are not valid. Please check and try again.',
            default => 'The site service could not complete this. Please try again later.',
        };

        return new InformationException($message, null, $code);
    }

    private function verifyTurnstile(string $token, string $ip): bool
    {
        $secret = $this->getSettings()['turnstile_secret'];
        if ($secret === '' || $token === '' || strlen($token) > 2048) {
            return false;
        }
        $body = http_build_query(['secret' => $secret, 'response' => $token, 'remoteip' => $ip]);
        $res = $this->transport()->request('POST', self::TURNSTILE_URL, ['Content-Type: application/x-www-form-urlencoded', 'Accept: application/json'], $body, 10, 5);
        if ($res['error'] !== null || $res['status'] !== 200) {
            return false;
        }
        $decoded = json_decode($res['body'], true);

        return is_array($decoded) && ($decoded['success'] ?? false) === true;
    }

    private function saveUsageDay(int $projectId, string $day, int $builds, int $edits): void
    {
        $sql = $this->db()->isSqlite()
            ? 'INSERT INTO sites_usage (project_id, day, ai_builds, ai_edits) VALUES (:p, :d, :b, :e)
               ON CONFLICT(project_id, day) DO UPDATE SET ai_builds = excluded.ai_builds, ai_edits = excluded.ai_edits'
            : 'INSERT INTO sites_usage (project_id, day, ai_builds, ai_edits) VALUES (:p, :d, :b, :e)
               ON DUPLICATE KEY UPDATE ai_builds = VALUES(ai_builds), ai_edits = VALUES(ai_edits)';
        $this->db()->execute($sql, ['p' => $projectId, 'd' => $day, 'b' => $builds, 'e' => $edits]);
    }

    /** @return list<array{day: string, ai_builds: int, ai_edits: int}> */
    private function usageHistory(int $projectId): array
    {
        $rows = $this->db()->fetchAll(
            'SELECT day, ai_builds, ai_edits FROM sites_usage WHERE project_id = :p ORDER BY day DESC LIMIT 14',
            ['p' => $projectId]
        );

        return array_map(
            static fn (array $r): array => ['day' => substr((string) $r['day'], 0, 10), 'ai_builds' => (int) $r['ai_builds'], 'ai_edits' => (int) $r['ai_edits']],
            array_reverse($rows)
        );
    }

    /** @param mixed $records @return list<array{type: string, name: string, value: string}> */
    private function normalizeRecords(mixed $records): array
    {
        $out = [];
        foreach (is_array($records) ? $records : [] as $r) {
            if (!is_array($r)) {
                continue;
            }
            $type = strtoupper((string) ($r['type'] ?? ''));
            if (!in_array($type, ['A', 'CNAME', 'TXT'], true)) {
                continue;
            }
            $out[] = ['type' => $type, 'name' => mb_substr((string) ($r['name'] ?? ''), 0, 190), 'value' => mb_substr((string) ($r['value'] ?? ''), 0, 255)];
        }

        return $out;
    }

    private function normalizeDomainStatus(string $status): string
    {
        return in_array($status, ['pending', 'verified', 'failed'], true) ? $status : 'pending';
    }

    private function assertShopnexUrl(string $url, bool $allowHttp): void
    {
        $parts = parse_url($url);
        $scheme = is_array($parts) ? strtolower((string) ($parts['scheme'] ?? '')) : '';
        $path = is_array($parts) ? (string) ($parts['path'] ?? '') : '';
        $ok = is_array($parts) && ($scheme === 'https' || ($scheme === 'http' && $allowHttp))
            && (string) ($parts['host'] ?? '') !== '' && ($path === '' || $path === '/')
            && !isset($parts['query'], $parts['fragment'], $parts['user']);
        if (!$ok) {
            throw new InformationException('The ShopNex URL must be an https address such as https://app.example.com', null, self::ERR_VALIDATION);
        }
    }

    /** @return list<int> */
    private function parseIdList(mixed $raw): array
    {
        if (is_string($raw)) {
            $raw = preg_split('/[\s,;]+/', $raw) ?: [];
        }
        $out = [];
        foreach (is_array($raw) ? $raw : [] as $v) {
            $s = trim((string) $v);
            if ($s === '') {
                continue;
            }
            if (!ctype_digit($s) || (int) $s <= 0) {
                throw new InformationException('The allowlist must contain client ids (numbers) only.', null, self::ERR_VALIDATION);
            }
            $out[(int) $s] = (int) $s;
        }

        return array_values($out);
    }

    private function toBool(mixed $v): bool
    {
        return filter_var($v, FILTER_VALIDATE_BOOLEAN);
    }

    private function validDate(string $s): ?string
    {
        $s = trim($s);
        if (preg_match('/^\d{4}-\d{2}-\d{2}$/', $s) !== 1) {
            return null;
        }
        $d = \DateTimeImmutable::createFromFormat('Y-m-d', $s);

        return $d !== false && $d->format('Y-m-d') === $s ? $s : null;
    }

    private function ensureProductCategory(object $api): int
    {
        $id = $this->db()->fetchOne("SELECT id FROM product_category WHERE title = 'Websites' ORDER BY id ASC LIMIT 1");
        if ($id !== null && (int) $id > 0) {
            return (int) $id;
        }

        return (int) $api->product_category_create(['title' => 'Websites']);
    }

    private function shopnex(): ShopnexClient
    {
        $s = $this->getSettings();

        return new ShopnexClient($this->transport(), (string) $s['shopnex_url'], (string) $s['shopnex_secret'], $this->clock);
    }

    private function transport(): HttpTransportInterface
    {
        if ($this->transport === null) {
            $this->transport = new CurlHttpTransport($this->getSettings()['allow_http'] === true);
        }

        return $this->transport;
    }

    private function db(): DbInterface
    {
        if ($this->db !== null) {
            return $this->db;
        }
        if ($this->di !== null && isset($this->di['em']) && method_exists($this->di['em'], 'getConnection')) {
            $this->db = new DbalDb($this->di['em']->getConnection());

            return $this->db;
        }

        throw new InformationException('Database is unavailable.', null, 500);
    }

    private function now(): int
    {
        return $this->clock !== null ? ($this->clock)() : time();
    }

    private function utc(?int $ts = null): string
    {
        return gmdate('Y-m-d H:i:s', $ts ?? $this->now());
    }

    private function parseSql(string $s): ?int
    {
        if ($s === '') {
            return null;
        }
        $d = \DateTimeImmutable::createFromFormat('Y-m-d H:i:s', substr($s, 0, 19), new \DateTimeZone('UTC'));

        return $d !== false ? $d->getTimestamp() : null;
    }

    private function parseIso(string $s): ?int
    {
        if ($s === '') {
            return null;
        }
        try {
            return (new \DateTimeImmutable($s))->getTimestamp();
        } catch (\Throwable) {
            return null;
        }
    }

    private function isoFromSql(string $s): string
    {
        $ts = $this->parseSql($s);

        return $ts !== null ? gmdate('Y-m-d\TH:i:s\Z', $ts) : '';
    }

    private static function nullIfEmpty(mixed $v): ?string
    {
        $s = (string) ($v ?? '');

        return $s === '' ? null : $s;
    }

    private static function isDuplicateKey(\Throwable $e): bool
    {
        $m = strtolower($e->getMessage());

        return str_contains($m, 'duplicate') || str_contains($m, 'unique constraint') || str_contains($m, 'unique failed');
    }

    private static function log(?Container $di, string $message): void
    {
        if ($di !== null && isset($di['logger'])) {
            try {
                $di['logger']->setChannel('sites')->warning($message);

                return;
            } catch (\Throwable) {
                error_log($message);

                return;
            }
        }
        error_log($message);
    }
}
