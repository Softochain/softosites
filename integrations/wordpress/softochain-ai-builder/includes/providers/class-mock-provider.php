<?php
/**
 * Offline mock provider: deterministic plan from the brief, no network, no key.
 *
 * @package SoftoChain\AIBuilder
 */

namespace SoftoChain\AIBuilder\Providers;

use SoftoChain\AIBuilder\Prompt;

defined( 'ABSPATH' ) || exit;

/**
 * Mock adapter used for tests, demos and as the safe default.
 */
class Mock_Provider extends Abstract_Provider {

	/**
	 * Id.
	 *
	 * @return string
	 */
	public function id() {
		return 'mock';
	}

	/**
	 * Label.
	 *
	 * @return string
	 */
	public function label() {
		return __( 'Mock (offline demo, no key)', 'softochain-ai-builder' );
	}

	/**
	 * Note.
	 *
	 * @return string
	 */
	public function note() {
		return __( 'Builds a sample plan from your answers without calling any AI. Use it to try the builder.', 'softochain-ai-builder' );
	}

	/**
	 * Always ready.
	 *
	 * @return bool
	 */
	public function is_configured() {
		return true;
	}

	/**
	 * Build a plan from the BRIEF_JSON line in the prompt.
	 *
	 * @param string $system System prompt (unused).
	 * @param string $user   User prompt.
	 * @return string JSON plan.
	 */
	public function generate( $system, $user ) {
		$brief = Prompt::extract_brief( $user );
		$bn    = isset( $brief['language'] ) && 'bn' === $brief['language'];
		$name  = ! empty( $brief['business_name'] ) ? $brief['business_name'] : ( $bn ? 'আমার ব্যবসা' : 'My Business' );
		$desc  = ! empty( $brief['description'] ) ? $brief['description'] : '';
		$cat   = ! empty( $brief['category'] ) ? $brief['category'] : 'business';
		$tone  = ! empty( $brief['tone'] ) ? $brief['tone'] : 'friendly';
		$want  = ! empty( $brief['pages'] ) && is_array( $brief['pages'] ) ? $brief['pages'] : array( 'home', 'about', 'services', 'contact' );

		$t = $bn ? self::bn( $name, $desc, $cat ) : self::en( $name, $desc, $cat, $tone );

		$pages = array();
		foreach ( $want as $slug ) {
			$slug = sanitize_title( $slug );
			if ( isset( $t['pages'][ $slug ] ) ) {
				$pages[] = $t['pages'][ $slug ];
			}
		}
		if ( ! $pages ) {
			$pages[] = $t['pages']['home'];
		}
		$plan = array(
			'version' => 1,
			'site'    => array(
				'title'    => $name,
				'tagline'  => $t['tagline'],
				'language' => $bn ? 'bn' : 'en',
				'category' => $cat,
			),
			'theme'   => array(
				'colors' => array(
					'primary'    => '#0f766e',
					'secondary'  => '#134e4a',
					'accent'     => '#fbbf24',
					'background' => '#ffffff',
					'text'       => '#0f172a',
				),
				'fonts'  => array(
					'heading' => 'serif',
					'body'    => 'sans',
				),
			),
			'pages'   => $pages,
			'posts'   => array(
				array(
					'title'      => $t['post_title'],
					'slug'       => 'welcome',
					'excerpt'    => $t['post_excerpt'],
					'paragraphs' => $t['post_paras'],
				),
			),
		);
		if ( preg_match( '/shop|store|e-?commerce|retail|fashion|cloth|boutique|gift|grocer|দোকান|শপ/iu', $cat . ' ' . $desc ) ) {
			$plan['shop'] = array(
				'enabled'  => true,
				'currency' => 'BDT',
				'country'  => 'BD',
				'cod'      => true,
				'products' => array(
					array(
						'name'        => $bn ? 'জনপ্রিয় পণ্য ১' : 'Signature item',
						'description' => $desc,
						'price'       => '1200',
						'category'    => $bn ? 'নতুন' : 'New',
					),
					array(
						'name'        => $bn ? 'জনপ্রিয় পণ্য ২' : 'Everyday essential',
						'description' => $desc,
						'price'       => '850',
						'category'    => $bn ? 'নতুন' : 'New',
					),
					array(
						'name'        => $bn ? 'বিশেষ অফার' : 'Value bundle',
						'description' => $desc,
						'price'       => '2200',
						'category'    => $bn ? 'অফার' : 'Offers',
					),
				),
			);
		}
		return wp_json_encode( $plan, JSON_UNESCAPED_UNICODE );
	}

	/**
	 * English content.
	 *
	 * @param string $name Name.
	 * @param string $desc Description.
	 * @param string $cat  Category.
	 * @param string $tone Tone.
	 * @return array
	 */
	private static function en( $name, $desc, $cat, $tone ) {
		$about = '' !== $desc ? $desc : "$name is a $cat business built on honest work and friendly service.";
		return array(
			'tagline'      => "Welcome to $name",
			'post_title'   => "Welcome to $name",
			'post_excerpt' => "A short hello from the $name team.",
			'post_paras'   => array( "We are glad you are here. $about", 'Check back soon for news, tips and updates.' ),
			'pages'        => array(
				'home'     => array(
					'slug'     => 'home',
					'title'    => 'Home',
					'is_home'  => true,
					'in_menu'  => true,
					'sections' => array(
						array(
							'type'         => 'hero',
							'heading'      => $name,
							'subheading'   => $about,
							'cta_label'    => 'Get in touch',
							'cta_url'      => '/contact',
							'image_prompt' => "Photo that represents $cat: $name",
						),
						array(
							'type'    => 'features',
							'heading' => 'Why choose us',
							'intro'   => 'What makes us different.',
							'items'   => array(
								array(
									'title' => 'Quality',
									'text'  => 'Careful work, every time.',
								),
								array(
									'title' => 'Fair prices',
									'text'  => 'Clear pricing with no surprises.',
								),
								array(
									'title' => 'Real support',
									'text'  => 'A real person answers your questions.',
								),
							),
						),
						array(
							'type'  => 'stats',
							'items' => array(
								array(
									'value' => '500+',
									'label' => 'Happy customers',
								),
								array(
									'value' => '10+',
									'label' => 'Years of experience',
								),
								array(
									'value' => '24/7',
									'label' => 'Support',
								),
							),
						),
						array(
							'type'    => 'testimonials',
							'heading' => 'What customers say',
							'items'   => array(
								array(
									'quote'  => 'Great service and quick delivery.',
									'author' => 'A happy customer',
								),
								array(
									'quote'  => 'Friendly team, would recommend.',
									'author' => 'Another customer',
								),
							),
						),
						array(
							'type'      => 'cta',
							'heading'   => 'Ready to start?',
							'text'      => "Tell us about your project and $name will get back to you.",
							'cta_label' => 'Contact us',
							'cta_url'   => '/contact',
						),
					),
				),
				'about'    => array(
					'slug'     => 'about',
					'title'    => 'About',
					'in_menu'  => true,
					'sections' => array(
						array(
							'type'         => 'about',
							'heading'      => "About $name",
							'paragraphs'   => array( $about, 'Our promise is simple: do good work and treat people well.' ),
							'image_prompt' => "Team photo of $name",
						),
						array(
							'type'    => 'faq',
							'heading' => 'Questions',
							'items'   => array(
								array(
									'question' => 'How do I get started?',
									'answer'   => 'Use the contact page and we will reply quickly.',
								),
								array(
									'question' => 'Where are you based?',
									'answer'   => 'See the contact page for our address and hours.',
								),
							),
						),
					),
				),
				'services' => array(
					'slug'     => 'services',
					'title'    => 'Services',
					'in_menu'  => true,
					'sections' => array(
						array(
							'type'    => 'services',
							'heading' => 'Our services',
							'items'   => array(
								array(
									'title' => 'Consultation',
									'text'  => 'We listen first, then suggest the best option.',
								),
								array(
									'title' => 'Delivery',
									'text'  => 'Reliable work delivered on time.',
								),
								array(
									'title' => 'Support',
									'text'  => 'Help whenever you need it.',
								),
							),
						),
						array(
							'type'    => 'pricing',
							'heading' => 'Simple pricing',
							'items'   => array(
								array(
									'name'      => 'Starter',
									'price'     => '$29',
									'features'  => array( 'Basic service', 'Email support' ),
									'cta_label' => 'Choose',
								),
								array(
									'name'      => 'Standard',
									'price'     => '$59',
									'features'  => array( 'Everything in Starter', 'Priority support' ),
									'cta_label' => 'Choose',
								),
							),
						),
					),
				),
				'contact'  => array(
					'slug'     => 'contact',
					'title'    => 'Contact',
					'in_menu'  => true,
					'sections' => array(
						array(
							'type'    => 'contact',
							'heading' => 'Contact us',
							'text'    => 'We would love to hear from you.',
							'email'   => 'hello@example.com',
							'phone'   => '+880 1700-000000',
							'address' => 'Dhaka, Bangladesh',
							'hours'   => 'Sat–Thu, 9am–6pm',
						),
					),
				),
			),
		);
	}

	/**
	 * Bangla content.
	 *
	 * @param string $name Name.
	 * @param string $desc Description.
	 * @param string $cat  Category.
	 * @return array
	 */
	private static function bn( $name, $desc, $cat ) {
		$about = '' !== $desc ? $desc : "$name একটি বিশ্বস্ত প্রতিষ্ঠান, যারা সততা ও আন্তরিক সেবায় বিশ্বাসী।";
		return array(
			'tagline'      => "$name-এ স্বাগতম",
			'post_title'   => "$name-এ স্বাগতম",
			'post_excerpt' => "$name পরিবারের পক্ষ থেকে শুভেচ্ছা।",
			'post_paras'   => array( "আপনাকে স্বাগতম। $about", 'নতুন খবর ও টিপসের জন্য আবার ঘুরে আসুন।' ),
			'pages'        => array(
				'home'     => array(
					'slug'     => 'home',
					'title'    => 'হোম',
					'is_home'  => true,
					'in_menu'  => true,
					'sections' => array(
						array(
							'type'         => 'hero',
							'heading'      => $name,
							'subheading'   => $about,
							'cta_label'    => 'যোগাযোগ করুন',
							'cta_url'      => '/contact',
							'image_prompt' => "$name — $cat",
						),
						array(
							'type'    => 'features',
							'heading' => 'কেন আমাদের বেছে নেবেন',
							'intro'   => 'আমাদের বিশেষত্ব',
							'items'   => array(
								array(
									'title' => 'মান',
									'text'  => 'প্রতিটি কাজে যত্ন ও দক্ষতা।',
								),
								array(
									'title' => 'সঠিক দাম',
									'text'  => 'স্বচ্ছ মূল্য, কোনো লুকানো খরচ নেই।',
								),
								array(
									'title' => 'আন্তরিক সাপোর্ট',
									'text'  => 'আপনার প্রশ্নের উত্তর দেবেন সত্যিকারের মানুষ।',
								),
							),
						),
						array(
							'type'  => 'stats',
							'items' => array(
								array(
									'value' => '৫০০+',
									'label' => 'সন্তুষ্ট গ্রাহক',
								),
								array(
									'value' => '১০+',
									'label' => 'বছরের অভিজ্ঞতা',
								),
								array(
									'value' => '২৪/৭',
									'label' => 'সাপোর্ট',
								),
							),
						),
						array(
							'type'    => 'testimonials',
							'heading' => 'গ্রাহকরা যা বলছেন',
							'items'   => array(
								array(
									'quote'  => 'দারুণ সেবা, দ্রুত ডেলিভারি।',
									'author' => 'একজন গ্রাহক',
								),
								array(
									'quote'  => 'আন্তরিক টিম, সবাইকে সুপারিশ করব।',
									'author' => 'আরেকজন গ্রাহক',
								),
							),
						),
						array(
							'type'      => 'cta',
							'heading'   => 'শুরু করতে প্রস্তুত?',
							'text'      => "আপনার প্রয়োজন জানান, $name দ্রুত যোগাযোগ করবে।",
							'cta_label' => 'যোগাযোগ',
							'cta_url'   => '/contact',
						),
					),
				),
				'about'    => array(
					'slug'     => 'about',
					'title'    => 'আমাদের সম্পর্কে',
					'in_menu'  => true,
					'sections' => array(
						array(
							'type'         => 'about',
							'heading'      => "$name সম্পর্কে",
							'paragraphs'   => array( $about, 'আমাদের প্রতিশ্রুতি সহজ: ভালো কাজ করা এবং মানুষকে সম্মান করা।' ),
							'image_prompt' => "$name এর টিম",
						),
						array(
							'type'    => 'faq',
							'heading' => 'সাধারণ প্রশ্ন',
							'items'   => array(
								array(
									'question' => 'কীভাবে শুরু করব?',
									'answer'   => 'যোগাযোগ পাতায় বার্তা দিন, আমরা দ্রুত উত্তর দেব।',
								),
								array(
									'question' => 'আপনারা কোথায়?',
									'answer'   => 'ঠিকানা ও সময় যোগাযোগ পাতায় দেখুন।',
								),
							),
						),
					),
				),
				'services' => array(
					'slug'     => 'services',
					'title'    => 'সেবাসমূহ',
					'in_menu'  => true,
					'sections' => array(
						array(
							'type'    => 'services',
							'heading' => 'আমাদের সেবা',
							'items'   => array(
								array(
									'title' => 'পরামর্শ',
									'text'  => 'আগে শুনি, তারপর সেরা সমাধান দিই।',
								),
								array(
									'title' => 'ডেলিভারি',
									'text'  => 'সময়মতো নির্ভরযোগ্য কাজ।',
								),
								array(
									'title' => 'সাপোর্ট',
									'text'  => 'যখন দরকার তখনই সহায়তা।',
								),
							),
						),
					),
				),
				'contact'  => array(
					'slug'     => 'contact',
					'title'    => 'যোগাযোগ',
					'in_menu'  => true,
					'sections' => array(
						array(
							'type'    => 'contact',
							'heading' => 'যোগাযোগ করুন',
							'text'    => 'আপনার কথা শুনতে চাই।',
							'email'   => 'hello@example.com',
							'phone'   => '+880 1700-000000',
							'address' => 'ঢাকা, বাংলাদেশ',
							'hours'   => 'শনি–বৃহস্পতি, সকাল ৯টা–সন্ধ্যা ৬টা',
						),
					),
				),
			),
		);
	}
}
