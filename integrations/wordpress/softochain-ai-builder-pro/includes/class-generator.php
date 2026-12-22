<?php
/**
 * Plugin generator: small WordPress features written by an AI agent live in their own folder, are loaded by this
 * add-on (not by WordPress's plugin list), go through snapshots and Undo, and switch themselves off if they crash.
 *
 * @package SoftoChain\AIBuilderPro
 */

namespace SoftoChain\AIBuilderPro;

use SoftoChain\AIBuilder\History;
use SoftoChain\AIBuilder\Fs;

defined( 'ABSPATH' ) || exit;

/**
 * Generated plugins.
 */
class Generator {

	/**
	 * Slug being loaded right now (crash attribution).
	 *
	 * @var string
	 */
	private static $loading = '';

	/**
	 * Hooks.
	 *
	 * @return void
	 */
	public static function init() {
		add_filter( 'softochain_aib_tools', array( __CLASS__, 'add_tools' ) );
		add_action( 'plugins_loaded', array( __CLASS__, 'load_all' ), 6 );
		register_shutdown_function( array( __CLASS__, 'on_shutdown' ) );
	}

	/**
	 * Folder holding all generated plugins.
	 *
	 * @return string
	 */
	public static function root() {
		return Snapshot::norm( WP_CONTENT_DIR ) . '/softochain-generated';
	}

	/**
	 * Manifest of one plugin.
	 *
	 * @param string $slug Slug.
	 * @return array|null
	 */
	public static function manifest( $slug ) {
		$raw = Fs::get( self::root() . '/' . sanitize_key( $slug ) . '/manifest.json' );
		$m   = $raw ? json_decode( $raw, true ) : null;
		return is_array( $m ) ? $m : null;
	}

	/**
	 * All generated plugins.
	 *
	 * @return array
	 */
	public static function all() {
		$out = array();
		foreach ( (array) glob( self::root() . '/*/manifest.json' ) as $mf ) {
			$m = json_decode( (string) Fs::get( $mf ), true );
			if ( is_array( $m ) && ! empty( $m['slug'] ) ) {
				$out[] = $m;
			}
		}
		return $out;
	}

	/**
	 * Write a manifest (plain file: it survives a database restore).
	 *
	 * @param array $m Manifest.
	 * @return void
	 */
	private static function save_manifest( array $m ) {
		Fs::put( self::root() . '/' . $m['slug'] . '/manifest.json', wp_json_encode( $m, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES ) );
	}

	/**
	 * Load every enabled generated plugin, one at a time, so a failure can be pinned on one of them.
	 *
	 * @return void
	 */
	public static function load_all() {
		if ( ! Entitlement::has( 'generator' ) || ! Power::enabled() ) {
			return;
		}
		foreach ( self::all() as $m ) {
			if ( empty( $m['enabled'] ) ) {
				continue;
			}
			$file = self::root() . '/' . $m['slug'] . '/plugin.php';
			if ( ! is_file( $file ) ) {
				continue;
			}
			self::$loading = $m['slug'];
			try {
				include_once $file; // phpcs:ignore WordPressVIPMinimum.Files.IncludingFile
			} catch ( \Throwable $e ) {
				self::disable_for_error( $m['slug'], get_class( $e ) . ': ' . $e->getMessage() );
			}
			self::$loading = '';
		}
	}

	/**
	 * Turn a plugin off after a crash.
	 *
	 * @param string $slug  Slug.
	 * @param string $error Message.
	 * @return void
	 */
	private static function disable_for_error( $slug, $error ) {
		$m = self::manifest( $slug );
		if ( ! $m ) {
			return;
		}
		$m['enabled']     = false;
		$m['disabled_by'] = 'crash';
		$m['disabled_at'] = time();
		$m['last_error']  = mb_substr( $error, 0, 400 );
		self::save_manifest( $m );
	}

	/**
	 * A fatal error while a generated plugin is loading (or inside its folder) switches it off.
	 *
	 * @return void
	 */
	public static function on_shutdown() {
		$e = error_get_last();
		if ( ! $e || ! in_array( $e['type'], array( E_ERROR, E_PARSE, E_CORE_ERROR, E_COMPILE_ERROR, E_RECOVERABLE_ERROR ), true ) ) {
			return;
		}
		$file = Snapshot::norm( $e['file'] );
		$slug = '';
		if ( 0 === strpos( $file, self::root() . '/' ) ) {
			$slug = explode( '/', substr( $file, strlen( self::root() ) + 1 ) )[0];
		} elseif ( '' !== self::$loading ) {
			$slug = self::$loading;
		}
		if ( '' !== $slug ) {
			self::disable_for_error( $slug, $e['message'] );
		}
	}

	/**
	 * Tools.
	 *
	 * @param array $tools Tools.
	 * @return array
	 */
	public static function add_tools( $tools ) {
		$str                              = array( 'type' => 'string' );
		$gate                             = static function ( $cb ) {
			return static function ( $in ) use ( $cb ) {
				if ( ! Entitlement::has( 'generator' ) ) {
					return new \WP_Error( 'softochain_aibp_not_licensed', __( 'The plugin generator needs SoftoChain AI Builder Pro.', 'softochain-ai-builder-pro' ), array( 'status' => 402 ) );
				}
				$in = is_array( $in ) ? $in : array();
				$ok = Power::check( false );
				if ( is_wp_error( $ok ) && 'softochain_aibp_not_licensed' !== $ok->get_error_code() ) {
					// Listing, turning a plugin off or deleting it only reduces what runs: any admin may do that.
					$name = is_array( $cb ) ? (string) $cb[1] : '';
					$safe = 'list_tool' === $name || 'delete' === $name || ( 'set_enabled' === $name && empty( $in['enabled'] ) );
					if ( ! ( $safe && Power::can_manage() ) ) {
						return $ok;
					}
				}
				return call_user_func( $cb, $in );
			};
		};
		$def                              = static function ( $label, $desc, $props, $required, $cb, $readonly = false, $destructive = false ) use ( $gate ) {
			return array(
				'label'       => $label,
				'description' => $desc,
				'schema'      => array(
					'type'                 => 'object',
					'properties'           => $props ? $props : new \stdClass(),
					'required'             => $required,
					'additionalProperties' => false,
				),
				'cap'         => 'manage_options',
				'readonly'    => $readonly,
				'destructive' => $destructive,
				'callback'    => $gate( $cb ),
			);
		};
		$tools['generate-plugin']         = $def(
			'Generate a plugin (Pro)',
			'Create or update a small plugin in its own folder. "code" is the PHP body of the main file (no opening tag); "files" adds more files (php, js, css, json, txt). It is syntax-checked, saved to history, loaded straight away when enabled, and turned off automatically if it crashes.',
			array(
				'name'        => $str,
				'slug'        => $str,
				'description' => $str,
				'code'        => $str,
				'files'       => array(
					'type'                 => 'object',
					'additionalProperties' => $str,
				),
				'enable'      => array( 'type' => 'boolean' ),
				'prompt'      => $str,
			),
			array( 'name', 'code' ),
			array( __CLASS__, 'generate' ),
			false,
			true
		);
		$tools['list-generated-plugins']  = $def( 'List generated plugins (Pro)', 'List the generated plugins and whether they are on.', array(), array(), array( __CLASS__, 'list_tool' ), true );
		$tools['set-generated-plugin']    = $def(
			'Turn a generated plugin on or off (Pro)',
			'Enable or disable a generated plugin.',
			array(
				'slug'    => $str,
				'enabled' => array( 'type' => 'boolean' ),
			),
			array( 'slug', 'enabled' ),
			array( __CLASS__, 'set_enabled' ),
			false,
			false
		);
		$tools['delete-generated-plugin'] = $def( 'Delete a generated plugin (Pro)', 'Delete a generated plugin folder. Its files are saved first, so Undo brings it back.', array( 'slug' => $str ), array( 'slug' ), array( __CLASS__, 'delete' ), false, true );
		return $tools;
	}

	/**
	 * List.
	 *
	 * @return array
	 */
	public static function list_tool() {
		return array( 'plugins' => self::all() );
	}

	/**
	 * Generate or update.
	 *
	 * @param array $in Input.
	 * @return array|\WP_Error
	 */
	public static function generate( array $in ) {
		$name = sanitize_text_field( $in['name'] );
		$slug = sanitize_key( ! empty( $in['slug'] ) ? $in['slug'] : sanitize_title( $name ) );
		if ( '' === $slug || '' === $name ) {
			return new \WP_Error( 'softochain_aibp_gen', __( 'A name is required.', 'softochain-ai-builder-pro' ), array( 'status' => 400 ) );
		}
		$dir                 = self::root() . '/' . $slug;
		$files               = array();
		$code                = preg_replace( '/^\s*<\?php\s*/i', '', (string) $in['code'] );
		$desc                = sanitize_text_field( $in['description'] ?? '' );
		$main                = "<?php\n/**\n * Plugin Name: " . str_replace( '*/', '', $name ) . "\n * Description: " . str_replace( '*/', '', $desc ) . "\n * Generated by SoftoChain AI Builder Pro. Do not edit by hand: ask the AI agent to change it.\n */\n\ndefined( 'ABSPATH' ) || exit;\n\n" . $code . "\n";
		$files['plugin.php'] = $main;
		foreach ( (array) ( $in['files'] ?? array() ) as $rel => $content ) {
			$rel = ltrim( Snapshot::norm( $rel ), '/' );
			if ( '' === $rel || false !== strpos( $rel, '..' ) || ! preg_match( '/^[A-Za-z0-9_\-\/\.]+\.(php|js|css|json|txt|html)$/', $rel ) || 'plugin.php' === $rel || 'manifest.json' === $rel ) {
				return new \WP_Error( 'softochain_aibp_gen', sprintf( /* translators: %s: file name */ __( 'The file name "%s" is not allowed.', 'softochain-ai-builder-pro' ), $rel ), array( 'status' => 400 ) );
			}
			$files[ $rel ] = (string) $content;
		}
		foreach ( $files as $rel => $content ) {
			if ( preg_match( '/\.php$/', $rel ) ) {
				$l = Power::lint( $content );
				if ( is_wp_error( $l ) ) {
					return new \WP_Error( 'softochain_aibp_syntax', $rel . ': ' . $l->get_error_message(), array( 'status' => 422 ) );
				}
			}
		}
		$old    = self::manifest( $slug );
		$enable = ! isset( $in['enable'] ) || $in['enable'];
		$m      = array(
			'slug'        => $slug,
			'name'        => $name,
			'description' => $desc,
			'version'     => $old ? ( (int) ( $old['version'] ?? 0 ) + 1 ) : 1,
			'created'     => $old['created'] ?? time(),
			'updated'     => time(),
			'enabled'     => (bool) $enable,
			'prompt'      => mb_substr( sanitize_textarea_field( $in['prompt'] ?? '' ), 0, 2000 ),
			'created_by'  => wp_get_current_user()->user_login,
			'files'       => array_keys( $files ),
		);
		$all    = array();
		foreach ( $files as $rel => $content ) {
			$abs = $dir . '/' . $rel;
			if ( ! Snapshot::file_before( $abs ) ) {
				return new \WP_Error( 'softochain_aibp_snapshot', __( 'Could not save the current state first, so nothing was written.', 'softochain-ai-builder-pro' ), array( 'status' => 500 ) );
			}
			wp_mkdir_p( dirname( $abs ) );
			Fs::put( $abs, $content );
			$all[] = $abs;
		}
		Snapshot::file_before( $dir . '/manifest.json' );
		$all[] = $dir . '/manifest.json';
		wp_mkdir_p( $dir );
		self::save_manifest( $m );
		Guard::watch( $all );
		// Load it now so the owner (and the agent) can use it in this very request.
		if ( $m['enabled'] ) {
			self::$loading = $slug;
			try {
				include_once $dir . '/plugin.php'; // phpcs:ignore WordPressVIPMinimum.Files.IncludingFile
			} catch ( \Throwable $e ) {
				self::$loading = '';
				self::disable_for_error( $slug, get_class( $e ) . ': ' . $e->getMessage() );
				return new \WP_Error( 'softochain_aibp_gen_crash', sprintf( /* translators: %s: message */ __( 'The plugin was saved but crashed while loading and was turned off: %s', 'softochain-ai-builder-pro' ), $e->getMessage() ), array( 'status' => 500 ) );
			}
			self::$loading = '';
		}
		return array(
			'slug'    => $slug,
			'version' => $m['version'],
			'enabled' => $m['enabled'],
			'folder'  => $dir,
		);
	}

	/**
	 * Enable or disable.
	 *
	 * @param array $in Input.
	 * @return array|\WP_Error
	 */
	public static function set_enabled( array $in ) {
		$m = self::manifest( $in['slug'] );
		if ( ! $m ) {
			return new \WP_Error( 'softochain_aibp_gen', __( 'Generated plugin not found.', 'softochain-ai-builder-pro' ), array( 'status' => 404 ) );
		}
		Snapshot::file_before( self::root() . '/' . $m['slug'] . '/manifest.json' );
		$m['enabled'] = (bool) $in['enabled'];
		unset( $m['disabled_by'], $m['last_error'] );
		self::save_manifest( $m );
		return array(
			'slug'    => $m['slug'],
			'enabled' => $m['enabled'],
		);
	}

	/**
	 * Delete.
	 *
	 * @param array $in Input.
	 * @return array|\WP_Error
	 */
	public static function delete( array $in ) {
		$slug = sanitize_key( $in['slug'] );
		$dir  = self::root() . '/' . $slug;
		if ( '' === $slug || ! is_dir( $dir ) ) {
			return new \WP_Error( 'softochain_aibp_gen', __( 'Generated plugin not found.', 'softochain-ai-builder-pro' ), array( 'status' => 404 ) );
		}
		$it    = new \RecursiveIteratorIterator( new \RecursiveDirectoryIterator( $dir, \FilesystemIterator::SKIP_DOTS ), \RecursiveIteratorIterator::LEAVES_ONLY );
		$paths = array();
		foreach ( $it as $f ) {
			if ( $f->isFile() ) {
				$paths[] = Snapshot::norm( $f->getPathname() );
			}
		}
		foreach ( $paths as $p ) {
			if ( ! Snapshot::file_before( $p ) ) {
				return new \WP_Error( 'softochain_aibp_snapshot', __( 'Could not save the files first, so nothing was deleted.', 'softochain-ai-builder-pro' ), array( 'status' => 500 ) );
			}
		}
		Fs::rm( $dir );
		return array(
			'deleted' => $slug,
			'files'   => count( $paths ),
		);
	}
}
