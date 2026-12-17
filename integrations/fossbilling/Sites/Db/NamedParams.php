<?php

declare(strict_types=1);

/**
 * FOSSBilling Sites Module - makes every named parameter unique
 *
 * PDO with native prepared statements rejects a named placeholder that appears twice. Queries in this module may reuse a
 * name (for example :now), so each repeat is renamed (:now, :now__2) and its value copied.
 *
 * @copyright SoftoChain (https://softochain.com)
 * @license   Apache-2.0
 */

namespace Box\Mod\Sites\Db;

final class NamedParams
{
    /**
     * @param array<string, mixed> $params
     * @return array{0: string, 1: array<string, mixed>}
     */
    public static function expand(string $sql, array $params): array
    {
        $clean = [];
        foreach ($params as $key => $value) {
            $clean[ltrim((string) $key, ':')] = $value;
        }

        $seen = [];
        $out = [];
        $rewritten = preg_replace_callback(
            '/(?<![:\w]):([A-Za-z_][A-Za-z0-9_]*)/',
            static function (array $m) use (&$seen, &$out, $clean): string {
                $name = $m[1];
                if (!array_key_exists($name, $clean)) {
                    throw new \InvalidArgumentException('Missing SQL parameter :' . $name);
                }
                $seen[$name] = ($seen[$name] ?? 0) + 1;
                $unique = $seen[$name] === 1 ? $name : $name . '__' . $seen[$name];
                $out[$unique] = $clean[$name];

                return ':' . $unique;
            },
            $sql
        );

        return [$rewritten ?? $sql, $out];
    }
}
