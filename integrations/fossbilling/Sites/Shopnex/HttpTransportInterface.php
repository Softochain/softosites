<?php

declare(strict_types=1);

/**
 * FOSSBilling Sites Module - HTTP transport interface
 *
 * @copyright SoftoChain (https://softochain.com)
 * @license   Apache-2.0
 */

namespace Box\Mod\Sites\Shopnex;

interface HttpTransportInterface
{
    /**
     * Execute one HTTP request. Implementations must never throw: transport failures are returned in 'error'.
     *
     * @param array<int, string> $headers header lines ('Name: value')
     * @return array{status: int, headers: array<string, string>, body: string, error: ?string}
     */
    public function request(
        string $method,
        string $url,
        array $headers = [],
        string $body = '',
        int $timeoutSeconds = 15,
        int $connectTimeoutSeconds = 5
    ): array;
}
