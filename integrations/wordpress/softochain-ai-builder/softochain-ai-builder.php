<?php
/**
 * Plugin Name:       SoftoChain AI Builder
 * Plugin URI:        https://softochain.com/
 * Description:       Describe your business, review an AI-made site plan, and build a real WordPress site with native Gutenberg blocks. Bring your own AI (OpenAI, Claude, Gemini or any OpenAI-compatible API).
 * Version:           1.0.0
 * Requires at least: 6.4
 * Requires PHP:      7.4
 * Author:            SoftoChain
 * Author URI:        https://softochain.com/
 * License:           GPL-2.0-or-later
 * License URI:       https://www.gnu.org/licenses/gpl-2.0.html
 * Text Domain:       softochain-ai-builder
 * Domain Path:       /languages
 *
 * @package SoftoChain\AIBuilder
 */

defined( 'ABSPATH' ) || exit;

if ( defined( 'SOFTOCHAIN_AIB_VERSION' ) ) {
	return; // Already loaded (for example as a must-use plugin).
}

define( 'SOFTOCHAIN_AIB_VERSION', '1.0.0' );
define( 'SOFTOCHAIN_AIB_FILE', __FILE__ );
define( 'SOFTOCHAIN_AIB_DIR', plugin_dir_path( __FILE__ ) );
define( 'SOFTOCHAIN_AIB_URL', plugin_dir_url( __FILE__ ) );

require_once SOFTOCHAIN_AIB_DIR . 'includes/autoload.php';

register_activation_hook( __FILE__, array( \SoftoChain\AIBuilder\Plugin::class, 'activate' ) );

\SoftoChain\AIBuilder\Plugin::instance()->boot();
