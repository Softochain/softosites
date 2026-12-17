<?php

declare(strict_types=1);

namespace Box\Mod\Sites\Tests;

use FOSSBilling\InformationException;

final class ServiceFlagTest extends SitesTestCase
{
    public function testEverythingIsOffByDefault(): void
    {
        self::assertFalse($this->service->isEnabled());
        self::assertFalse($this->service->isEnabledForClient(7));
        self::assertFalse($this->service->isPublicBuildEnabled());
        self::assertSame(['enabled' => false, 'new_until' => null], $this->service->clientFlag(7));
    }

    public function testEnabledButNotConfiguredStaysOff(): void
    {
        $this->configure(['shopnex_secret' => '']);
        self::assertFalse($this->service->isEnabled());
        self::assertFalse($this->service->isEnabledForClient(7));
    }

    public function testAllowlistRolloutOnlyShowsToListedClients(): void
    {
        $this->configure(['allowlist' => [7, '9']]);
        self::assertTrue($this->service->isEnabledForClient(7));
        self::assertTrue($this->service->isEnabledForClient(9));
        self::assertFalse($this->service->isEnabledForClient(8));
        self::assertFalse($this->service->isEnabledForClient(0));
    }

    public function testEmptyAllowlistDoesNotMeanEveryone(): void
    {
        $this->configure(['allowlist' => []]);
        self::assertFalse($this->service->isEnabledForClient(7));
    }

    public function testEveryoneRollout(): void
    {
        $this->configure(['rollout' => 'everyone', 'allowlist' => []]);
        self::assertTrue($this->service->isEnabledForClient(8));
    }

    public function testMasterSwitchOverridesAllowlist(): void
    {
        $this->configure(['enabled' => false]);
        self::assertFalse($this->service->isEnabledForClient(7));
    }

    public function testUnknownRolloutValueFallsBackToTheSafeAllowlist(): void
    {
        $this->configure(['rollout' => 'yes please', 'allowlist' => []]);
        self::assertFalse($this->service->isEnabledForClient(7));
    }

    public function testPublicBuildNeedsBothSwitches(): void
    {
        $this->configure(['public_build' => true]);
        self::assertTrue($this->service->isPublicBuildEnabled());
        $this->configure(['public_build' => true, 'enabled' => false]);
        self::assertFalse($this->service->isPublicBuildEnabled());
    }

    public function testClientFlagCarriesNewBadgeDateOnlyWhenEnabled(): void
    {
        $this->configure(['new_until' => '2027-01-16']);
        self::assertSame(['enabled' => true, 'new_until' => '2027-01-16'], $this->service->clientFlag(7));
        self::assertSame(['enabled' => false, 'new_until' => null], $this->service->clientFlag(8));
    }

    public function testRequireEnabledThrowsCode7101(): void
    {
        $this->configure();
        try {
            $this->service->requireEnabledForClient(8);
            self::fail('expected exception');
        } catch (InformationException $e) {
            self::assertSame(7101, $e->getCode());
        }
    }

    public function testPublicSettingsNeverExposeSecrets(): void
    {
        $this->configure(['turnstile_secret' => 'ts-very-secret']);
        $json = (string) json_encode($this->service->getPublicSettings());

        self::assertStringNotContainsString(self::SECRET, $json);
        self::assertStringNotContainsString('ts-very-secret', $json);
        $public = $this->service->getPublicSettings();
        self::assertTrue($public['shopnex_secret_set']);
        self::assertTrue($public['turnstile_secret_set']);
        self::assertArrayNotHasKey('shopnex_secret', $public);
    }

    public function testSaveSettingsKeepsExistingSecretWhenBlank(): void
    {
        $this->configure();
        $this->service->saveSettings(['shopnex_secret' => '', 'preview_hours' => 48, 'allowlist' => '7, 12;15']);

        self::assertSame(self::SECRET, $this->ext->config['shopnex_secret']);
        self::assertSame(48, $this->ext->config['preview_hours']);
        self::assertSame([7, 12, 15], $this->ext->config['allowlist']);
    }

    public function testSaveSettingsReplacesSecretWhenGiven(): void
    {
        $this->configure();
        $this->service->saveSettings(['shopnex_secret' => 'another-very-long-secret-value-123']);
        self::assertSame('another-very-long-secret-value-123', $this->ext->config['shopnex_secret']);
    }

    /** @return iterable<string, array{0: array<string, mixed>}> */
    public static function invalidSettings(): iterable
    {
        yield 'plain http' => [['shopnex_url' => 'http://app.shopnex.test']];
        yield 'url with path' => [['shopnex_url' => 'https://app.shopnex.test/x']];
        yield 'short secret' => [['shopnex_secret' => 'short']];
        yield 'bad rollout' => [['rollout' => 'all']];
        yield 'bad hours' => [['preview_hours' => 0]];
        yield 'too many hours' => [['preview_hours' => 999]];
        yield 'bad allowlist' => [['allowlist' => '7, abc']];
        yield 'bad date' => [['new_until' => '31/01/2027']];
    }

    /** @param array<string, mixed> $data */
    #[\PHPUnit\Framework\Attributes\DataProvider('invalidSettings')]
    public function testSaveSettingsRejectsInvalidInput(array $data): void
    {
        $this->configure();
        $before = $this->ext->config;
        try {
            $this->service->saveSettings($data);
            self::fail('expected exception');
        } catch (InformationException $e) {
            self::assertSame(7105, $e->getCode());
        }
        self::assertSame($before, $this->ext->config, 'a rejected save must not change anything');
    }

    public function testPlainHttpIsAllowedOnlyWithTheTestingSwitch(): void
    {
        $this->configure();
        $this->service->saveSettings(['shopnex_url' => 'http://shopnex.local:9099', 'allow_http' => true]);
        self::assertSame('http://shopnex.local:9099', $this->ext->config['shopnex_url']);
    }

    public function testCannotTurnOnWithoutConnectionDetails(): void
    {
        $this->ext->config = ['ext' => 'mod_sites'];
        $this->service = $this->newService();
        $this->expectException(InformationException::class);
        $this->service->saveSettings(['enabled' => true]);
    }
}
