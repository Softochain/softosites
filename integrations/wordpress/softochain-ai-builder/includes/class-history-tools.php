<?php
/**
 * History abilities: list, undo, restore.
 *
 * @package SoftoChain\AIBuilder
 */

namespace SoftoChain\AIBuilder;

defined( 'ABSPATH' ) || exit;

/**
 * History tools.
 */
class History_Tools {

	/**
	 * Hooks.
	 *
	 * @return void
	 */
	public static function init() {
		add_filter( 'softochain_aib_tools', array( __CLASS__, 'add_tools' ) );
	}

	/**
	 * Tools.
	 *
	 * @param array $tools Tools.
	 * @return array
	 */
	public static function add_tools( $tools ) {
		$id                       = array(
			'type'        => 'string',
			'description' => 'History entry id.',
		);
		$tools['history-list']    = array(
			'label'       => __( 'List history', 'softochain-ai-builder' ),
			'description' => 'List recent actions (newest last) with their id, status and what they changed.',
			'schema'      => array(
				'type'       => 'object',
				'properties' => array( 'limit' => array( 'type' => array( 'number', 'string' ) ) ),
			),
			'cap'         => 'manage_options',
			'readonly'    => true,
			'callback'    => static function ( $in ) {
				$list = History::index();
				$n    = min( 200, max( 1, (int) ( $in['limit'] ?? 30 ) ) );
				return array( 'entries' => array_slice( $list, -$n ) );
			},
		);
		$tools['history-undo']    = array(
			'label'       => __( 'Undo the last step', 'softochain-ai-builder' ),
			'description' => 'Undo the most recent change made through this plugin (restores the exact earlier state). Every undo saves a backup entry first; pass that backup id to reverse the undo. The result lists warnings, e.g. rows added after the snapshot that the undo removed.',
			'schema'      => array(
				'type'       => 'object',
				'properties' => array( 'id' => $id ),
			),
			'cap'         => 'manage_options',
			'audit_only'  => true,
			'destructive' => true,
			'callback'    => static function ( $in ) {
				$id = isset( $in['id'] ) ? sanitize_text_field( (string) $in['id'] ) : '';
				if ( '' !== $id && ! History::valid_id( $id ) ) {
					return new \WP_Error( 'softochain_aib_not_latest', __( 'Only the latest step can be undone on its own. Use Restore to go back further.', 'softochain-ai-builder' ), array( 'status' => 409 ) );
				}
				return History::undo( $id );
			},
		);
		$tools['history-restore'] = array(
			'label'       => __( 'Restore an earlier version', 'softochain-ai-builder' ),
			'description' => 'Rewind the site to the state right after a history entry. Without confirm=true it only returns a preview of what would be undone (including warnings about rows added since a database snapshot). Each undone step leaves a backup entry so the restore can be reversed.',
			'schema'      => array(
				'type'       => 'object',
				'properties' => array(
					'id'      => $id,
					'confirm' => array( 'type' => 'boolean' ),
				),
				'required'   => array( 'id' ),
			),
			'cap'         => 'manage_options',
			'audit_only'  => true,
			'destructive' => true,
			'callback'    => static function ( $in ) {
				$id = sanitize_text_field( (string) $in['id'] );
				if ( ! History::valid_id( $id ) ) {
					return new \WP_Error( 'softochain_aib_unknown_version', __( 'That version is not available (it may have been pruned or already undone).', 'softochain-ai-builder' ), array( 'status' => 404 ) );
				}
				return empty( $in['confirm'] ) ? History::preview_restore( $id ) : History::restore( $id );
			},
		);
		return $tools;
	}
}
