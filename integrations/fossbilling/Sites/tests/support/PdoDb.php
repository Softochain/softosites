<?php

declare(strict_types=1);

namespace Box\Mod\Sites\Tests;

use Box\Mod\Sites\Db\DbInterface;
use Box\Mod\Sites\Db\NamedParams;

/** In-memory SQLite stand-in for the DBAL connection; uses the same NamedParams rewrite as production. */
final class PdoDb implements DbInterface
{
    public readonly \PDO $pdo;

    public function __construct()
    {
        $this->pdo = new \PDO('sqlite::memory:');
        $this->pdo->setAttribute(\PDO::ATTR_ERRMODE, \PDO::ERRMODE_EXCEPTION);
        $this->pdo->setAttribute(\PDO::ATTR_DEFAULT_FETCH_MODE, \PDO::FETCH_ASSOC);
        $this->pdo->setAttribute(\PDO::ATTR_EMULATE_PREPARES, false);
    }

    public function isSqlite(): bool
    {
        return true;
    }

    public function fetchOne(string $sql, array $params = []): mixed
    {
        $row = $this->run($sql, $params)->fetch(\PDO::FETCH_NUM);

        return is_array($row) ? $row[0] : null;
    }

    public function fetchRow(string $sql, array $params = []): ?array
    {
        $row = $this->run($sql, $params)->fetch();

        return is_array($row) ? $row : null;
    }

    public function fetchAll(string $sql, array $params = []): array
    {
        return $this->run($sql, $params)->fetchAll();
    }

    public function execute(string $sql, array $params = []): int
    {
        return $this->run($sql, $params)->rowCount();
    }

    public function lastInsertId(): int
    {
        return (int) $this->pdo->lastInsertId();
    }

    /** @param array<string, mixed> $params */
    private function run(string $sql, array $params): \PDOStatement
    {
        [$q, $p] = NamedParams::expand($sql, $params);
        $stmt = $this->pdo->prepare($q);
        foreach ($p as $k => $v) {
            $stmt->bindValue(':' . $k, $v, is_int($v) ? \PDO::PARAM_INT : ($v === null ? \PDO::PARAM_NULL : \PDO::PARAM_STR));
        }
        $stmt->execute();

        return $stmt;
    }
}
