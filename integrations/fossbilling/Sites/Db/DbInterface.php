<?php

declare(strict_types=1);

/**
 * FOSSBilling Sites Module - minimal database access used by the service
 *
 * @copyright SoftoChain (https://softochain.com)
 * @license   Apache-2.0
 */

namespace Box\Mod\Sites\Db;

interface DbInterface
{
    public function isSqlite(): bool;

    /** @param array<string, mixed> $params named parameters (':name' keys or plain names) */
    public function fetchOne(string $sql, array $params = []): mixed;

    /**
     * @param array<string, mixed> $params
     * @return array<string, mixed>|null
     */
    public function fetchRow(string $sql, array $params = []): ?array;

    /**
     * @param array<string, mixed> $params
     * @return list<array<string, mixed>>
     */
    public function fetchAll(string $sql, array $params = []): array;

    /**
     * Run INSERT/UPDATE/DELETE/DDL and return the number of affected rows.
     *
     * @param array<string, mixed> $params
     */
    public function execute(string $sql, array $params = []): int;

    public function lastInsertId(): int;
}
