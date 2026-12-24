<?php

declare(strict_types=1);

namespace Box\Mod\Sites\Tests;

use FOSSBilling\InformationException;

/** Public AI builder page: prompts parked before login. No ShopNex/AI call, rate-limited, one-time, 24 h. */
final class ServiceDraftTest extends SitesTestCase
{
    protected function setUp(): void
    {
        parent::setUp();
        $this->configure();
    }

    public function testDraftIsTextOnlyAndComesBackOnceAfterLogin(): void
    {
        $before = count($this->transport->requests);
        $d = $this->service->saveGuestDraft('203.0.113.9', ['prompt' => 'আমি শাড়ি বিক্রি করি', 'kind' => 'store', 'language' => 'bn']);

        self::assertMatchesRegularExpression('/^[0-9a-f]{48}$/', $d['draft_token']);
        self::assertSame(86400, $d['expires_in']);
        self::assertSame($before, count($this->transport->requests), 'saving a draft never calls ShopNex (no AI before login)');
        self::assertSame(0, (int) $this->db->fetchOne('SELECT COUNT(*) FROM sites_project'), 'no preview is made');
        self::assertNotSame($d['draft_token'], (string) $this->db->fetchOne('SELECT token_hash FROM sites_prompt_draft'), 'only the hash is stored');

        $taken = $this->service->takeDraft(7, $d['draft_token']);
        self::assertSame(['prompt' => 'আমি শাড়ি বিক্রি করি', 'kind' => 'store', 'language' => 'bn'], $taken);
        self::assertNull($this->service->takeDraft(7, $d['draft_token']), 'a draft is taken once');
    }

    public function testDraftExpiresAfterADay(): void
    {
        $d = $this->service->saveGuestDraft('203.0.113.9', ['prompt' => 'A bakery in Dhaka']);
        $this->now += 86401;
        self::assertNull($this->service->takeDraft(7, $d['draft_token']));
    }

    public function testDraftsAreLimitedPerNetworkPerDay(): void
    {
        for ($i = 0; $i < 20; $i++) {
            $this->service->saveGuestDraft('198.51.100.4', ['prompt' => 'Shop number ' . $i]);
        }
        try {
            $this->service->saveGuestDraft('198.51.100.4', ['prompt' => 'one too many']);
            self::fail('expected the daily limit');
        } catch (InformationException $e) {
            self::assertSame(7104, $e->getCode());
        }
        // another network is unaffected
        self::assertArrayHasKey('draft_token', $this->service->saveGuestDraft('198.51.100.5', ['prompt' => 'Another shop']));
    }

    public function testInvalidInputAndBadTokens(): void
    {
        try {
            $this->service->saveGuestDraft('203.0.113.9', ['prompt' => 'x']);
            self::fail('expected validation');
        } catch (InformationException $e) {
            self::assertSame(7105, $e->getCode());
        }
        $d = $this->service->saveGuestDraft('203.0.113.9', ['prompt' => 'Valid prompt', 'kind' => 'rocket', 'language' => 'fr']);
        self::assertSame(['prompt' => 'Valid prompt', 'kind' => 'store', 'language' => 'bn'], $this->service->takeDraft(7, $d['draft_token']), 'unknown kind/language fall back');
        self::assertNull($this->service->takeDraft(7, 'not-a-token'));
        self::assertNull($this->service->takeDraft(7, str_repeat('a', 48)));
    }
}
