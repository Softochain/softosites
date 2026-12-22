<?php
/**
 * Background jobs: a generation or a build runs in its own request (Action Scheduler when it is installed,
 * WP-Cron otherwise) so a slow provider can never hit the web server's request timeout.
 *
 * @package SoftoChain\AIBuilder
 */

namespace SoftoChain\AIBuilder;

defined( 'ABSPATH' ) || exit;

/**
 * Job queue.
 */
class Jobs {

	const HOOK   = 'softochain_aib_run_job';
	const PREFIX = 'softochain_aib_job_';
	const KINDS  = array( 'generate', 'build' );

	/**
	 * Hook the runner.
	 *
	 * @return void
	 */
	public static function init() {
		add_action( self::HOOK, array( __CLASS__, 'run' ), 10, 1 );
	}

	/**
	 * Queue a job for the current user.
	 *
	 * @param string $kind  generate | build.
	 * @param array  $input Same input as the matching synchronous call.
	 * @return array|\WP_Error { id, status }
	 */
	public static function create( $kind, array $input ) {
		if ( ! in_array( $kind, self::KINDS, true ) ) {
			return new \WP_Error( 'softochain_aib_bad_job', __( 'Unknown job type.', 'softochain-ai-builder' ), array( 'status' => 400 ) );
		}
		if ( ! current_user_can( 'manage_options' ) ) {
			return new \WP_Error( 'softochain_aib_forbidden', __( 'You are not allowed to do that.', 'softochain-ai-builder' ), array( 'status' => rest_authorization_required_code() ) );
		}
		self::prune();
		$id  = strtolower( wp_generate_password( 16, false ) );
		$job = array(
			'id'      => $id,
			'kind'    => $kind,
			'user'    => get_current_user_id(),
			'input'   => $input,
			'status'  => 'queued',
			'created' => time(),
		);
		update_option( self::PREFIX . $id, $job, false );
		if ( function_exists( 'as_enqueue_async_action' ) ) {
			as_enqueue_async_action( self::HOOK, array( $id ), 'softochain-ai-builder' );
		} else {
			wp_schedule_single_event( time(), self::HOOK, array( $id ) );
			if ( function_exists( 'spawn_cron' ) ) {
				spawn_cron();
			}
		}
		return array(
			'id'     => $id,
			'status' => 'queued',
		);
	}

	/**
	 * Job state for its owner.
	 *
	 * @param string $id Job id.
	 * @return array|\WP_Error
	 */
	public static function get( $id ) {
		$job = self::load( $id );
		if ( ! $job || (int) $job['user'] !== get_current_user_id() ) {
			return new \WP_Error( 'softochain_aib_no_job', __( 'That job does not exist or has expired.', 'softochain-ai-builder' ), array( 'status' => 404 ) );
		}
		$out = array(
			'id'     => $job['id'],
			'kind'   => $job['kind'],
			'status' => $job['status'],
		);
		if ( isset( $job['result'] ) ) {
			$out['result'] = $job['result'];
		}
		if ( isset( $job['error'] ) ) {
			$out['error'] = $job['error'];
		}
		return $out;
	}

	/**
	 * Run a queued job (called by Action Scheduler or WP-Cron).
	 *
	 * @param string $id Job id.
	 * @return void
	 */
	public static function run( $id ) {
		$job = self::load( $id );
		if ( ! $job || 'queued' !== $job['status'] ) {
			return; // Already running or done: a duplicate cron spawn must not run it twice.
		}
		$job['status']  = 'running';
		$job['started'] = time();
		update_option( self::PREFIX . $job['id'], $job, false );

		Runtime::extend();
		$previous = get_current_user_id();
		wp_set_current_user( (int) $job['user'] );
		try {
			$res = 'generate' === $job['kind']
				? Plan_Generator::generate( (array) $job['input'] )
				: Tools::run( 'build-site', (array) $job['input'] );
		} catch ( \Throwable $e ) {
			$res = new \WP_Error( 'softochain_aib_exception', $e->getMessage(), array( 'status' => 500 ) );
		}
		wp_set_current_user( $previous );

		unset( $job['input'] );
		$job['finished'] = time();
		if ( is_wp_error( $res ) ) {
			$job['status'] = 'error';
			$job['error']  = array(
				'code'    => $res->get_error_code(),
				'message' => $res->get_error_message(),
				'data'    => $res->get_error_data(),
			);
		} else {
			$job['status'] = 'done';
			$job['result'] = $res;
		}
		update_option( self::PREFIX . $job['id'], $job, false );
	}

	/**
	 * Load a job row.
	 *
	 * @param mixed $id Job id.
	 * @return array|null
	 */
	private static function load( $id ) {
		if ( ! is_string( $id ) || ! preg_match( '/^[a-z0-9]{16}$/', $id ) ) {
			return null;
		}
		$job = get_option( self::PREFIX . $id, null );
		return is_array( $job ) && isset( $job['id'], $job['kind'], $job['user'], $job['status'] ) ? $job : null;
	}

	/**
	 * Delete finished or stuck jobs older than a day.
	 *
	 * @return void
	 */
	private static function prune() {
		global $wpdb;
		$names = $wpdb->get_col( $wpdb->prepare( "SELECT option_name FROM {$wpdb->options} WHERE option_name LIKE %s", $wpdb->esc_like( self::PREFIX ) . '%' ) ); // phpcs:ignore WordPress.DB.PreparedSQL.InterpolatedNotPrepared, WordPress.DB.DirectDatabaseQuery.DirectQuery, WordPress.DB.DirectDatabaseQuery.NoCaching
		foreach ( (array) $names as $name ) {
			$job = get_option( $name, null );
			if ( ! is_array( $job ) || time() - (int) ( $job['created'] ?? 0 ) > DAY_IN_SECONDS ) {
				delete_option( $name );
			}
		}
	}
}
