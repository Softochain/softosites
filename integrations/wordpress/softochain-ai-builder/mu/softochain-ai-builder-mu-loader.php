<?php
/**
 * SoftoChain AI Builder must-use loader (copy to wp-content/mu-plugins/).
 * Description: Loads SoftoChain AI Builder from wp-content/mu-plugins/softochain-ai-builder/ so hosts can preinstall it.
 * Version:     1.0.0
 * License:     GPL-2.0-or-later
 *
 * @package SoftoChain\AIBuilder
 */

defined( 'ABSPATH' ) || exit;

$softochain_aib_main = __DIR__ . '/softochain-ai-builder/softochain-ai-builder.php';
if ( is_readable( $softochain_aib_main ) ) {
	require_once $softochain_aib_main;
}
