<?php

declare(strict_types=1);

/**
 * Test bootstrap: stubs for the few FOSSBilling classes the module touches, then the module itself.
 * Run with: phpunit --configuration tests/phpunit.xml (vendor autoload comes from SITES_TEST_VENDOR).
 */

$vendor = getenv('SITES_TEST_VENDOR') ?: dirname(__DIR__, 4) . '/vendor';
require $vendor . '/autoload.php';

require __DIR__ . '/stubs/fossbilling.php';

require dirname(__DIR__) . '/Service.php';
foreach (['Client', 'Guest', 'Admin'] as $api) {
    require dirname(__DIR__) . '/Api/' . $api . '.php';
}
require __DIR__ . '/support/PdoDb.php';
require __DIR__ . '/support/FakeTransport.php';
require __DIR__ . '/support/ShopnexSim.php';
require __DIR__ . '/support/SitesTestCase.php';
