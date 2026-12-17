<?php

declare(strict_types=1);

namespace Box\Mod\Sites\Tests;

use Box\Mod\Sites\Shopnex\HttpTransportInterface;

/** Records every request and answers through a callable. */
final class FakeTransport implements HttpTransportInterface
{
    /** @var list<array{method: string, url: string, headers: array<int, string>, body: string, timeout: int, connect: int}> */
    public array $requests = [];

    /** @var callable(string, string, array<int, string>, string): array{status: int, headers: array<string, string>, body: string, error: ?string} */
    private $handler;

    /** @param callable(string, string, array<int, string>, string): array{status: int, headers: array<string, string>, body: string, error: ?string} $handler */
    public function __construct(callable $handler)
    {
        $this->handler = $handler;
    }

    public function request(string $method, string $url, array $headers = [], string $body = '', int $timeoutSeconds = 15, int $connectTimeoutSeconds = 5): array
    {
        $this->requests[] = ['method' => $method, 'url' => $url, 'headers' => $headers, 'body' => $body, 'timeout' => $timeoutSeconds, 'connect' => $connectTimeoutSeconds];

        return ($this->handler)($method, $url, $headers, $body);
    }

    public function last(): array
    {
        return $this->requests[array_key_last($this->requests)];
    }

    /** @return array<string, string> */
    public static function headerMap(array $headers): array
    {
        $map = [];
        foreach ($headers as $line) {
            [$k, $v] = array_pad(explode(':', $line, 2), 2, '');
            $map[strtolower(trim($k))] = trim($v);
        }

        return $map;
    }
}
