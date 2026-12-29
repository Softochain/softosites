<?php
/**
 * Bricks adapter: writes the flat element list Bricks stores in _bricks_page_content_2.
 * NOT TESTED against a real Bricks install (Bricks is a paid theme); built from the documented data format.
 *
 * @package SoftoChain\AIBuilderPro
 */

namespace SoftoChain\AIBuilderPro;

defined( 'ABSPATH' ) || exit;

/**
 * Bricks.
 */
class Bricks_Builder extends Builder_Model implements \SoftoChain\AIBuilder\Builder_Adapter {

	/**
	 * Flat element list being built.
	 *
	 * @var array
	 */
	private $els = array();

	/**
	 * Render.
	 *
	 * @param array $page Page.
	 * @param array $plan Plan.
	 * @return array
	 */
	public function render_page( array $page, array $plan ) {
		$this->els = array();
		$model     = $this->model( $page );
		foreach ( $model as $sec ) {
			$sid = $this->add( 'section', 0, array() );
			$cid = $this->add(
				'container',
				$sid,
				array(
					'_direction'  => 'column',
					'_alignItems' => 'center',
					'_padding'    => array(
						'top'    => '64',
						'bottom' => '64',
						'left'   => '24',
						'right'  => '24',
					),
				)
			);
			$bgc = $this->bg_color( $sec['bg'] );
			if ( '' !== $bgc ) {
				$this->els[ $this->index( $sid ) ]['settings']['_background'] = array( 'color' => array( 'hex' => $bgc ) );
			}
			$fg = $this->fg_color( $sec['bg'] );
			foreach ( $sec['kids'] as $k ) {
				switch ( $k['k'] ) {
					case 'heading':
						$this->add(
							'heading',
							$cid,
							array(
								'text'        => $k['text'],
								'tag'         => 'h' . (int) $k['level'],
								'_typography' => array( 'color' => array( 'hex' => $fg ) ),
							)
						);
						break;
					case 'text':
						$this->add(
							'text-basic',
							$cid,
							array(
								'text'        => $k['html'],
								'_typography' => array( 'color' => array( 'hex' => $fg ) ),
							)
						);
						break;
					case 'button':
						$url = esc_url_raw( $k['url'] );
						if ( '' !== $url ) {
							$this->add(
								'button',
								$cid,
								array(
									'text' => $k['label'],
									'link' => array(
										'type' => 'external',
										'url'  => $url,
									),
								)
							);
						}
						break;
					case 'image':
						$url = esc_url_raw( $k['url'] );
						if ( '' !== $url ) {
							$this->add(
								'image',
								$cid,
								array(
									'image' => array(
										'url'      => $url,
										'external' => true,
									),
								)
							);
						}
						break;
					case 'cards':
						$row = $this->add(
							'block',
							$cid,
							array(
								'_direction' => 'row',
								'_flexWrap'  => 'wrap',
								'_columnGap' => '24',
							)
						);
						foreach ( $k['items'] as $c ) {
							$card = $this->add(
								'block',
								$row,
								array(
									'_background' => array( 'color' => array( 'hex' => '#ffffff' ) ),
									'_padding'    => array(
										'top'    => '24',
										'bottom' => '24',
										'left'   => '24',
										'right'  => '24',
									),
								)
							);
							$this->add(
								'heading',
								$card,
								array(
									'text' => $c['title'],
									'tag'  => 'h3',
								)
							);
							$this->add( 'text-basic', $card, array( 'text' => '<p>' . esc_html( $c['text'] ) . '</p>' ) );
						}
						break;
				}
			}
		}
		return array(
			'content' => $this->fallback_html( $model ),
			'meta'    => array(
				'_bricks_page_content_2' => $this->els,
				'_bricks_editor_mode'    => 'bricks',
			),
		);
	}

	/**
	 * Add an element and link it to its parent.
	 *
	 * @param string $name     Element name.
	 * @param mixed  $parent   Parent id or 0.
	 * @param array  $settings Settings.
	 * @return string Id.
	 */
	private function add( $name, $parent, array $settings ) {
		$id          = $this->uid();
		$this->els[] = array(
			'id'       => $id,
			'name'     => $name,
			'parent'   => $parent,
			'children' => array(),
			'settings' => $settings ? $settings : array(),
		);
		if ( 0 !== $parent && '' !== (string) $parent ) {
			$pi = $this->index( $parent );
			if ( $pi >= 0 ) {
				$this->els[ $pi ]['children'][] = $id;
			}
		}
		return $id;
	}

	/**
	 * Index of an element id.
	 *
	 * @param string $id Id.
	 * @return int Index, or -1 if not found.
	 */
	private function index( $id ) {
		foreach ( $this->els as $i => $e ) {
			if ( $e['id'] === $id ) {
				return $i;
			}
		}
		return -1;
	}
}
