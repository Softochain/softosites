<?php
/**
 * Brief -> validated site plan, with one automatic repair attempt.
 *
 * @package SoftoChain\AIBuilder
 */

namespace SoftoChain\AIBuilder;

defined( 'ABSPATH' ) || exit;

/**
 * Plan generator.
 */
class Plan_Generator {

	/**
	 * Generate a plan.
	 *
	 * @param array         $input    Wizard answers.
	 * @param Provider|null $provider Override (tests).
	 * @return array|\WP_Error { plan, warnings, provider, usage }
	 */
	public static function generate( array $input, $provider = null ) {
		$brief  = Prompt::normalise_brief( $input );
		$errors = Prompt::brief_errors( $brief );
		if ( $errors ) {
			return new \WP_Error( 'softochain_aib_bad_brief', implode( ' ', $errors ), array( 'status' => 400 ) );
		}
		$limit = Usage_Limiter::check();
		if ( is_wp_error( $limit ) ) {
			return $limit;
		}
		$provider = $provider ? $provider : Provider_Registry::current();
		if ( ! $provider->is_configured() ) {
			return new \WP_Error( 'softochain_aib_not_configured', __( 'The selected AI provider is not configured. Open AI Site Builder → Settings, or switch to the Mock provider.', 'softochain-ai-builder' ), array( 'status' => 400 ) );
		}

		$system = Prompt::system();
		$text   = $provider->generate( $system, Prompt::user( $brief ) );
		if ( is_wp_error( $text ) ) {
			return $text;
		}
		Usage_Limiter::consume();

		$result = self::parse( $text );
		if ( ! empty( $result['errors'] ) ) {
			$text2 = $provider->generate( $system, Prompt::repair( $brief, $result['errors'] ) );
			if ( ! is_wp_error( $text2 ) ) {
				$result = self::parse( $text2 );
			}
		}
		if ( ! empty( $result['errors'] ) ) {
			return new \WP_Error(
				'softochain_aib_bad_plan',
				__( 'The AI answer was not a valid site plan, even after one retry. Try again or change the provider.', 'softochain-ai-builder' ),
				array(
					'status' => 502,
					'errors' => array_slice( $result['errors'], 0, 10 ),
				)
			);
		}
		return array(
			'plan'     => $result['plan'],
			'warnings' => $result['warnings'],
			'provider' => $provider->id(),
			'usage'    => Usage_Limiter::status(),
		);
	}

	/**
	 * Text -> validated plan.
	 *
	 * @param string $text Model text.
	 * @return array validate() result.
	 */
	public static function parse( $text ) {
		$json = Prompt::extract_json( $text );
		if ( null === $json ) {
			return array(
				'plan'     => null,
				'errors'   => array( 'The answer did not contain a JSON object.' ),
				'warnings' => array(),
			);
		}
		return Site_Plan::validate( $json );
	}
}
