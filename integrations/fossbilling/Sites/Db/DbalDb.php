<?php

declare(strict_types=1);

/**
 * FOSSBilling Sites Module - database access through the Doctrine DBAL connection FOSSBilling already holds
 *
 * @copyright SoftoChain (https://softochain.com)
 * @license   Apache-2.0
 */

namespace Box\Mod\Sites\Db;

final class DbalDb implements DbInterface
{
    /** @param object $connection Doctrine\DBAL\Connection */
    public function __construct(private readonly object $connection)
    {
    }

    public function isSqlite(): bool
    {
        if (method_exists($this->connection, 'getDatabasePlatform')) {
            return str_contains(strtolower(get_class($this->connection->getDatabasePlatform())), 'sqlite');
        }

        return false;
    }

    public function fetchOne(string $sql, array $params = []): mixed
    {
        [$q, $p] = NamedParams::expand($sql, $params);
        $value = $this->connection->fetchOne($q, $p);

        return $value !== false ? $value : null;
    }

    public function fetchRow(string $sql, array $params = []): ?array
    {
        [$q, $p] = NamedParams::expand($sql, $params);
        $row = $this->connection->fetchAssociative($q, $p);

        return is_array($row) ? $row : null;
    }

    public function fetchAll(string $sql, array $params = []): array
    {
        [$q, $p] = NamedParams::expand($sql, $params);
        $rows = $this->connection->fetchAllAssociative($q, $p);

        return is_array($rows) ? array_values($rows) : [];
    }

    public function execute(string $sql, array $params = []): int
    {
        [$q, $p] = NamedParams::expand($sql, $params);

        return (int) $this->connection->executeStatement($q, $p);
    }

    public function lastInsertId(): int
    {
        return (int) $this->connection->lastInsertId();
    }
}
