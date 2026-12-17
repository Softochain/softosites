<?php

declare(strict_types=1);

/**
 * FOSSBilling Sites Module - ShopNex API failure
 *
 * @copyright SoftoChain (https://softochain.com)
 * @license   Apache-2.0
 */

namespace Box\Mod\Sites\Shopnex;

final class ShopnexException extends \RuntimeException
{
    public function __construct(
        string $message,
        private readonly string $errorCode,
        private readonly int $httpStatus,
        private readonly bool $retryable
    ) {
        parent::__construct($message, $httpStatus);
    }

    /** Machine code from the ShopNex error envelope, or 'unavailable' for transport/5xx failures. */
    public function getErrorCode(): string
    {
        return $this->errorCode;
    }

    public function getHttpStatus(): int
    {
        return $this->httpStatus;
    }

    /** True when the same request may succeed later (ShopNex down, timeout, 429, 5xx). */
    public function isRetryable(): bool
    {
        return $this->retryable;
    }
}
