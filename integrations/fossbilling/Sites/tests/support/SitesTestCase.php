<?php

declare(strict_types=1);

namespace Box\Mod\Sites\Tests;

use Box\Mod\Sites\Service;
use PHPUnit\Framework\TestCase;
use Pimple\Container;

final class FakeLogger
{
    /** @var list<string> */
    public array $warnings = [];

    public function setChannel(string $channel): self
    {
        return $this;
    }

    public function warning(string $message): void
    {
        $this->warnings[] = $message;
    }
}

final class FakeExtension
{
    /** @var array<string, mixed> */
    public array $config = [];

    /** @return array<string, mixed> */
    public function getConfig(string $ext): array
    {
        return $this->config + ['ext' => $ext];
    }

    /** @param array<string, mixed> $data */
    public function setConfig(array $data): bool
    {
        $this->config = $data;

        return true;
    }
}

/** Stands in for the FOSSBilling Staff service: allows everything unless a module/key pair is denied. */
final class FakeStaff
{
    /** @var list<string> "module:key" pairs that are refused */
    public array $denied = [];
    /** @var list<string> */
    public array $checked = [];

    public function checkPermissionsAndThrowException(string $module, ?string $key = null, mixed $constraint = null, mixed $member = null): bool
    {
        $this->checked[] = $module . ':' . (string) $key;
        if (in_array($module . ':' . (string) $key, $this->denied, true)) {
            throw new \FOSSBilling\InformationException('You do not have permission to perform this action', [], 403);
        }

        return true;
    }
}

/** Mimics the product calls of the FOSSBilling admin API against the test database. */
final class FakeAdminApi
{
    public int $prepared = 0;

    public function __construct(private readonly PdoDb $db)
    {
    }

    /** @param array<string, mixed> $d */
    public function product_category_create(array $d): int
    {
        $this->db->execute('INSERT INTO product_category (title) VALUES (:t)', ['t' => $d['title']]);

        return $this->db->lastInsertId();
    }

    /** @param array<string, mixed> $d */
    public function product_prepare(array $d): int
    {
        ++$this->prepared;
        $this->db->execute("INSERT INTO product (title, type, status, config) VALUES (:t, :ty, 'enabled', '')", ['t' => $d['title'], 'ty' => $d['type']]);

        return $this->db->lastInsertId();
    }

    /** @param array<string, mixed> $d */
    public function product_update(array $d): bool
    {
        $this->db->execute('UPDATE product SET status = :s, config = :c WHERE id = :id', ['s' => $d['status'], 'c' => json_encode($d['config']), 'id' => $d['id']]);

        return true;
    }
}

abstract class SitesTestCase extends TestCase
{
    protected const string SECRET = 'unit-test-shared-secret-0123456789';

    protected PdoDb $db;
    protected Service $service;
    protected Container $di;
    protected FakeLogger $logger;
    protected FakeExtension $ext;
    protected FakeStaff $staff;
    protected ShopnexSim $shopnex;
    protected FakeTransport $transport;
    protected int $now = 1760000000;

    /** Extra responses by URL prefix, used for Turnstile. @var array<string, callable> */
    protected array $routes = [];

    protected function setUp(): void
    {
        $this->db = new PdoDb();
        foreach ([
            'CREATE TABLE client (id INTEGER PRIMARY KEY, email TEXT, first_name TEXT, last_name TEXT)',
            'CREATE TABLE client_order (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER, product_id INTEGER, config TEXT, status TEXT)',
            'CREATE TABLE product_category (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT)',
            'CREATE TABLE product_payment (id INTEGER PRIMARY KEY, type TEXT, once_price REAL, m_price REAL, m_enabled INTEGER, q_price REAL, q_enabled INTEGER, a_price REAL, a_enabled INTEGER)',
            'CREATE TABLE product (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT, type TEXT, status TEXT, config TEXT, product_payment_id INTEGER)',
            'CREATE TABLE currency (id INTEGER PRIMARY KEY, code TEXT, is_default INTEGER)',
        ] as $sql) {
            $this->db->execute($sql);
        }
        $this->db->execute("INSERT INTO currency (id, code, is_default) VALUES (1, 'BDT', 1)");
        $this->db->execute("INSERT INTO client (id, email, first_name, last_name) VALUES (7, 'rahim@example.test', 'Rahim', 'Uddin'), (8, 'karim@example.test', 'Karim', 'Ali')");

        $this->shopnex = new ShopnexSim(self::SECRET);
        $this->shopnex->clock = fn (): int => $this->now;
        $this->transport = new FakeTransport(function (string $method, string $url, array $headers, string $body): array {
            foreach ($this->routes as $prefix => $handler) {
                if (str_starts_with($url, $prefix)) {
                    return $handler($method, $url, $headers, $body);
                }
            }

            return $this->shopnex->handle($method, $url, $headers, $body);
        });

        $this->ext = new FakeExtension();
        $this->logger = new FakeLogger();
        $this->di = new Container();
        $this->staff = new FakeStaff();
        $this->di['mod_service'] = $this->di->protect(fn (string $name): object => match ($name) {
            'Extension' => $this->ext,
            'Staff' => $this->staff,
            default => $this->service,
        });
        $this->di['logger'] = fn (): FakeLogger => $this->logger;
        $this->di['api_admin'] = fn (): FakeAdminApi => new FakeAdminApi($this->db);

        $this->service = $this->newService();
        $this->service->install();
    }

    protected function newService(): Service
    {
        $service = new Service();
        $service->setDi($this->di);
        $service->setDb($this->db);
        $service->setHttpTransport($this->transport);
        $service->setClock(fn (): int => $this->now);

        return $service;
    }

    /** @param array<string, mixed> $overrides */
    protected function configure(array $overrides = []): void
    {
        $this->ext->config = $overrides + [
            'ext' => Service::EXT,
            'enabled' => true,
            'rollout' => 'allowlist',
            'allowlist' => [7],
            'public_build' => false,
            'shopnex_url' => 'https://app.shopnex.test',
            'shopnex_secret' => self::SECRET,
            'turnstile_secret' => 'ts-secret',
            'preview_hours' => 24,
        ];
        $this->service = $this->newService();
    }

    /** @return array<string, mixed> */
    protected function create(int $clientId = 7, string $kind = 'store', string $prompt = 'আমার কাপড়ের দোকান'): array
    {
        return $this->service->createPreviewForClient($clientId, ['kind' => $kind, 'prompt' => $prompt, 'name' => 'Rong Bazar']);
    }

    protected function insertPlanProduct(string $plan = 'business', float $price = 3990.0): int
    {
        $this->db->execute("INSERT INTO product_payment (type, a_price, a_enabled) VALUES ('recurrent', :p, 1)", ['p' => $price]);
        $pay = $this->db->lastInsertId();
        $this->db->execute("INSERT INTO product (title, type, status, config, product_payment_id) VALUES (:t, 'custom', 'enabled', :c, :pp)", [
            't' => 'Plan ' . $plan,
            'c' => json_encode(['sites_plan' => $plan, 'sites_features' => ['One', 'Two']]),
            'pp' => $pay,
        ]);

        return $this->db->lastInsertId();
    }

    protected function insertOrder(int $clientId, int $productId, array $config): int
    {
        $this->db->execute("INSERT INTO client_order (client_id, product_id, config, status) VALUES (:c, :p, :cfg, 'active')", ['c' => $clientId, 'p' => $productId, 'cfg' => json_encode($config)]);

        return $this->db->lastInsertId();
    }

    protected function fireOrderEvent(string $hook, int $orderId): void
    {
        Service::$hook(new \Box_Event($this->di, ['id' => $orderId]));
    }

    /** @return array<string, mixed> */
    protected function project(int $id): array
    {
        return $this->db->fetchRow('SELECT * FROM sites_project WHERE id = :id', ['id' => $id]) ?? [];
    }
}
