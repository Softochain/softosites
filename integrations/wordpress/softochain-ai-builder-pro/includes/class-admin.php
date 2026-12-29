<?php
/**
 * Pro admin screen: licence, Power Mode switch and warning, safety guard, generated plugins.
 *
 * @package SoftoChain\AIBuilderPro
 */

namespace SoftoChain\AIBuilderPro;

defined( 'ABSPATH' ) || exit;

/**
 * Admin screen.
 */
class Admin {

	const SLUG = 'softochain-ai-builder-pro';

	/**
	 * Hooks.
	 *
	 * @return void
	 */
	public static function init() {
		add_action( 'admin_menu', array( __CLASS__, 'menu' ), 30 );
		add_action( 'admin_post_softochain_aibp', array( __CLASS__, 'handle' ) );
	}

	/**
	 * Menu.
	 *
	 * @return void
	 */
	public static function menu() {
		add_submenu_page( 'softochain-ai-builder', __( 'Pro: Power Mode', 'softochain-ai-builder-pro' ), __( 'Pro: Power Mode', 'softochain-ai-builder-pro' ), 'manage_options', self::SLUG, array( __CLASS__, 'render' ) );
	}

	/**
	 * Form handler.
	 *
	 * @return void
	 */
	public static function handle() {
		if ( ! current_user_can( 'manage_options' ) ) {
			wp_die( esc_html__( 'You are not allowed to do that.', 'softochain-ai-builder-pro' ), 403 );
		}
		check_admin_referer( 'softochain_aibp' );
		if ( is_multisite() && ! Power::can_manage() ) {
			wp_die( esc_html__( 'Only a super admin can change SoftoChain AI Builder Pro settings on a network.', 'softochain-ai-builder-pro' ), 403 );
		}
		$do  = isset( $_POST['do'] ) ? sanitize_key( wp_unslash( $_POST['do'] ) ) : '';
		$msg = '';
		switch ( $do ) {
			case 'licence':
				$r   = Entitlement::activate( isset( $_POST['licence'] ) ? sanitize_text_field( wp_unslash( $_POST['licence'] ) ) : '' );
				$msg = is_wp_error( $r ) ? $r->get_error_message() : __( 'Licence saved.', 'softochain-ai-builder-pro' );
				break;
			case 'trial':
				$r   = Entitlement::request_trial();
				$msg = is_wp_error( $r ) ? $r->get_error_message() : __( 'Trial started.', 'softochain-ai-builder-pro' );
				break;
			case 'power':
				$r   = Power::save_settings(
					array(
						'enabled'     => ! empty( $_POST['enabled'] ),
						'confirm'     => isset( $_POST['confirm'] ) ? sanitize_text_field( wp_unslash( $_POST['confirm'] ) ) : '',
						'db_cap_mb'   => isset( $_POST['db_cap_mb'] ) ? absint( $_POST['db_cap_mb'] ) : null,
						'wp_cli_path' => isset( $_POST['wp_cli_path'] ) ? sanitize_text_field( wp_unslash( $_POST['wp_cli_path'] ) ) : null,
						'timeout'     => isset( $_POST['timeout'] ) ? absint( $_POST['timeout'] ) : null,
						'users'       => isset( $_POST['users'] ) ? sanitize_text_field( wp_unslash( $_POST['users'] ) ) : null,
					)
				);
				$msg = is_wp_error( $r ) ? $r->get_error_message() : __( 'Power Mode settings saved.', 'softochain-ai-builder-pro' );
				break;
			case 'gen_toggle':
				$slug = isset( $_POST['slug'] ) ? sanitize_key( wp_unslash( $_POST['slug'] ) ) : '';
				$m    = Generator::manifest( $slug );
				if ( $m ) {
					\SoftoChain\AIBuilder\Tools::run(
						'set-generated-plugin',
						array(
							'slug'    => $slug,
							'enabled' => empty( $m['enabled'] ),
						)
					);
					$msg = __( 'Updated.', 'softochain-ai-builder-pro' );
				}
				break;
			case 'gen_delete':
				$slug = isset( $_POST['slug'] ) ? sanitize_key( wp_unslash( $_POST['slug'] ) ) : '';
				$r    = \SoftoChain\AIBuilder\Tools::run( 'delete-generated-plugin', array( 'slug' => $slug ) );
				$msg  = is_wp_error( $r ) ? $r->get_error_message() : __( 'Deleted. You can bring it back with Undo on the History tab.', 'softochain-ai-builder-pro' );
				break;
			case 'guard':
				Guard::install();
				$msg = __( 'Safety guard re-installed.', 'softochain-ai-builder-pro' );
				break;
		}
		wp_safe_redirect(
			add_query_arg(
				array(
					'page' => self::SLUG,
					'msg'  => rawurlencode( $msg ),
				),
				admin_url( 'admin.php' )
			)
		);
		exit;
	}

	/**
	 * Hidden fields for a form.
	 *
	 * @param string $do Action.
	 * @return void
	 */
	private static function form_head( $do ) {
		echo '<form method="post" action="' . esc_url( admin_url( 'admin-post.php' ) ) . '">';
		echo '<input type="hidden" name="action" value="softochain_aibp" /><input type="hidden" name="do" value="' . esc_attr( $do ) . '" />';
		wp_nonce_field( 'softochain_aibp' );
	}

	/**
	 * Page.
	 *
	 * @return void
	 */
	public static function render() {
		if ( ! current_user_can( 'manage_options' ) ) {
			return;
		}
		$e   = Entitlement::status();
		$p   = Power::settings();
		$gen = Generator::all();
		echo '<div class="wrap"><h1>' . esc_html__( 'SoftoChain AI Builder Pro', 'softochain-ai-builder-pro' ) . '</h1>';
		if ( isset( $_GET['msg'] ) && '' !== $_GET['msg'] ) { // phpcs:ignore WordPress.Security.NonceVerification
			echo '<div class="notice notice-info"><p>' . esc_html( rawurldecode( sanitize_text_field( wp_unslash( $_GET['msg'] ) ) ) ) . '</p></div>'; // phpcs:ignore WordPress.Security.NonceVerification
		}

		echo '<h2>' . esc_html__( 'Licence', 'softochain-ai-builder-pro' ) . '</h2>';
		if ( Entitlement::is_dev_key() ) {
			echo '<div class="notice notice-warning inline"><p><strong>' . esc_html__( 'Development verification key:', 'softochain-ai-builder-pro' ) . '</strong> ' . esc_html__( 'This build is verifying licence keys against the default development public key. Set SOFTOCHAIN_AIBP_PUBLIC_KEY to the production signing key before relying on licence checks in production.', 'softochain-ai-builder-pro' ) . '</p></div>';
		}
		echo '<p>';
		/* translators: 1: tier name, 2: date */
		printf( esc_html__( 'Status: %1$s. Expires: %2$s.', 'softochain-ai-builder-pro' ), '<strong>' . esc_html( $e['tier'] ) . '</strong>', $e['exp'] ? esc_html( wp_date( get_option( 'date_format' ), $e['exp'] ) ) : '-' );
		echo '</p>';
		if ( $e['message'] ) {
			echo '<p>' . esc_html( $e['message'] ) . '</p>';
		}
		self::form_head( 'licence' );
		echo '<p><input type="text" name="licence" class="large-text code" placeholder="' . esc_attr__( 'Paste your licence or hosting-trial key', 'softochain-ai-builder-pro' ) . '" /> ';
		submit_button( __( 'Activate key', 'softochain-ai-builder-pro' ), 'secondary', 'submit', false );
		echo '</p></form>';
		self::form_head( 'trial' );
		submit_button( __( 'Start the free 1-month hosting trial (Bricks and Elementor)', 'softochain-ai-builder-pro' ), 'secondary', 'submit', false );
		echo '</form>';

		echo '<h2>' . esc_html__( 'Power Mode', 'softochain-ai-builder-pro' ) . '</h2>';
		echo '<div class="notice notice-warning inline"><p><strong>' . esc_html__( 'Warning:', 'softochain-ai-builder-pro' ) . '</strong> ' . esc_html__( 'Power Mode lets a connected AI agent run PHP, WP-CLI, SQL and change files on this site. Every change is saved first and can be undone from the History tab, and a safety guard rolls back changes that crash the site, but nothing replaces a full backup. Only connect agents you trust.', 'softochain-ai-builder-pro' ) . '</p></div>';
		$blocked = Power::blocked_reason();
		if ( '' !== $blocked ) {
			echo '<div class="notice notice-error inline"><p>' . esc_html( $blocked ) . '</p></div>';
		}
		echo '<p>' . ( Power::enabled() ? '<strong>' . esc_html__( 'Power Mode is ON.', 'softochain-ai-builder-pro' ) . '</strong>' : esc_html__( 'Power Mode is off. It is off by default, even with a licence.', 'softochain-ai-builder-pro' ) ) . '</p>';
		if ( Power::can_manage() ) {
			$logins = array();
			foreach ( $p['users'] as $uid ) {
				$u = get_userdata( $uid );
				if ( $u ) {
					$logins[] = $u->user_login;
				}
			}
			self::form_head( 'power' );
			echo '<table class="form-table"><tr><th>' . esc_html__( 'Power Mode', 'softochain-ai-builder-pro' ) . '</th><td><label><input type="checkbox" name="enabled" value="1" ' . checked( $p['enabled'], true, false ) . disabled( '' !== $blocked && ! $p['enabled'], true, false ) . ' /> ' . esc_html__( 'On', 'softochain-ai-builder-pro' ) . '</label></td></tr>';
			if ( ! $p['enabled'] ) {
				/* translators: %s: confirmation phrase */
				echo '<tr><th>' . esc_html__( 'Confirm', 'softochain-ai-builder-pro' ) . '</th><td><input type="text" name="confirm" class="regular-text" autocomplete="off" /><p class="description">' . esc_html( sprintf( __( 'To switch it on, type %s here.', 'softochain-ai-builder-pro' ), Power::CONFIRM_PHRASE ) ) . '</p></td></tr>';
			}
			echo '<tr><th>' . esc_html__( 'Who may use it', 'softochain-ai-builder-pro' ) . '</th><td><input type="text" name="users" class="regular-text code" value="' . esc_attr( implode( ', ', $logins ) ) . '" /><p class="description">' . esc_html( is_multisite() ? __( 'Usernames of super admins. On a network only super admins can ever use Power Mode.', 'softochain-ai-builder-pro' ) : __( 'Usernames of administrators, separated by commas. Agents act as the user whose Application Password they use, so only listed users can run Power tools.', 'softochain-ai-builder-pro' ) ) . '</p></td></tr>';
			echo '<tr><th>' . esc_html__( 'Largest table to save (MB)', 'softochain-ai-builder-pro' ) . '</th><td><input type="number" name="db_cap_mb" value="' . esc_attr( $p['db_cap_mb'] ) . '" min="5" max="2000" /></td></tr>';
			echo '<tr><th>' . esc_html__( 'WP-CLI command', 'softochain-ai-builder-pro' ) . '</th><td><input type="text" name="wp_cli_path" class="regular-text code" value="' . esc_attr( $p['wp_cli_path'] ) . '" /></td></tr>';
			echo '<tr><th>' . esc_html__( 'Command time limit (seconds)', 'softochain-ai-builder-pro' ) . '</th><td><input type="number" name="timeout" value="' . esc_attr( $p['timeout'] ) . '" min="5" max="300" /></td></tr></table>';
			submit_button( __( 'Save', 'softochain-ai-builder-pro' ) );
			echo '</form>';
		} else {
			echo '<p>' . esc_html__( 'Only a super admin can change Power Mode on this network.', 'softochain-ai-builder-pro' ) . '</p>';
		}
		echo '<p>' . esc_html__( 'How many steps and how much disk the history keeps is set on the History tab.', 'softochain-ai-builder-pro' ) . '</p>';

		$log = Power::audit_log( 20 );
		if ( $log ) {
			echo '<h3>' . esc_html__( 'Recent Power Mode activity', 'softochain-ai-builder-pro' ) . '</h3><table class="widefat striped"><thead><tr><th>' . esc_html__( 'When', 'softochain-ai-builder-pro' ) . '</th><th>' . esc_html__( 'User', 'softochain-ai-builder-pro' ) . '</th><th>' . esc_html__( 'Action', 'softochain-ai-builder-pro' ) . '</th><th>' . esc_html__( 'Result', 'softochain-ai-builder-pro' ) . '</th></tr></thead><tbody>';
			foreach ( $log as $row ) {
				$u = get_userdata( (int) $row['user'] );
				echo '<tr><td>' . esc_html( wp_date( 'Y-m-d H:i:s', (int) $row['t'] ) ) . '</td><td>' . esc_html( $u ? $u->user_login : '#' . (int) $row['user'] ) . '</td><td><code>' . esc_html( $row['tool'] ) . '</code> <small>' . esc_html( $row['what'] ) . '</small></td><td>' . esc_html( $row['ok'] ? __( 'OK', 'softochain-ai-builder-pro' ) : ( $row['error'] ? $row['error'] : __( 'Failed', 'softochain-ai-builder-pro' ) ) ) . '</td></tr>';
			}
			echo '</tbody></table>';
		}

		echo '<h2>' . esc_html__( 'Safety guard and recovery link', 'softochain-ai-builder-pro' ) . '</h2>';
		echo '<p>' . ( Guard::active() ? esc_html__( 'The safety guard is active.', 'softochain-ai-builder-pro' ) : esc_html__( 'The safety guard is not installed.', 'softochain-ai-builder-pro' ) ) . '</p>';
		echo '<p>' . esc_html__( 'If an agent ever breaks the site so badly that you cannot log in, open this private link. It restores the files agents changed in the last 2 days and turns off generated plugins. Save it somewhere safe.', 'softochain-ai-builder-pro' ) . '</p>';
		echo '<p><input type="text" readonly class="large-text code" value="' . esc_attr( Guard::recovery_url() ) . '" onclick="this.select()" /></p>';
		self::form_head( 'guard' );
		submit_button( __( 'Re-install the guard', 'softochain-ai-builder-pro' ), 'secondary', 'submit', false );
		echo '</form>';

		echo '<h2>' . esc_html__( 'Generated plugins', 'softochain-ai-builder-pro' ) . '</h2>';
		if ( ! $gen ) {
			echo '<p>' . esc_html__( 'No plugins have been generated yet. Ask your AI agent to create one.', 'softochain-ai-builder-pro' ) . '</p>';
		} else {
			echo '<table class="widefat striped"><thead><tr><th>' . esc_html__( 'Name', 'softochain-ai-builder-pro' ) . '</th><th>' . esc_html__( 'Status', 'softochain-ai-builder-pro' ) . '</th><th>' . esc_html__( 'Updated', 'softochain-ai-builder-pro' ) . '</th><th></th></tr></thead><tbody>';
			foreach ( $gen as $m ) {
				$status = ! empty( $m['enabled'] ) ? __( 'On', 'softochain-ai-builder-pro' ) : ( ! empty( $m['disabled_by'] ) ? __( 'Off (turned off automatically after an error)', 'softochain-ai-builder-pro' ) : __( 'Off', 'softochain-ai-builder-pro' ) );
				echo '<tr><td><strong>' . esc_html( $m['name'] ) . '</strong><br /><small>' . esc_html( $m['description'] ?? '' ) . '</small>' . ( ! empty( $m['last_error'] ) ? '<br /><small style="color:#b32d2e">' . esc_html( $m['last_error'] ) . '</small>' : '' ) . '</td><td>' . esc_html( $status ) . '</td><td>' . esc_html( wp_date( 'Y-m-d H:i', (int) ( $m['updated'] ?? 0 ) ) ) . '</td><td>';
				self::form_head( 'gen_toggle' );
				echo '<input type="hidden" name="slug" value="' . esc_attr( $m['slug'] ) . '" />';
				submit_button( ! empty( $m['enabled'] ) ? __( 'Turn off', 'softochain-ai-builder-pro' ) : __( 'Turn on', 'softochain-ai-builder-pro' ), 'secondary small', 'submit', false );
				echo '</form> ';
				self::form_head( 'gen_delete' );
				echo '<input type="hidden" name="slug" value="' . esc_attr( $m['slug'] ) . '" />';
				submit_button( __( 'Delete', 'softochain-ai-builder-pro' ), 'delete small', 'submit', false );
				echo '</form></td></tr>';
			}
			echo '</tbody></table>';
		}
		echo '</div>';
	}
}
