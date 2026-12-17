<?php

declare(strict_types=1);

/**
 * FOSSBilling Sites Module - cURL transport (HTTPS only unless explicitly relaxed for local testing)
 *
 * @copyright SoftoChain (https://softochain.com)
 * @license   Apache-2.0
 */

namespace Box\Mod\Sites\Shopnex;

final class CurlHttpTransport implements HttpTransportInterface
{
    public function __construct(private readonly bool $allowPlainHttp = false)
    {
    }

    public function request(
        string $method,
        string $url,
        array $headers = [],
        string $body = '',
        int $timeoutSeconds = 15,
        int $connectTimeoutSeconds = 5
    ): array {
        $failure = static fn (string $message): array => ['status' => 0, 'headers' => [], 'body' => '', 'error' => $message];

        if (!function_exists('curl_init')) {
            return $failure('The PHP curl extension is not available');
        }

        $method = strtoupper(trim($method));
        $respHeaders = [];
        $ch = curl_init();
        if ($ch === false) {
            return $failure('Failed to initialize cURL handle');
        }

        $opts = [
            CURLOPT_URL => $url,
            CURLOPT_CUSTOMREQUEST => $method,
            CURLOPT_HTTPHEADER => $headers,
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_TIMEOUT => max(1, $timeoutSeconds),
            CURLOPT_CONNECTTIMEOUT => max(1, min($timeoutSeconds, $connectTimeoutSeconds)),
            CURLOPT_FOLLOWLOCATION => false,
            CURLOPT_SSL_VERIFYPEER => true,
            CURLOPT_SSL_VERIFYHOST => 2,
            CURLOPT_PROTOCOLS => $this->allowPlainHttp ? (CURLPROTO_HTTPS | CURLPROTO_HTTP) : CURLPROTO_HTTPS,
            CURLOPT_USERAGENT => 'SoftoChain-Sites/1.0',
            CURLOPT_HEADERFUNCTION => static function ($handle, string $line) use (&$respHeaders): int {
                $parts = explode(':', $line, 2);
                if (count($parts) === 2 && trim($parts[0]) !== '') {
                    $respHeaders[strtolower(trim($parts[0]))] = trim($parts[1]);
                }

                return strlen($line);
            },
        ];
        if ($body !== '' || in_array($method, ['POST', 'PUT', 'PATCH'], true)) {
            $opts[CURLOPT_POSTFIELDS] = $body;
        }

        curl_setopt_array($ch, $opts);
        $rawBody = curl_exec($ch);
        $status = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);
        $error = curl_error($ch);
        curl_close($ch);

        if ($error === '' && $status === 0) {
            $error = 'Empty response';
        }

        return [
            'status' => $status,
            'headers' => $respHeaders,
            'body' => is_string($rawBody) ? $rawBody : '',
            'error' => $error !== '' ? $error : null,
        ];
    }
}
