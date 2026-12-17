/* SoftoChain AI Builder admin UI. Vanilla JS, no innerHTML with data (XSS-safe). */
( function () {
	'use strict';
	var C = window.SCAIB;
	var root = document.getElementById( 'softochain-aib-app' );
	if ( ! C || ! root ) {
		return;
	}
	var T = C.i18n;
	var state = { plan: null, warnings: [], result: null, brief: { business_name: '', description: '', category: '', language: 'en', tone: 'friendly', pages: 'Home\nAbout\nServices\nContact' }, usage: null };

	function h( tag, attrs, kids ) {
		var el = document.createElement( tag );
		Object.keys( attrs || {} ).forEach( function ( k ) {
			if ( k === 'class' ) { el.className = attrs[ k ]; }
			else if ( k.slice( 0, 2 ) === 'on' ) { el.addEventListener( k.slice( 2 ), attrs[ k ] ); }
			else if ( attrs[ k ] !== false && attrs[ k ] !== null && attrs[ k ] !== undefined ) { el.setAttribute( k, attrs[ k ] === true ? '' : attrs[ k ] ); }
		} );
		( [].concat( kids === undefined ? [] : kids ) ).forEach( function ( k ) {
			if ( k === null || k === false || k === undefined ) { return; }
			el.appendChild( typeof k === 'string' || typeof k === 'number' ? document.createTextNode( String( k ) ) : k );
		} );
		return el;
	}

	function api( path, method, body ) {
		var opts = { method: method || 'GET', credentials: 'same-origin', headers: { 'X-WP-Nonce': C.nonce, 'Content-Type': 'application/json' } };
		if ( body !== undefined ) { opts.body = JSON.stringify( body ); }
		return fetch( C.root + path, opts ).then( function ( r ) {
			return r.json().catch( function () { return {}; } ).then( function ( j ) {
				if ( ! r.ok ) {
					var e = new Error( ( j && j.message ) || T.error );
					e.details = j && j.data && j.data.errors;
					throw e;
				}
				return j;
			} );
		}, function () { throw new Error( T.network ); } );
	}

	function field( label, input, help ) {
		return h( 'div', { class: 'scaib-field' }, [ h( 'label', {}, [ h( 'span', { class: 'scaib-label' }, label ), input ] ), help ? h( 'p', { class: 'description' }, help ) : null ] );
	}
	function notice( kind, msg, details ) {
		return h( 'div', { class: 'notice notice-' + kind + ' inline scaib-notice', role: kind === 'error' ? 'alert' : 'status' }, [
			h( 'p', {}, msg ),
			details && details.length ? h( 'ul', {}, details.slice( 0, 8 ).map( function ( d ) { return h( 'li', {}, d ); } ) ) : null
		] );
	}
	function mount( nodes ) {
		root.textContent = '';
		[].concat( nodes ).forEach( function ( n ) { if ( n ) { root.appendChild( n ); } } );
	}
	function tabsNav() {
		var items = [ [ 'wizard', T.wizardTitle ], [ 'settings', T.settingsTitle ], [ 'connect', T.connectTitle ], [ 'pro', T.proTitle ] ];
		return h( 'p', { class: 'scaib-hint' }, '' );
	}
	function usageLine() {
		if ( ! state.usage ) { return null; }
		var u = state.usage;
		return h( 'p', { class: 'scaib-usage' }, T.usage + ': ' + u.used + ' / ' + ( u.limit ? u.limit : T.unlimited ) );
	}

	/* ---------- Wizard ---------- */
	function wizard() {
		var b = state.brief;
		var err = state.error ? notice( 'error', state.error.message, state.error.details ) : null;
		var name = h( 'input', { type: 'text', class: 'regular-text', value: b.business_name, maxlength: '120', required: true } );
		var idea = h( 'textarea', { rows: '4', class: 'large-text', maxlength: '1200' }, b.description );
		var cat = h( 'input', { type: 'text', class: 'regular-text', value: b.category, maxlength: '80', placeholder: 'Restaurant, Agency, Clinic…' } );
		var lang = h( 'select', {}, [ h( 'option', { value: 'en', selected: b.language === 'en' }, T.english ), h( 'option', { value: 'bn', selected: b.language === 'bn' }, T.bangla ) ] );
		var tone = h( 'select', {}, [ 'friendly', 'professional', 'bold', 'playful', 'luxury' ].map( function ( t ) { return h( 'option', { value: t, selected: b.tone === t }, t ); } ) );
		var pages = h( 'textarea', { rows: '5', class: 'large-text' }, b.pages );
		var btn = h( 'button', { type: 'submit', class: 'button button-primary button-hero' }, T.generate );
		var form = h( 'form', { class: 'scaib-card', onsubmit: function ( e ) {
			e.preventDefault();
			state.brief = { business_name: name.value, description: idea.value, category: cat.value, language: lang.value, tone: tone.value, pages: pages.value };
			state.error = null;
			btn.disabled = true;
			mount( [ h( 'div', { class: 'scaib-card scaib-busy', role: 'status' }, [ h( 'span', { class: 'spinner is-active' } ), ' ' + T.generating ] ) ] );
			api( 'plan/generate', 'POST', {
				business_name: name.value, description: idea.value, category: cat.value, language: lang.value, tone: tone.value,
				pages: pages.value.split( /\n+/ ).map( function ( s ) { return s.trim(); } ).filter( Boolean )
			} ).then( function ( r ) { state.plan = r.plan; state.warnings = r.warnings || []; state.usage = r.usage; render( 'review' ); },
				function ( ex ) { state.error = { message: ex.message, details: ex.details }; render( 'wizard' ); } );
		} }, [
			h( 'h2', {}, T.wizardTitle ), h( 'p', {}, T.wizardIntro ), usageLine(),
			field( T.businessName, name ), field( T.idea, idea ), field( T.category, cat ), field( T.language, lang ), field( T.tone, tone ),
			field( T.pages, pages, T.pagesHelp ), btn
		] );
		mount( [ err, form ] );
	}

	/* ---------- Review ---------- */
	function review() {
		var p = state.plan;
		var err = state.error ? notice( 'error', state.error.message, state.error.details ) : null;
		var title = h( 'input', { type: 'text', class: 'regular-text', value: p.site.title } );
		var tag = h( 'input', { type: 'text', class: 'regular-text', value: p.site.tagline || '' } );
		title.addEventListener( 'input', function () { p.site.title = title.value; } );
		tag.addEventListener( 'input', function () { p.site.tagline = tag.value; } );
		var swatches = h( 'div', { class: 'scaib-swatches' }, Object.keys( p.theme.colors || {} ).map( function ( k ) {
			return h( 'span', { class: 'scaib-swatch', title: k + ' ' + p.theme.colors[ k ], style: 'background:' + p.theme.colors[ k ] }, '' );
		} ) );
		var pageCards = p.pages.map( function ( pg ) {
			var t = h( 'input', { type: 'text', class: 'regular-text', value: pg.title } );
			t.addEventListener( 'input', function () { pg.title = t.value; } );
			return h( 'details', { class: 'scaib-page', open: true }, [
				h( 'summary', {}, pg.title + ' — ' + pg.sections.length + ' ' + T.sections ),
				field( T.pageLabel, t ),
				h( 'ol', {}, pg.sections.map( function ( s ) { return h( 'li', {}, [ h( 'strong', {}, s.type ), s.heading ? ': ' + s.heading : '' ] ); } ) )
			] );
		} );
		var json = h( 'textarea', { rows: '12', class: 'large-text code' }, JSON.stringify( p, null, 2 ) );
		var jerr = h( 'div', {} );
		var apply = h( 'button', { type: 'button', class: 'button', onclick: function () {
			jerr.textContent = '';
			api( 'plan/validate', 'POST', { plan: safeParse( json.value ) } ).then( function ( r ) {
				if ( ! r.valid ) { jerr.appendChild( notice( 'error', T.error, r.errors ) ); return; }
				state.plan = r.plan; state.warnings = r.warnings || []; render( 'review' );
			}, function ( ex ) { jerr.appendChild( notice( 'error', ex.message ) ); } );
		} }, T.applyJson );
		var build = h( 'button', { type: 'button', class: 'button button-primary button-hero', onclick: function () {
			state.error = null;
			mount( [ h( 'div', { class: 'scaib-card scaib-busy', role: 'status' }, [ h( 'span', { class: 'spinner is-active' } ), ' ' + T.building ] ) ] );
			api( 'site/build', 'POST', { plan: state.plan } ).then( function ( r ) { state.result = r; render( 'done' ); },
				function ( ex ) { state.error = { message: ex.message, details: ex.details }; render( 'review' ); } );
		} }, T.build );
		mount( [ err, h( 'div', { class: 'scaib-card' }, [
			h( 'h2', {}, T.reviewTitle ), h( 'p', {}, T.reviewHelp ),
			state.warnings.length ? notice( 'warning', T.warnings, state.warnings ) : null,
			field( T.siteTitle, title ), field( T.tagline, tag ), h( 'p', {}, [ h( 'strong', {}, T.colors + ': ' ), swatches ] ),
			h( 'div', {}, pageCards ),
			h( 'details', {}, [ h( 'summary', {}, T.planJson ), json, apply, jerr ] ),
			h( 'p', { class: 'scaib-actions' }, [ h( 'button', { type: 'button', class: 'button', onclick: function () { render( 'wizard' ); } }, T.back ), ' ', build ] )
		] ) ] );
	}
	function safeParse( s ) { try { return JSON.parse( s ); } catch ( e ) { return null; } }

	/* ---------- Done ---------- */
	function done() {
		var r = state.result || {};
		var links = [ h( 'a', { class: 'button button-primary', href: r.home_url || C.siteUrl, target: '_blank', rel: 'noopener' }, T.viewSite ) ];
		var hp = ( r.pages || [] ).filter( function ( x ) { return x.is_home; } )[ 0 ];
		if ( hp ) { links.push( ' ' ); links.push( h( 'a', { class: 'button', href: hp.edit_url }, T.editHome ) ); }
		links.push( ' ' );
		links.push( h( 'button', { type: 'button', class: 'button', onclick: function () { state.plan = null; state.result = null; render( 'wizard' ); } }, T.startOver ) );
		mount( [ h( 'div', { class: 'scaib-card' }, [
			h( 'h2', {}, T.doneTitle ),
			h( 'ul', {}, ( r.pages || [] ).map( function ( p ) { return h( 'li', {}, [ h( 'a', { href: p.url, target: '_blank', rel: 'noopener' }, p.title ), ' ', h( 'a', { href: p.edit_url }, '✎' ) ] ); } ) ),
			r.warnings && r.warnings.length ? notice( 'warning', T.warnings, r.warnings ) : null,
			h( 'p', {}, links )
		] ) ] );
	}

	/* ---------- Settings ---------- */
	function settings() {
		mount( [ h( 'div', { class: 'scaib-card' }, [ h( 'span', { class: 'spinner is-active' } ) ] ) ] );
		Promise.all( [ api( 'settings' ), api( 'providers' ) ] ).then( function ( res ) {
			var s = res[ 0 ], pr = res[ 1 ];
			var sel = h( 'select', {}, pr.providers.map( function ( p ) { return h( 'option', { value: p.id, selected: p.id === s.provider }, p.label + ( p.configured ? '' : ' (' + T.notConfigured + ')' ) ); } ) );
			var limit = h( 'input', { type: 'number', min: '0', max: '10000', value: String( s.daily_limit ) } );
			var holder = h( 'div', {} );
			var status = h( 'div', {} );
			var inputs = {}, clears = {};
			function drawFields() {
				holder.textContent = '';
				var p = pr.providers.filter( function ( x ) { return x.id === sel.value; } )[ 0 ];
				holder.appendChild( h( 'p', { class: 'description scaib-note' }, p.note ) );
				var vals = ( s.providers && s.providers[ p.id ] ) || {};
				Object.keys( p.fields || {} ).forEach( function ( name ) {
					var type = p.fields[ name ];
					var labelText = { api_key: T.apiKey, model: T.model, base_url: T.baseUrl, endpoint: T.endpoint, token: T.token }[ name ] || name;
					var key = p.id + '.' + name;
					if ( type === 'secret' ) {
						var inp = h( 'input', { type: 'password', class: 'regular-text', autocomplete: 'new-password', placeholder: vals[ name + '_set' ] ? '••••••••' : '' } );
						inputs[ key ] = inp;
						var clr = h( 'input', { type: 'checkbox' } ); clears[ key ] = clr;
						holder.appendChild( field( labelText, inp, vals[ name + '_set' ] ? T.keyStored + ' ' + vals[ name + '_hint' ] + '). ' + T.keyKeep : '' ) );
						if ( vals[ name + '_set' ] ) { holder.appendChild( h( 'label', {}, [ clr, ' ' + T.removeKey ] ) ); }
					} else {
						inputs[ key ] = h( 'input', { type: type === 'url' ? 'url' : 'text', class: 'regular-text', value: vals[ name ] || '' } );
						holder.appendChild( field( labelText, inputs[ key ] ) );
					}
				} );
			}
			sel.addEventListener( 'change', drawFields );
			drawFields();
			function collect() {
				var out = { provider: sel.value, daily_limit: parseInt( limit.value || '0', 10 ), providers: {} };
				Object.keys( inputs ).forEach( function ( k ) {
					var parts = k.split( '.' ); out.providers[ parts[ 0 ] ] = out.providers[ parts[ 0 ] ] || {};
					out.providers[ parts[ 0 ] ][ parts[ 1 ] ] = inputs[ k ].value;
					if ( clears[ k ] && clears[ k ].checked ) { out.providers[ parts[ 0 ] ][ parts[ 1 ] + '_clear' ] = true; }
				} );
				return out;
			}
			function save( then ) {
				status.textContent = '';
				api( 'settings', 'POST', collect() ).then( function () { status.appendChild( notice( 'success', T.saved ) ); if ( then ) { then(); } else { setTimeout( settings, 600 ); } },
					function ( ex ) { status.appendChild( notice( 'error', ex.message ) ); } );
			}
			mount( [ h( 'div', { class: 'scaib-card' }, [
				h( 'h2', {}, T.settingsTitle ), field( T.provider, sel ), holder, field( T.dailyLimit, limit ),
				h( 'p', { class: 'scaib-actions' }, [
					h( 'button', { type: 'button', class: 'button button-primary', onclick: function () { save(); } }, T.save ), ' ',
					h( 'button', { type: 'button', class: 'button', onclick: function () {
						save( function () { api( 'providers/test', 'POST', {} ).then( function () { status.appendChild( notice( 'success', T.testOk ) ); }, function ( ex ) { status.appendChild( notice( 'error', ex.message ) ); } ); } );
					} }, T.test )
				] ), status
			] ) ] );
		}, function ( ex ) { mount( [ notice( 'error', ex.message ) ] ); } );
	}

	/* ---------- Connect agents ---------- */
	function copyBox( text ) {
		var code = h( 'code', { class: 'scaib-code' }, text );
		var b = h( 'button', { type: 'button', class: 'button button-small', onclick: function () {
			if ( navigator.clipboard ) { navigator.clipboard.writeText( text ); b.textContent = T.copied; }
		} }, T.copy );
		return h( 'p', {}, [ code, ' ', b ] );
	}
	function connect() {
		mount( [ h( 'div', { class: 'scaib-card' }, [
			h( 'h2', {}, T.connectTitle ),
			h( 'p', {}, 'Your own AI client (ChatGPT, Claude, Antigravity or any MCP-capable agent) can drive this site through a narrow, permission-checked set of site-building tools. No arbitrary PHP, database or file access is exposed.' ),
			h( 'h3', {}, '1. MCP endpoint' ), copyBox( C.mcpUrl ),
			h( 'h3', {}, '2. Authentication' ),
			h( 'p', {}, [ 'Create an Application Password for a user with the needed role (', h( 'a', { href: C.profile }, 'Users → Profile' ), '), then send it as HTTP Basic auth: user name + application password. HTTPS is strongly recommended.' ] ),
			h( 'h3', {}, '3. Tools' ),
			h( 'p', {}, 'get_site_info, generate_site_plan, validate_site_plan, build_site, create_page, update_page, create_menu, create_pattern, add_media. Each tool checks the WordPress capability of the signed-in user.' ),
			h( 'h3', {}, 'Antigravity / Google sign-in' ),
			h( 'p', {}, 'There is no public API that lets a WordPress plugin use a Google or Antigravity account sign-in as an AI provider, so we do not fake one. Use a Gemini API key under “AI provider”, or add this MCP endpoint to Antigravity as an MCP server.' ),
			h( 'h3', {}, 'Optional: Novamira' ),
			h( 'p', {}, [ 'This plugin registers its tools with the WordPress Abilities API' + ( C.abilities ? ' (active on this site)' : ' (needs WordPress 6.9+)' ) + ', so MCP servers built on it, such as ', h( 'a', { href: C.novamira, target: '_blank', rel: 'noopener' }, 'Novamira' ), ', can list them. Novamira itself is a separate, more powerful (developer-level) plugin that you install yourself.' ] )
		] ) ] );
	}

	/* ---------- Pro ---------- */
	function pro() {
		mount( [ h( 'div', { class: 'scaib-card' }, [ h( 'span', { class: 'spinner is-active' } ) ] ) ] );
		api( 'providers' ).then( function ( r ) {
			mount( [ h( 'div', { class: 'scaib-card' }, [
				h( 'h2', {}, T.proTitle ), h( 'p', {}, T.proText ),
				h( 'ul', { class: 'scaib-builders' }, r.builders.map( function ( b ) {
					return h( 'li', {}, [ h( 'strong', {}, b.label ), ' ', h( 'span', { class: 'scaib-badge ' + ( b.available ? 'ok' : 'locked' ) }, b.available ? T.available : '🔒 ' + T.locked ) ] );
				} ) )
			] ) ] );
		}, function ( ex ) { mount( [ notice( 'error', ex.message ) ] ); } );
	}

	function render( view ) {
		if ( view === 'wizard' ) { api( 'usage' ).then( function ( u ) { state.usage = u; wizard(); }, function () { wizard(); } ); return; }
		( { review: review, done: done, settings: settings, connect: connect, pro: pro } )[ view ]();
	}
	render( C.tab );
}() );
