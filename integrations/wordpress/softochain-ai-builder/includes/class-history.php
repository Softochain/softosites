<?php
/**
 * Change history with undo and restore.
 *
 * Every mutating ability runs inside History::run(). While it runs, WordPress hooks record the
 * "before" state of the posts, post meta, options and terms it touches. The record is written as
 * files under uploads/softochain-ai-builder/history/<token>/ (not in the database, so a restore of
 * the database can never erase the history). Undo and Restore replay the records backwards.
 * Add-ons can record extra change types (files, database snapshots) with History::add_change()
 * and undo them through the `softochain_aib_undo_change` filter.
 *
 * @package SoftoChain\AIBuilder
 */

namespace SoftoChain\AIBuilder;

defined( 'ABSPATH' ) || exit;

/**
 * History store and recorder.
 */
class History {

	const SKIP_OPTIONS = '/^(_transient|_site_transient|softochain_aib_|cron$|rewrite_rules$|recently_activated$|action_scheduler|wc_admin|woocommerce_admin|woocommerce_meta_box|widget_|fresh_site|can_compress|auto_core_update|finished_)/';

	/**
	 * Active recorder.
	 *
	 * @var array|null
	 */
	private static $rec = null;

	/**
	 * Hooks.
	 *
	 * @return void
	 */
	public static function init() {
		add_action( 'wp_insert_post', array( __CLASS__, 'on_insert_post' ), 10, 3 );
		add_action( 'pre_post_update', array( __CLASS__, 'on_pre_update' ), 10, 1 );
		add_action( 'before_delete_post', array( __CLASS__, 'on_before_delete' ), 10, 1 );
		add_action( 'add_post_meta', array( __CLASS__, 'on_meta_add' ), 10, 1 );
		add_action( 'update_postmeta', array( __CLASS__, 'on_meta_update' ), 10, 4 );
		add_action( 'delete_post_meta', array( __CLASS__, 'on_meta_delete' ), 10, 2 );
		add_action( 'add_option', array( __CLASS__, 'on_option_add' ), 10, 1 );
		add_action( 'update_option', array( __CLASS__, 'on_option_update' ), 10, 2 );
		add_action( 'delete_option', array( __CLASS__, 'on_option_delete' ), 10, 1 );
		add_action( 'created_term', array( __CLASS__, 'on_term_created' ), 10, 3 );
		add_action( 'edit_term', array( __CLASS__, 'on_term_edit' ), 10, 3 );
	}

	/* ---------------------------------------------------------------- storage */

	/**
	 * History root folder (unguessable).
	 *
	 * @return string
	 */
	public static function dir() {
		$token = get_option( 'softochain_aib_history_token' );
		if ( ! $token ) {
			$token = strtolower( wp_generate_password( 24, false ) );
			update_option( 'softochain_aib_history_token', $token, false );
		}
		$up   = wp_upload_dir( null, false );
		$base = trailingslashit( $up['basedir'] ) . 'softochain-ai-builder/history/';
		if ( ! is_dir( $base ) ) {
			wp_mkdir_p( $base );
			Fs::put( $base . 'index.php', "<?php\n// Silence is golden.\n" );
			Fs::put( $base . '.htaccess', "Require all denied\nDeny from all\n" );
			Fs::put( dirname( $base ) . '/index.php', "<?php\n// Silence is golden.\n" );
		}
		return $base . $token . '/';
	}

	/**
	 * Entry folder.
	 *
	 * @param string $id Entry id.
	 * @return string
	 */
	public static function entry_dir( $id ) {
		return self::dir() . sanitize_file_name( $id ) . '/';
	}

	/**
	 * Index (summaries, oldest first).
	 *
	 * @return array
	 */
	public static function index() {
		$raw  = Fs::get( self::dir() . 'index.json' );
		$list = $raw ? json_decode( $raw, true ) : array();
		return is_array( $list ) ? $list : array();
	}

	/**
	 * Save the index.
	 *
	 * @param array $list Entries.
	 * @return void
	 */
	private static function save_index( array $list ) {
		Fs::put( self::dir() . 'index.json', wp_json_encode( array_values( $list ) ) );
	}

	/**
	 * Load an entry manifest.
	 *
	 * @param string $id Entry id.
	 * @return array|null
	 */
	public static function manifest( $id ) {
		$raw = Fs::get( self::entry_dir( $id ) . 'manifest.json' );
		$m   = $raw ? json_decode( $raw, true ) : null;
		return is_array( $m ) ? $m : null;
	}

	/**
	 * Settings.
	 *
	 * @return array
	 */
	public static function settings() {
		$s                = get_option( 'softochain_aib_history_settings', array() );
		$s                = wp_parse_args(
			is_array( $s ) ? $s : array(),
			array(
				'max_entries' => 200,
				'max_mb'      => 500,
			)
		);
		$s['max_entries'] = max( 5, min( 5000, (int) $s['max_entries'] ) );
		$s['max_mb']      = max( 10, min( 20000, (int) $s['max_mb'] ) );
		return $s;
	}

	/* ---------------------------------------------------------------- running */

	/**
	 * Run a callback inside a history scope.
	 *
	 * @param string   $ability Ability name.
	 * @param array    $input   Input (secrets are scrubbed before saving).
	 * @param callable $fn      Callback.
	 * @param string   $mode    "write" (record changes) or "read" (audit only).
	 * @return mixed
	 */
	public static function run( $ability, array $input, callable $fn, $mode = 'write' ) {
		if ( null !== self::$rec ) {
			return call_user_func( $fn ); // Nested call: the outer scope records it.
		}
		$id        = gmdate( 'Ymd-His' ) . '-' . strtolower( wp_generate_password( 6, false ) );
		self::$rec = array(
			'changes' => array(),
			'seen'    => array(),
			'id'      => $id,
			'ability' => $ability,
			'input'   => $input,
		);
		self::arm_crash_save();
		$error     = null;
		try {
			$result = call_user_func( $fn );
		} catch ( \Throwable $e ) {
			$error  = $e->getMessage();
			$result = new \WP_Error( 'softochain_aib_exception', $error, array( 'status' => 500 ) );
		}
		$rec       = self::$rec;
		self::$rec = null;

		$failed = is_wp_error( $result );
		if ( 'write' === $mode && ! empty( $rec['changes'] ) ) {
			self::save_entry( $id, $ability, $input, $rec['changes'], $failed ? 'partial' : 'done' );
			if ( is_array( $result ) ) {
				$result['history_id'] = $id;
			}
		} else {
			self::save_audit( $id, $ability, $input, $failed ? 'error' : 'ok', $failed ? $result->get_error_message() : '' );
		}
		return $result;
	}

	/**
	 * Add a change to the active recorder (used by add-ons).
	 *
	 * @param array $change Change record with at least a "t" (type) key.
	 * @return bool False when no recorder is active.
	 */
	public static function add_change( array $change ) {
		if ( null === self::$rec ) {
			return false;
		}
		self::$rec['changes'][] = $change;
		return true;
	}

	/**
	 * If a step dies without returning (fatal error, exit), keep what it changed so it can still be undone.
	 *
	 * @return void
	 */
	private static function arm_crash_save() {
		static $armed = false;
		if ( $armed ) {
			return;
		}
		$armed = true;
		register_shutdown_function(
			static function () {
				if ( null !== self::$rec && ! empty( self::$rec['changes'] ) ) {
					$rec       = self::$rec;
					self::$rec = null;
					self::save_entry( $rec['id'], $rec['ability'], $rec['input'], $rec['changes'], 'partial' );
				}
			}
		);
	}

	/**
	 * Write an audit-only line for something that happened outside a tool call (e.g. an automatic rollback).
	 *
	 * @param string $name Short name.
	 * @param array  $data Details (secrets are scrubbed).
	 * @return void
	 */
	public static function log_event( $name, array $data = array() ) {
		$id = gmdate( 'Ymd-His' ) . '-' . strtolower( wp_generate_password( 6, false ) );
		self::save_audit( $id, sanitize_key( $name ), $data, 'ok', isset( $data['error'] ) ? (string) $data['error'] : '' );
	}

	/**
	 * Change the status of an entry (used by add-on safety nets, e.g. after an automatic rollback).
	 *
	 * @param string $id     Entry id.
	 * @param string $status New status.
	 * @return bool
	 */
	public static function mark_status( $id, $status ) {
		$list = self::index();
		foreach ( $list as $i => $e ) {
			if ( $e['id'] === $id ) {
				$list[ $i ]['status'] = sanitize_key( $status );
				self::save_index( $list );
				return true;
			}
		}
		return false;
	}

	/**
	 * Id of the running scope.
	 *
	 * @return string
	 */
	public static function current_id() {
		return self::$rec ? self::$rec['id'] : '';
	}

	/**
	 * Scrub secrets and shorten.
	 *
	 * @param array $input Input.
	 * @return string
	 */
	private static function summarize( array $input ) {
		$clean = array();
		foreach ( $input as $k => $v ) {
			if ( preg_match( '/key|secret|password|token/i', (string) $k ) ) {
				$clean[ $k ] = '***';
			} else {
				$clean[ $k ] = $v;
			}
		}
		$json = wp_json_encode( $clean );
		return is_string( $json ) ? mb_substr( $json, 0, 1500 ) : '';
	}

	/**
	 * Who is acting.
	 *
	 * @return array
	 */
	private static function actor() {
		$user  = wp_get_current_user();
		$agent = '';
		if ( isset( $_SERVER['HTTP_USER_AGENT'] ) ) {
			$agent = mb_substr( sanitize_text_field( wp_unslash( $_SERVER['HTTP_USER_AGENT'] ) ), 0, 80 );
		}
		if ( defined( 'WP_CLI' ) && WP_CLI ) {
			$agent = 'wp-cli';
		}
		return array(
			'user_id' => (int) $user->ID,
			'user'    => $user->ID ? $user->user_login : '',
			'agent'   => (string) apply_filters( 'softochain_aib_actor_label', $agent ),
		);
	}

	/**
	 * Write an undoable entry.
	 *
	 * @param string $id      Id.
	 * @param string $ability Ability.
	 * @param array  $input   Input.
	 * @param array  $changes Changes.
	 * @param string $status  Status.
	 * @return void
	 */
	private static function save_entry( $id, $ability, array $input, array $changes, $status ) {
		$kinds = array();
		foreach ( $changes as $c ) {
			$kinds[ $c['t'] ] = ( $kinds[ $c['t'] ] ?? 0 ) + 1;
		}
		$entry = array_merge(
			array(
				'id'       => $id,
				'time'     => time(),
				'ability'  => $ability,
				'input'    => self::summarize( $input ),
				'status'   => $status,
				'undoable' => true,
				'kinds'    => $kinds,
				'changes'  => count( $changes ),
			),
			self::actor()
		);
		Fs::put( self::entry_dir( $id ) . 'manifest.json', wp_json_encode( array_merge( $entry, array( 'items' => $changes ) ) ) );
		$entry['bytes'] = Fs::size( self::entry_dir( $id ) );
		$list           = self::index();
		$list[]         = $entry;
		self::save_index( $list );
		self::prune();
		do_action( 'softochain_aib_history_saved', $entry );
	}

	/**
	 * Write an audit-only entry (no changes to undo).
	 *
	 * @param string $id      Id.
	 * @param string $ability Ability.
	 * @param array  $input   Input.
	 * @param string $status  Status.
	 * @param string $message Message.
	 * @return void
	 */
	private static function save_audit( $id, $ability, array $input, $status, $message = '' ) {
		$entry  = array_merge(
			array(
				'id'       => $id,
				'time'     => time(),
				'ability'  => $ability,
				'input'    => self::summarize( $input ),
				'status'   => $status,
				'message'  => mb_substr( (string) $message, 0, 300 ),
				'undoable' => false,
				'kinds'    => array(),
				'changes'  => 0,
				'bytes'    => 0,
			),
			self::actor()
		);
		$list   = self::index();
		$list[] = $entry;
		if ( count( $list ) > 1000 ) {
			$list = array_slice( $list, -1000 );
		}
		self::save_index( $list );
	}

	/**
	 * Prune the oldest entries past the retention limits.
	 *
	 * @return int Number of entries removed.
	 */
	public static function prune() {
		$s       = self::settings();
		$list    = self::index();
		$removed = 0;
		$bytes   = 0;
		foreach ( $list as $e ) {
			$bytes += (int) ( $e['bytes'] ?? 0 );
		}
		$undoable = count( $list );
		foreach ( $list as $i => $e ) {
			if ( $undoable <= $s['max_entries'] && $bytes <= $s['max_mb'] * MB_IN_BYTES ) {
				break;
			}
			Fs::rm( self::entry_dir( $e['id'] ) );
			/** Add-ons can free their own files for a pruned entry. */
			do_action( 'softochain_aib_history_entry_removed', $e['id'] );
			$bytes -= (int) ( $e['bytes'] ?? 0 );
			--$undoable;
			++$removed;
			unset( $list[ $i ] );
		}
		if ( $removed ) {
			self::save_index( $list );
		}
		return $removed;
	}

	/* ---------------------------------------------------------------- recorder hooks */

	/**
	 * Remember a change once per object.
	 *
	 * @param string $key    Identity.
	 * @param array  $change Change.
	 * @return void
	 */
	private static function remember( $key, array $change ) {
		if ( null === self::$rec || isset( self::$rec['seen'][ $key ] ) ) {
			return;
		}
		self::$rec['seen'][ $key ] = true;
		self::$rec['changes'][]    = $change;
	}

	/**
	 * Snapshot a post and its meta.
	 *
	 * @param int    $post_id Post id.
	 * @param string $type    Change type.
	 * @return void
	 */
	private static function snapshot_post( $post_id, $type ) {
		$post = get_post( $post_id, ARRAY_A );
		if ( ! $post || in_array( $post['post_type'], array( 'revision', 'auto-draft' ), true ) || 'auto-draft' === $post['post_status'] ) {
			return;
		}
		$meta = array();
		foreach ( get_post_meta( $post_id ) as $k => $vals ) {
			if ( in_array( $k, array( '_edit_lock', '_edit_last' ), true ) ) {
				continue;
			}
			foreach ( $vals as $v ) {
				$meta[] = array( $k, $v );
			}
		}
		self::remember(
			'post:' . $post_id,
			array(
				't'    => $type,
				'id'   => (int) $post_id,
				'post' => $post,
				'meta' => $meta,
			)
		);
	}

	/**
	 * New post.
	 *
	 * @param int      $post_id Post id.
	 * @param \WP_Post $post    Post.
	 * @param bool     $update  Is update.
	 * @return void
	 */
	public static function on_insert_post( $post_id, $post, $update ) {
		if ( null === self::$rec || $update || in_array( $post->post_type, array( 'revision', 'auto-draft' ), true ) ) {
			return;
		}
		self::remember(
			'post:' . $post_id,
			array(
				't'     => 'post_created',
				'id'    => (int) $post_id,
				'type'  => $post->post_type,
				'title' => mb_substr( $post->post_title, 0, 80 ),
			)
		);
	}

	/**
	 * Before an update.
	 *
	 * @param int $post_id Post id.
	 * @return void
	 */
	public static function on_pre_update( $post_id ) {
		if ( null !== self::$rec ) {
			self::snapshot_post( $post_id, 'post_updated' );
		}
	}

	/**
	 * Before a hard delete.
	 *
	 * @param int $post_id Post id.
	 * @return void
	 */
	public static function on_before_delete( $post_id ) {
		if ( null !== self::$rec ) {
			self::snapshot_post( $post_id, 'post_deleted' );
		}
	}

	/**
	 * Meta added.
	 *
	 * @param int $post_id Post id.
	 * @return void
	 */
	public static function on_meta_add( $post_id ) {
		if ( null !== self::$rec ) {
			self::snapshot_post( $post_id, 'post_updated' );
		}
	}

	/**
	 * Meta updated.
	 *
	 * @param int $meta_id Meta id.
	 * @param int $post_id Post id.
	 * @return void
	 */
	public static function on_meta_update( $meta_id, $post_id ) {
		unset( $meta_id );
		if ( null !== self::$rec ) {
			self::snapshot_post( $post_id, 'post_updated' );
		}
	}

	/**
	 * Meta deleted.
	 *
	 * @param array $meta_ids Ids.
	 * @param int   $post_id  Post id.
	 * @return void
	 */
	public static function on_meta_delete( $meta_ids, $post_id ) {
		unset( $meta_ids );
		if ( null !== self::$rec ) {
			self::snapshot_post( $post_id, 'post_updated' );
		}
	}

	/**
	 * Option about to be added.
	 *
	 * @param string $name Option.
	 * @return void
	 */
	public static function on_option_add( $name ) {
		if ( null === self::$rec || preg_match( self::SKIP_OPTIONS, $name ) ) {
			return;
		}
		self::remember(
			'opt:' . $name,
			array(
				't'      => 'option',
				'name'   => $name,
				'exists' => false,
			)
		);
	}

	/**
	 * Option about to change.
	 *
	 * @param string $name Option.
	 * @param mixed  $old  Old value.
	 * @return void
	 */
	public static function on_option_update( $name, $old ) {
		if ( null === self::$rec || preg_match( self::SKIP_OPTIONS, $name ) ) {
			return;
		}
		self::remember(
			'opt:' . $name,
			array(
				't'      => 'option',
				'name'   => $name,
				'exists' => true,
				'old'    => maybe_serialize( $old ),
			)
		);
	}

	/**
	 * Option about to be deleted.
	 *
	 * @param string $name Option.
	 * @return void
	 */
	public static function on_option_delete( $name ) {
		if ( null === self::$rec || preg_match( self::SKIP_OPTIONS, $name ) ) {
			return;
		}
		self::remember(
			'opt:' . $name,
			array(
				't'      => 'option',
				'name'   => $name,
				'exists' => true,
				'old'    => maybe_serialize( get_option( $name ) ),
			)
		);
	}

	/**
	 * Term created.
	 *
	 * @param int    $term_id  Term id.
	 * @param int    $tt_id    Taxonomy id.
	 * @param string $taxonomy Taxonomy.
	 * @return void
	 */
	public static function on_term_created( $term_id, $tt_id, $taxonomy ) {
		unset( $tt_id );
		self::remember(
			'term:' . $term_id,
			array(
				't'        => 'term_created',
				'id'       => (int) $term_id,
				'taxonomy' => $taxonomy,
			)
		);
	}

	/**
	 * Term about to be edited.
	 *
	 * @param int    $term_id  Term id.
	 * @param int    $tt_id    Taxonomy id.
	 * @param string $taxonomy Taxonomy.
	 * @return void
	 */
	public static function on_term_edit( $term_id, $tt_id, $taxonomy ) {
		unset( $tt_id );
		if ( null === self::$rec ) {
			return;
		}
		$term = get_term( $term_id, $taxonomy, ARRAY_A );
		if ( is_array( $term ) ) {
			self::remember(
				'term:' . $term_id,
				array(
					't'        => 'term_updated',
					'id'       => (int) $term_id,
					'taxonomy' => $taxonomy,
					'term'     => $term,
				)
			);
		}
	}

	/* ---------------------------------------------------------------- undo / restore */

	/**
	 * Undoable entries that are still "done", newest first.
	 *
	 * @return array
	 */
	public static function open_entries() {
		$out = array();
		foreach ( array_reverse( self::index() ) as $e ) {
			if ( ! empty( $e['undoable'] ) && in_array( $e['status'], array( 'done', 'partial' ), true ) ) {
				$out[] = $e;
			}
		}
		return $out;
	}

	/**
	 * Undo one entry (the newest open entry unless an id is given and nothing newer is open).
	 *
	 * @param string $id Entry id or empty for the last.
	 * @return array|\WP_Error
	 */
	public static function undo( $id = '' ) {
		$open = self::open_entries();
		if ( ! $open ) {
			return new \WP_Error( 'softochain_aib_nothing_to_undo', __( 'There is nothing to undo.', 'softochain-ai-builder' ), array( 'status' => 404 ) );
		}
		if ( $id && $open[0]['id'] !== $id ) {
			return new \WP_Error( 'softochain_aib_not_latest', __( 'Only the latest step can be undone on its own. Use Restore to go back further.', 'softochain-ai-builder' ), array( 'status' => 409 ) );
		}
		return self::undo_entry( $open[0]['id'] );
	}

	/**
	 * What a restore to a point would undo.
	 *
	 * @param string $id Entry id to go back to (state right after it).
	 * @return array|\WP_Error
	 */
	public static function preview_restore( $id ) {
		$steps = array();
		$found = false;
		foreach ( self::open_entries() as $e ) {
			if ( $e['id'] === $id ) {
				$found = true;
				break;
			}
			$steps[] = array(
				'id'      => $e['id'],
				'ability' => $e['ability'],
				'time'    => $e['time'],
				'kinds'   => $e['kinds'],
				'items'   => self::describe( $e['id'] ),
			);
		}
		if ( ! $found ) {
			return new \WP_Error( 'softochain_aib_unknown_version', __( 'That version is not available (it may have been pruned or already undone).', 'softochain-ai-builder' ), array( 'status' => 404 ) );
		}
		return array(
			'target' => $id,
			'steps'  => $steps,
		);
	}

	/**
	 * Short human description of what an entry changed.
	 *
	 * @param string $id Entry id.
	 * @return array
	 */
	public static function describe( $id ) {
		$m   = self::manifest( $id );
		$out = array();
		foreach ( (array) ( $m['items'] ?? array() ) as $c ) {
			$label = $c['t'];
			switch ( $c['t'] ) {
				case 'post_created':
					$label = sprintf( 'created %s "%s" (#%d)', $c['type'] ?? 'post', $c['title'] ?? '', $c['id'] );
					break;
				case 'post_updated':
				case 'post_deleted':
					$label = sprintf( '%s "%s" (#%d)', 'post_updated' === $c['t'] ? 'changed' : 'deleted', $c['post']['post_title'] ?? '', $c['id'] );
					break;
				case 'option':
					$label = 'option ' . $c['name'];
					break;
				case 'term_created':
				case 'term_updated':
					$label = $c['t'] . ' #' . $c['id'];
					break;
				default:
					$label = (string) apply_filters( 'softochain_aib_describe_change', $c['t'], $c );
			}
			$out[] = $label;
		}
		return array_slice( $out, 0, 60 );
	}

	/**
	 * Restore the site to the state right after a given entry.
	 *
	 * @param string $id Entry id.
	 * @return array|\WP_Error
	 */
	public static function restore( $id ) {
		$preview = self::preview_restore( $id );
		if ( is_wp_error( $preview ) ) {
			return $preview;
		}
		$done = array();
		foreach ( $preview['steps'] as $step ) {
			$r = self::undo_entry( $step['id'] );
			if ( is_wp_error( $r ) ) {
				return $r;
			}
			$done[] = $step['id'];
		}
		return array(
			'restored_to' => $id,
			'undone'      => $done,
		);
	}

	/**
	 * Replay one entry backwards.
	 *
	 * @param string $id Entry id.
	 * @return array|\WP_Error
	 */
	private static function undo_entry( $id ) {
		$m = self::manifest( $id );
		if ( ! $m ) {
			return new \WP_Error( 'softochain_aib_missing_manifest', __( 'The saved state for that step is missing.', 'softochain-ai-builder' ), array( 'status' => 410 ) );
		}
		$items = array_reverse( (array) $m['items'] );
		$count = 0;
		foreach ( $items as $c ) {
			$handled = apply_filters( 'softochain_aib_undo_change', null, $c, $m );
			if ( null !== $handled ) {
				if ( is_wp_error( $handled ) ) {
					return $handled;
				}
				$count += (int) (bool) $handled;
				continue;
			}
			$count += (int) self::undo_change( $c );
		}
		$list = self::index();
		foreach ( $list as &$e ) {
			if ( $e['id'] === $id ) {
				$e['status']    = 'undone';
				$e['undone_at'] = time();
			}
		}
		unset( $e );
		self::save_index( $list );
		do_action( 'softochain_aib_history_undone', $id );
		return array(
			'undone'  => $id,
			'changes' => $count,
		);
	}

	/**
	 * Undo a built-in change record.
	 *
	 * @param array $c Change.
	 * @return bool
	 */
	private static function undo_change( array $c ) {
		switch ( $c['t'] ) {
			case 'post_created':
				if ( get_post( $c['id'] ) ) {
					if ( 'attachment' === ( $c['type'] ?? '' ) ) {
						wp_delete_attachment( $c['id'], true );
					} else {
						wp_delete_post( $c['id'], true );
					}
				}
				return true;
			case 'post_updated':
				return self::restore_post( $c, false );
			case 'post_deleted':
				return self::restore_post( $c, true );
			case 'option':
				if ( ! empty( $c['exists'] ) ) {
					update_option( $c['name'], maybe_unserialize( $c['old'] ) );
				} else {
					delete_option( $c['name'] );
				}
				return true;
			case 'term_created':
				if ( get_term( $c['id'], $c['taxonomy'] ) ) {
					wp_delete_term( $c['id'], $c['taxonomy'] );
				}
				return true;
			case 'term_updated':
				$t = $c['term'];
				wp_update_term(
					$c['id'],
					$c['taxonomy'],
					array(
						'name'        => $t['name'],
						'slug'        => $t['slug'],
						'description' => $t['description'],
						'parent'      => $t['parent'],
					)
				);
				return true;
		}
		return false;
	}

	/**
	 * Put a post and its meta back.
	 *
	 * @param array $c       Change.
	 * @param bool  $deleted Was it deleted.
	 * @return bool
	 */
	private static function restore_post( array $c, $deleted ) {
		$post = $c['post'];
		if ( $deleted ) {
			$post['import_id'] = $c['id'];
			$new               = wp_insert_post( wp_slash( $post ), true );
		} else {
			$new = wp_update_post( wp_slash( $post ), true );
		}
		if ( is_wp_error( $new ) || ! $new ) {
			return false;
		}
		foreach ( array_keys( get_post_meta( $new ) ) as $k ) {
			if ( ! in_array( $k, array( '_edit_lock', '_edit_last' ), true ) ) {
				delete_post_meta( $new, $k );
			}
		}
		foreach ( (array) $c['meta'] as $pair ) {
			add_post_meta( $new, $pair[0], wp_slash( maybe_unserialize( $pair[1] ) ) );
		}
		clean_post_cache( $new );
		return true;
	}
}
