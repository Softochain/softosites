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
			'description' => 'Undo the most recent change made through this plugin (restores the exact earlier state).',
			'schema'      => array(
				'type'       => 'object',
				'properties' => array( 'id' => $id ),
			),
			'cap'         => 'manage_options',
			'audit_only'  => true,
			'destructive' => true,
			'callback'    => static function ( $in ) {
				return History::undo( isset( $in['id'] ) ? sanitize_text_field( $in['id'] ) : '' );
			},
		);
		$tools['history-restore'] = array(
			'label'       => __( 'Restore an earlier version', 'softochain-ai-builder' ),
			'description' => 'Rewind the site to the state right after a history entry. Without confirm=true it only returns a preview of what would be undone.',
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
				$id = sanitize_text_field( $in['id'] );
				return empty( $in['confirm'] ) ? History::preview_restore( $id ) : History::restore( $id );
			},
		);
		return $tools;
	}
}
