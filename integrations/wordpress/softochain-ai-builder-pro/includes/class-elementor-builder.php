<?php
/**
 * Elementor adapter: writes _elementor_data (flexbox containers, heading / text-editor / button / image widgets).
 *
 * @package SoftoChain\AIBuilderPro
 */

namespace SoftoChain\AIBuilderPro;

defined( 'ABSPATH' ) || exit;

/**
 * Elementor.
 */
class Elementor_Builder extends Builder_Model implements \SoftoChain\AIBuilder\Builder_Adapter {

	/**
	 * Render a page.
	 *
	 * @param array $page Page.
	 * @param array $plan Plan.
	 * @return array content + meta.
	 */
	public function render_page( array $page, array $plan ) {
		$model = $this->model( $page );
		$data  = array();
		foreach ( $model as $sec ) {
			$data[] = $this->section( $sec );
		}
		return array(
			'content' => $this->fallback_html( $model ),
			'meta'    => array(
				'_elementor_data'          => wp_json_encode( $data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES ),
				'_elementor_edit_mode'     => 'builder',
				'_elementor_template_type' => 'wp-page',
				'_elementor_version'       => defined( 'ELEMENTOR_VERSION' ) ? ELEMENTOR_VERSION : '3.0.0',
			),
		);
	}

	/**
	 * Container.
	 *
	 * @param array $settings Settings.
	 * @param array $elements Children.
	 * @param bool  $is_inner Whether this container is nested inside another container.
	 * @return array
	 */
	private function box( array $settings, array $elements, $is_inner = false ) {
		return array(
			'id'       => $this->uid(),
			'elType'   => 'container',
			'settings' => $settings,
			'elements' => $elements,
			'isInner'  => (bool) $is_inner,
		);
	}

	/**
	 * Widget.
	 *
	 * @param string $type     Widget type.
	 * @param array  $settings Settings.
	 * @return array
	 */
	private function widget( $type, array $settings ) {
		return array(
			'id'         => $this->uid(),
			'elType'     => 'widget',
			'widgetType' => $type,
			'settings'   => $settings,
			'elements'   => array(),
		);
	}

	/**
	 * Section.
	 *
	 * @param array $sec Neutral section.
	 * @return array
	 */
	private function section( array $sec ) {
		$fg   = $this->fg_color( $sec['bg'] );
		$bgc  = $this->bg_color( $sec['bg'] );
		$kids = array();
		foreach ( $sec['kids'] as $k ) {
			switch ( $k['k'] ) {
				case 'heading':
					$kids[] = $this->widget(
						'heading',
						array(
							'title'       => $k['text'],
							'header_size' => 'h' . (int) $k['level'],
							'align'       => 'center',
							'title_color' => $fg,
						)
					);
					break;
				case 'text':
					$kids[] = $this->widget(
						'text-editor',
						array(
							'editor'     => $k['html'],
							'align'      => 'center',
							'text_color' => $fg,
						)
					);
					break;
				case 'button':
					$url = esc_url_raw( $k['url'] );
					if ( '' !== $url ) {
						$kids[] = $this->widget(
							'button',
							array(
								'text'  => $k['label'],
								'link'  => array(
									'url'         => $url,
									'is_external' => '',
									'nofollow'    => '',
								),
								'align' => 'center',
							)
						);
					}
					break;
				case 'image':
					$url = esc_url_raw( $k['url'] );
					if ( '' !== $url ) {
						$kids[] = $this->widget(
							'image',
							array(
								'image' => array(
									'url' => $url,
									'id'  => '',
									'alt' => $k['alt'],
								),
							)
						);
					}
					break;
				case 'cards':
					$cards = array();
					foreach ( $k['items'] as $c ) {
						$cards[] = $this->box(
							array(
								'content_width'         => 'full',
								'flex_direction'        => 'column',
								'background_background' => 'classic',
								'background_color'      => '#ffffff',
								'padding'               => array(
									'unit'     => 'px',
									'top'      => '24',
									'right'    => '24',
									'bottom'   => '24',
									'left'     => '24',
									'isLinked' => true,
								),
							),
							array(
								$this->widget(
									'heading',
									array(
										'title'       => $c['title'],
										'header_size' => 'h3',
									)
								),
								$this->widget( 'text-editor', array( 'editor' => '<p>' . esc_html( $c['text'] ) . '</p>' ) ),
							),
							true
						);
					}
					$kids[] = $this->box(
						array(
							'content_width'  => 'full',
							'flex_direction' => 'row',
							'flex_wrap'      => 'wrap',
							'flex_gap'       => array(
								'unit'     => 'px',
								'size'     => 24,
								'column'   => '24',
								'row'      => '24',
								'isLinked' => true,
							),
						),
						$cards,
						true
					);
					break;
			}
		}
		$settings = array(
			'content_width'  => 'boxed',
			'flex_direction' => 'column',
			'padding'        => array(
				'unit'     => 'px',
				'top'      => '64',
				'right'    => '24',
				'bottom'   => '64',
				'left'     => '24',
				'isLinked' => false,
			),
		);
		if ( '' !== $bgc ) {
			$settings['background_background'] = 'classic';
			$settings['background_color']      = $bgc;
		}
		return $this->box( $settings, $kids );
	}
}
