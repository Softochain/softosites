#!/usr/bin/env node
/**
 * End-to-end run of the Sites module against a real FOSSBilling 0.8.9 (container) and the mock ShopNex.
 *
 * Prerequisites (see README "Container run"): containers s3-db, s3-fb (port 8081) and s3-shopnex on one podman network,
 * module copied to modules/Sites, admin api_token set to E2E_ADMIN_TOKEN, two clients created.
 *   node run-e2e.mjs
 * Env: FB (default http://127.0.0.1:8081), E2E_ADMIN_TOKEN, CLIENT1_EMAIL, CLIENT2_EMAIL, CLIENT_PASSWORD, PODMAN.
 */

import { execFileSync } from 'node:child_process';

const FB = process.env.FB ?? 'http://127.0.0.1:8081';
const ADMIN_TOKEN = process.env.E2E_ADMIN_TOKEN ?? 'testadmintoken0123456789abcdef0123';
const C1 = process.env.CLIENT1_EMAIL ?? 'rahim.test@gmail.com';
const C2 = process.env.CLIENT2_EMAIL ?? 'karim.test@gmail.com';
const PASSWORD = process.env.CLIENT_PASSWORD ?? 'Client12345x';
const PODMAN = process.env.PODMAN ?? 'podman';
const SECRET = 'e2e-shared-secret-0123456789abcdef';

let passed = 0;
const failures = [];

function check(name, cond, detail = '') {
	if (cond) {
		passed++;
		console.log(`PASS  ${name}`);
	} else {
		failures.push(name);
		console.log(`FAIL  ${name} ${detail}`);
	}
}

function sh(container, ...args) {
	return execFileSync(PODMAN, ['exec', container, ...args], { encoding: 'utf8', timeout: 170000 });
}
const sql = (q) => sh('s3-db', 'mariadb', '-ufb', '-pfbpw', '-N', '-B', '-e', q, 'fb').trim();
async function waitMock() {
	for (let i = 0; i < 40; i++) {
		try {
			sh('s3-fb', 'php', '-r', 'exit(@file_get_contents("http://s3-shopnex:9099/state") === false ? 1 : 0);');
			return;
		} catch {
			await new Promise((res) => setTimeout(res, 2000));
		}
	}
	throw new Error('mock ShopNex did not come back');
}
const mockState = () => JSON.parse(sh('s3-fb', 'php', '-r', 'echo file_get_contents("http://s3-shopnex:9099/state");'));
const podmanCtl = (...args) => execFileSync(PODMAN, args, { encoding: 'utf8', timeout: 170000 });

class Jar {
	cookies = new Map();
	absorb(res) {
		for (const c of res.headers.getSetCookie?.() ?? []) {
			const [pair] = c.split(';');
			const i = pair.indexOf('=');
			this.cookies.set(pair.slice(0, i), pair.slice(i + 1));
		}
	}
	header() {
		return [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
	}
}

async function call(role, path, params = {}, jar = null) {
	const headers = { 'Content-Type': 'application/json', Accept: 'application/json', Connection: 'close' };
	if (role === 'admin' && !jar) headers.Authorization = 'Basic ' + Buffer.from(`admin:${ADMIN_TOKEN}`).toString('base64');
	if (jar) {
		headers.Cookie = jar.header();
		const csrf = jar.cookies.get('fossbilling_csrf');
		if (csrf) headers['X-CSRF-TOKEN'] = csrf;
	}
	const res = await fetch(`${FB}/api/${role}/${path}`, { method: 'POST', headers, body: JSON.stringify(params), signal: AbortSignal.timeout(170000) });
	jar?.absorb(res);
	const text = await res.text();
	try {
		return JSON.parse(text);
	} catch {
		return { result: null, error: { message: `non-JSON (${res.status}): ${text.slice(0, 120)}`, code: -1 } };
	}
}

async function login(email) {
	const jar = new Jar();
	const home = await fetch(`${FB}/`, { redirect: 'manual', headers: { Cookie: jar.header(), Connection: 'close' } });
	jar.absorb(home);
	const r = await call('guest', 'client/login', { email, password: PASSWORD }, jar);
	if (r.error) throw new Error(`login failed for ${email}: ${r.error.message}`);
	return jar;
}

const ok = (r) => r.error === null || r.error === undefined;
const code = (r) => r.error?.code;

async function main() {
	console.log('== reset test data (this container only)');
	sql('delete from sites_job'); sql('delete from sites_usage'); sql('delete from sites_project');
	sh('s3-shopnex', 'rm', '-f', '/tmp/shopnex-state.json');
	sql("update product set status='disabled', hidden=1 where config like '%sites_plan%'");
	sql("update client set currency='BDT' where currency is null or currency <> 'BDT'");

	console.log('== setup: settings and connection');
	let r = await call('admin', 'sites/settings_save', {
		enabled: true, rollout: 'allowlist', allowlist: '1', shopnex_url: 'http://s3-shopnex:9099', allow_http: true,
		shopnex_secret: SECRET, public_build: false, preview_hours: 24
	});
	check('admin settings_save', ok(r) && r.result === true, JSON.stringify(r));
	r = await call('admin', 'sites/settings_get');
	check('settings_get hides the secret', ok(r) && r.result.shopnex_secret_set === true && !JSON.stringify(r).includes(SECRET));
	r = await call('admin', 'sites/test_connection');
	check('test_connection reaches mock ShopNex with a valid HMAC', ok(r) && r.result.ok === true && r.result.version === 'mock-1', JSON.stringify(r));

	console.log('== plan products');
	r = await call('admin', 'sites/plan_products_create');
	check('plan_products_create makes sure all 3 plan products exist', ok(r) && r.result.created.length + r.result.existing.length === 3, JSON.stringify(r));
	r = await call('admin', 'sites/plan_products_create');
	check('plan_products_create is idempotent', ok(r) && r.result.created.length === 0 && r.result.existing.length === 3, JSON.stringify(r));
	const prodRows = sql("select id, status, hidden, config from product where config like '%sites_plan%' order by id");
	check('plan products are created disabled and hidden', prodRows.split('\n').length === 3 && prodRows.split('\n').every((l) => l.split('\t')[1] === 'disabled' && l.split('\t')[2] === '1'), prodRows);
	const businessId = Number(sql("select id from product where config like '%\"sites_plan\":\"business\"%'"));
	r = await call('admin', 'product/update', { id: businessId, status: 'enabled', hidden: 0, pricing: { type: 'recurrent', recurrent: { '1Y': { price: 3990, setup: 0, enabled: 1 } } } });
	check('admin enables the business plan and sets a yearly price', ok(r), JSON.stringify(r));

	console.log('== flag, allowlist and ownership');
	const j1 = await login(C1);
	const j2 = await login(C2);
	r = await call('client', 'sites/flag', {}, j1);
	check('allowlisted client sees flag on', ok(r) && r.result.enabled === true, JSON.stringify(r));
	r = await call('client', 'sites/flag', {}, j2);
	check('other client sees flag off (no error)', ok(r) && r.result.enabled === false, JSON.stringify(r));
	r = await call('client', 'sites/get_list', {}, j2);
	check('other client is refused with 7101', code(r) === 7101, JSON.stringify(r));
	r = await call('guest', 'sites/flag');
	check('guest public_build is off', ok(r) && r.result.public_build === false);
	r = await call('guest', 'sites/create_preview', { kind: 'store', prompt: 'saree shop', turnstile_token: 'x' });
	check('guest create_preview blocked while public build is off', code(r) === 7101, JSON.stringify(r));
	r = await call('client', 'sites/get_list', {}, null);
	check('anonymous client call is refused', code(r) === 201, JSON.stringify(r));

	r = await call('client', 'sites/create_preview', { kind: 'store', prompt: 'আমার কাপড়ের দোকান', name: 'Rong Bazar' }, j1);
	check('client create_preview', ok(r) && r.result.status === 'preview' && r.result.hours_left === 24, JSON.stringify(r));
	const p1 = r.result;
	check('shop was created on mock ShopNex with the owner', mockState().shops['shp_1']?.owner?.email === C1, JSON.stringify(mockState().shops));
	r = await call('client', 'sites/get', { id: p1.id }, j1);
	check('get own project', ok(r) && r.result.name === 'Rong Bazar');
	r = await call('client', 'sites/sso_link', { id: p1.id }, j1);
	check('sso_link is a signed 60s link to the builder (Online store)', ok(r) && r.result.expires_in === 60 && r.result.url.startsWith('http://s3-shopnex:9099/api/sso/fossbilling?token=') && decodeURIComponent(r.result.url).includes(`next=/admin/online-store`), JSON.stringify(r));
	r = await call('client', 'sites/usage', { id: p1.id }, j1);
	check('usage', ok(r) && r.result.ai_edits_today === 3 && r.result.ai_edits_limit === 20, JSON.stringify(r));
	r = await call('client', 'sites/domain_attach', { id: p1.id, domain: 'shop.example.com' }, j1);
	check('domain_attach needs a live site (7106)', code(r) === 7106, JSON.stringify(r));
	r = await call('client', 'sites/plans', {}, j1);
	check('plans lists the enabled business plan with the price', ok(r) && r.result.list.length === 1 && r.result.list[0].key === 'business' && r.result.list[0].price === 3990, JSON.stringify(r));

	await call('admin', 'sites/settings_save', { allowlist: '1,2' });
	for (const [name, method, params] of [
		['get', 'sites/get', { id: p1.id }], ['sso_link', 'sites/sso_link', { id: p1.id }], ['usage', 'sites/usage', { id: p1.id }],
		['rename', 'sites/rename', { id: p1.id, name: 'x' }], ['delete_preview', 'sites/delete_preview', { id: p1.id }]
	]) {
		r = await call('client', method, params, j2);
		check(`client 2 cannot ${name} client 1's project (7102)`, code(r) === 7102, JSON.stringify(r));
	}
	check('foreign calls left the project untouched', sql(`select name from sites_project where id=${p1.id}`) === 'Rong Bazar');
	await call('admin', 'sites/settings_save', { allowlist: '1' });

	console.log('== order flow: activate, suspend, unsuspend, cancel');
	r = await call('client', 'sites/create_preview', { kind: 'business', prompt: 'Dental clinic in Mirpur', name: 'Smile Dental' }, j1);
	const p2 = r.result;
	r = await call('admin', 'order/create', { client_id: 1, product_id: businessId, period: '1Y', config: { sites_project_id: p2.id, sites_slug: 'smiledental' }, activate: false });
	check('admin creates the plan order', ok(r) && Number(r.result) > 0, JSON.stringify(r));
	const order1 = Number(r.result);
	r = await call('admin', 'order/activate', { id: order1 });
	check('order/activate succeeds (hook did not break it)', ok(r), JSON.stringify(r));
	r = await call('client', 'sites/get', { id: p2.id }, j1);
	check('project is live with plan and live url', ok(r) && r.result.status === 'live' && r.result.plan === 'business' && r.result.order_id === order1 && r.result.live_url === 'https://smiledental.sites.test', JSON.stringify(r));
	check('mock ShopNex shop is active', mockState().shops['shp_2']?.status === 'active');
	r = await call('client', 'sites/domain_attach', { id: p2.id, domain: 'Smile-Dental.example.com' }, j1);
	check('domain_attach on a live site returns DNS records', ok(r) && r.result.records.length === 2 && r.result.domain === 'smile-dental.example.com', JSON.stringify(r));
	r = await call('client', 'sites/delete_preview', { id: p2.id }, j1);
	check('live site cannot be deleted by customer (7106)', code(r) === 7106, JSON.stringify(r));

	r = await call('admin', 'order/suspend', { id: order1, reason: 'e2e' });
	check('order/suspend', ok(r), JSON.stringify(r));
	check('suspend reached ShopNex and the project', mockState().shops['shp_2']?.status === 'suspended' && sql(`select status from sites_project where id=${p2.id}`) === 'suspended');
	r = await call('admin', 'order/unsuspend', { id: order1 });
	check('order/unsuspend', ok(r) && mockState().shops['shp_2']?.status === 'active' && sql(`select status from sites_project where id=${p2.id}`) === 'live', JSON.stringify(r));

	console.log('== hijack attempt through the cart parameter');
	r = await call('admin', 'order/create', { client_id: 2, product_id: businessId, period: '1Y', config: { sites_project_id: p1.id }, activate: false });
	const hijack = Number(r.result);
	r = await call('admin', 'order/activate', { id: hijack });
	check('hijack order activates normally but does not touch the other client\'s project', ok(r) && sql(`select status from sites_project where id=${p1.id}`) === 'preview' && sql(`select ifnull(order_id,'null') from sites_project where id=${p1.id}`) === 'null', JSON.stringify(r));

	console.log('== ShopNex down');
	r = await call('client', 'sites/usage', { id: p2.id }, j1);
	check('usage while ShopNex is up stores today numbers', ok(r) && r.result.ai_edits_today === 3, JSON.stringify(r));
	podmanCtl('stop', '-t', '1', 's3-shopnex');
	r = await call('client', 'sites/create_preview', { kind: 'store', prompt: 'another shop', name: 'Down test' }, j1);
	check('create_preview while ShopNex is down gives a friendly 7103', code(r) === 7103 && !/s3-shopnex|curl|refused/i.test(r.error.message), JSON.stringify(r));
	check('no half-made project remains', sql("select count(*) from sites_project where name='Down test'") === '0');
	r = await call('client', 'sites/usage', { id: p2.id }, j1);
	check('usage falls back to stored numbers while ShopNex is down', ok(r) && r.result.ai_edits_today === 3 && r.result.ai_edits_limit === null, JSON.stringify(r));
	r = await call('client', 'sites/get_list', {}, j1);
	check('get_list still works while ShopNex is down', ok(r) && r.result.list.length === 2, JSON.stringify(r));

	r = await call('client', 'sites/create_preview', { kind: 'store', prompt: 'shop to buy', name: 'Late Store' }, j1);
	check('(setup) cannot make a preview while down', code(r) === 7103);
	podmanCtl('start', 's3-shopnex');
	await waitMock();
	r = await call('client', 'sites/create_preview', { kind: 'store', prompt: 'shop to buy', name: 'Late Store' }, j1);
	check('preview after ShopNex returns', ok(r), JSON.stringify(r));
	const p3 = r.result;
	r = await call('admin', 'order/create', { client_id: 1, product_id: businessId, period: '1Y', config: { sites_project_id: p3.id }, activate: false });
	const order3 = Number(r.result);
	podmanCtl('stop', '-t', '1', 's3-shopnex');
	r = await call('admin', 'order/activate', { id: order3 });
	check('order/activate with ShopNex DOWN still succeeds (FOSSBilling not broken)', ok(r), JSON.stringify(r));
	check('project is live locally and a retry job is queued', sql(`select status from sites_project where id=${p3.id}`) === 'live' && sql(`select count(*) from sites_job where project_id=${p3.id} and status='pending'`) === '1');
	r = await call('admin', 'sites/job_list', {});
	check('admin job_list shows the failed sync with the reason', ok(r) && r.result.list.some((j) => j.project_id == p3.id && j.action === 'activate' && /unavailable/.test(j.last_error ?? '')), JSON.stringify(r));
	r = await call('admin', 'sites/project_suspend', { id: p3.id });
	check('admin suspend while down fails loudly (7103) and changes nothing', code(r) === 7103 && sql(`select status from sites_project where id=${p3.id}`) === 'live', JSON.stringify(r));

	podmanCtl('start', 's3-shopnex');
	await waitMock();
	sql(`update sites_job set next_attempt_at = '2000-01-01 00:00:00' where project_id=${p3.id} and status='pending'`);
	const cronOut = sh('s3-fb', 'php', '/var/www/html/cron.php');
	void cronOut;
	check('cron retried the job after ShopNex came back', sql(`select status from sites_job where project_id=${p3.id} order by id desc limit 1`) === 'done' && Object.values(mockState().shops).some((s) => s.name === 'Late Store' && s.status === 'active'), sql(`select status,attempts,last_error from sites_job where project_id=${p3.id}`));

	console.log('== cron: preview expiry');
	r = await call('client', 'sites/create_preview', { kind: 'portfolio', prompt: 'photographer portfolio', name: 'Old preview' }, j1);
	const p4 = r.result;
	sql(`update sites_project set preview_expires_at = '2020-01-01 00:00:00' where id=${p4.id}`);
	r = await call('client', 'sites/get', { id: p4.id }, j1);
	check('expired preview is shown as expired immediately', ok(r) && r.result.status === 'expired' && r.result.hours_left === null, JSON.stringify(r));
	sh('s3-fb', 'php', '/var/www/html/cron.php');
	check('cron marks it expired in the table', sql(`select status from sites_project where id=${p4.id}`) === 'expired');
	check('cron never expires the live site', sql(`select status from sites_project where id=${p2.id}`) === 'live');

	console.log('== public build (guest) fails closed without a Turnstile secret');
	await call('admin', 'sites/settings_save', { public_build: true });
	r = await call('guest', 'sites/create_preview', { kind: 'store', prompt: 'saree shop', turnstile_token: 'x' });
	check('guest create_preview without Turnstile secret is refused (7107)', code(r) === 7107, JSON.stringify(r));
	await call('admin', 'sites/settings_save', { public_build: false });

	console.log('== admin pages');
	const adminJar = new Jar();
	const home = await fetch(`${FB}/admin/staff/login`, { redirect: 'manual' });
	adminJar.absorb(home);
	r = await call('guest', 'staff/login', { email: 'admin@example.test', password: 'Admin12345x' }, adminJar);
	check('admin login (session)', ok(r), JSON.stringify(r));
	for (const [path, marker] of [['/admin/sites', 'sites-app'], ['/admin/sites/settings', 'sites-settings-app']]) {
		const page = await fetch(`${FB}${path}`, { headers: { Cookie: adminJar.header() }, redirect: 'manual' });
		const html = await page.text();
		check(`admin page ${path} renders`, page.status === 200 && html.includes(marker), `status ${page.status}`);
	}

	console.log('== existing features are unaffected; rollback by deactivation');
	for (const [role, path] of [['guest', 'system/version'], ['guest', 'product/get_list'], ['guest', 'currency/get_pairs']]) {
		r = await call(role, path);
		check(`existing ${role}/${path} still answers`, ok(r), JSON.stringify(r).slice(0, 150));
	}
	r = await call('client', 'profile/get', {}, j1);
	check('existing client/profile/get still answers', ok(r) && r.result.email === C1, JSON.stringify(r).slice(0, 150));
	r = await call('admin', 'order/get_list', {});
	check('existing admin/order/get_list still answers', ok(r) && r.result.list.length >= 3, JSON.stringify(r).slice(0, 150));

	const before = sql('select count(*) from sites_project');
	r = await call('admin', 'extension/deactivate', { type: 'mod', id: 'sites' });
	check('module deactivates', ok(r), JSON.stringify(r));
	r = await call('client', 'sites/flag', {}, j1);
	check('with the module deactivated the sites API is gone (SPA treats the error as flag off)', !ok(r), JSON.stringify(r));
	r = await call('client', 'profile/get', {}, j1);
	check('everything else still works with the module deactivated', ok(r));
	check('data survives deactivation', sql('select count(*) from sites_project') === before);
	r = await call('admin', 'extension/activate', { type: 'mod', id: 'sites' });
	check('module reactivates', ok(r), JSON.stringify(r));
	r = await call('client', 'sites/get_list', {}, j1);
	check('after reactivation the same projects are listed', ok(r) && r.result.list.length === Number(sql(`select count(*) from sites_project where client_id=1 and status<>'deleted'`)), JSON.stringify(r).slice(0, 150));

	console.log(`\n${passed} passed, ${failures.length} failed`);
	if (failures.length) {
		console.log('FAILED: ' + failures.join(' | '));
		process.exit(1);
	}
}

main().catch((e) => {
	console.error('e2e crashed:', e);
	process.exit(2);
});
