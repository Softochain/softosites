<?php

declare(strict_types=1);

namespace FOSSBilling {
    interface InjectionAwareInterface
    {
        public function setDi(\Pimple\Container $di): void;

        public function getDi(): ?\Pimple\Container;
    }

    class InformationException extends \Exception
    {
        /** @param array<string, mixed>|null $variables */
        public function __construct(string $message = '', ?array $variables = null, int|string $code = 0, bool $protected = false)
        {
            parent::__construct($message, (int) $code);
        }
    }
}

namespace FOSSBilling\Api {
    abstract class AbstractApi
    {
        protected ?\Pimple\Container $di = null;
        protected mixed $service = null;
        protected mixed $identity = null;

        public function setDi(\Pimple\Container $di): void
        {
            $this->di = $di;
        }

        public function setService(mixed $service): void
        {
            $this->service = $service;
        }

        public function setIdentity(mixed $identity): void
        {
            $this->identity = $identity;
        }

        public function getService(): mixed
        {
            return $this->service;
        }

        public function getIdentity(): mixed
        {
            return $this->identity;
        }
    }
}

namespace {
    class Box_Event
    {
        /** @param array<string, mixed> $params */
        public function __construct(private readonly \Pimple\Container $di, private readonly array $params)
        {
        }

        public function getDi(): \Pimple\Container
        {
            return $this->di;
        }

        /** @return array<string, mixed> */
        public function getParameters(): array
        {
            return $this->params;
        }
    }

    class Box_App
    {
    }
}
