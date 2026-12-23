// The host-side nginx scripts (deploy/nginx). nginx and certbot are replaced by small fake commands, so this tests the
// script logic (validation, idempotence, rollback, dry-run, sync reconcile), NOT nginx itself or Let's Encrypt.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, cpSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { after, before, describe, test } from 'node:test'

const px = (p: string) => (process.platform === 'win32' ? p.replace(/\\/g, '/').replace(/^([A-Za-z]):/, (_, d: string) => `/${d.toLowerCase()}`) : p)
const NGINX_DIR = resolve(import.meta.dirname, '../../../deploy/nginx')
const bashOk = spawnSync('bash', ['-c', 'echo ok; command -v mktemp >/dev/null && echo mk'], { encoding: 'utf8' }).stdout?.includes('mk') ?? false

let root = ''
let dirs = { conf: '', certs: '', web: '', log: '', state: '', bin: '', tpl: '' }
const run = (script: string, args: string[], env: Record<string, string> = {}) => {
  const r = spawnSync('bash', [px(join(NGINX_DIR, script)), ...args], {
    encoding: 'utf8',
    env: {
      ...process.env,
      CONF_DIR: px(dirs.conf), CERT_ROOT: px(dirs.certs), ACME_WEBROOT: px(dirs.web), PROXY_SNIPPET: px(join(dirs.conf, '..', 'proxy.inc')),
      CACHE_SNIPPET: px(join(dirs.conf, '..', 'cache.inc')), CACHE_DIR: px(join(root, 'cache')), SHOP_LOCATIONS: px(join(root, 'shop-locations.inc')),
      NGINX_TEST_CMD: px(join(dirs.bin, 'fake-nginx-t')), RELOAD_CMD: px(join(dirs.bin, 'fake-reload')), CERTBOT_BIN: px(join(dirs.bin, 'fake-certbot')),
      LOCK_FILE: px(join(root, 'lock')), STATE_DIR: px(dirs.state), TEMPLATE_DIR: px(dirs.tpl), FAKE_LOG: px(join(dirs.log, 'calls.log')), FAKE_CONF_DIR: px(dirs.conf),
      FAKE_CERT_ROOT: px(dirs.certs), ACME_EMAIL: 'ops@example.test', ROOT_HOST: 'apps.example.test', ACME_CLIENT: 'certbot', DRY_RUN: '0',
      ...env,
    },
  })
  return { code: r.status, out: r.stdout, err: r.stderr }
}
const calls = () => (existsSync(join(dirs.log, 'calls.log')) ? readFileSync(join(dirs.log, 'calls.log'), 'utf8').trim().split('\n').filter(Boolean) : [])
const clearCalls = () => writeFileSync(join(dirs.log, 'calls.log'), '')
const confs = () => readdirSync(dirs.conf).filter((f) => f.endsWith('.conf')).sort()
const stray = () => readdirSync(dirs.conf).filter((f) => f.startsWith('.'))

before(() => {
  root = mkdtempSync(join(tmpdir(), 'sc-nginx-'))
  dirs = Object.fromEntries(['conf', 'certs', 'web', 'log', 'state', 'bin', 'tpl'].map((d) => [d, join(root, d)])) as typeof dirs
  for (const d of Object.values(dirs)) mkdirSync(d, { recursive: true })
  cpSync(join(NGINX_DIR, 'templates'), dirs.tpl, { recursive: true })
  const sh = (name: string, body: string) => {
    writeFileSync(join(dirs.bin, name), `#!/usr/bin/env bash\n${body}\n`)
    chmodSync(join(dirs.bin, name), 0o755)
  }
  // nginx -t "fails" when any conf contains the word BROKEN or an unreplaced @@token@@
  sh('fake-nginx-t', 'echo "nginx-t" >> "$FAKE_LOG"; if grep -qE "BROKEN|@@[A-Z_]+@@" "$FAKE_CONF_DIR"/*.conf 2>/dev/null; then echo "nginx: configuration file test failed" >&2; exit 1; fi')
  sh('fake-reload', 'echo "reload" >> "$FAKE_LOG"; [ "${FAKE_RELOAD_FAIL:-0}" = 1 ] && exit 1; exit 0')
  sh('fake-certbot', 'echo "certbot $*" >> "$FAKE_LOG"; [ "${FAKE_CERTBOT_FAIL:-0}" = 1 ] && exit 1\nname=""; while [ $# -gt 0 ]; do [ "$1" = "--cert-name" ] && name="$2"; [ "$1" = "delete" ] && { shift; [ "$1" = "--cert-name" ] && rm -rf "$FAKE_CERT_ROOT/$2"; exit 0; }; shift; done\nmkdir -p "$FAKE_CERT_ROOT/$name"; echo cert > "$FAKE_CERT_ROOT/$name/fullchain.pem"; echo key > "$FAKE_CERT_ROOT/$name/privkey.pem"')
})
after(() => rmSync(root, { recursive: true, force: true }))

describe('nginx scripts', { skip: !bashOk && 'bash not available' }, () => {
  test('add: issues the certificate, installs the block, tests before reloading', () => {
    clearCalls()
    const r = run('softosites-domain-add.sh', ['Shop.Example.com'])
    assert.equal(r.code, 0, r.err)
    assert.deepEqual(confs(), ['softosites-00-cache.conf', 'softosites-shop.example.com.conf'])
    const text = readFileSync(join(dirs.conf, 'softosites-shop.example.com.conf'), 'utf8')
    assert.match(text, /server_name shop\.example\.com;/)
    assert.match(text, /location = \/site-admin \{\s+return 302 \/admin;/)
    assert.match(text, /proxy_pass http:\/\/127\.0\.0\.1:3001;/)
    assert.match(text, /proxy_pass http:\/\/127\.0\.0\.1:4321;/)
    assert.match(text, /\/api\/softochain\/ \{ return 404; \}/)
    assert.match(text, /location \^~ \/shopnex\/cache\/ \{ return 404; \}/)
    assert.match(readFileSync(join(dirs.conf, 'softosites-00-cache.conf'), 'utf8'), /keys_zone=softosites_pages:/)
    assert.match(readFileSync(join(dirs.conf, '..', 'cache.inc'), 'utf8'), /proxy_cache softosites_pages;/)
    assert.ok(!text.includes('X-Robots-Tag'))
    assert.ok(!/@@/.test(text))
    const c = calls()
    const certIdx = c.findIndex((l) => l.startsWith('certbot certonly'))
    assert.ok(certIdx > 0, 'certbot ran after the port-80 block was in place')
    assert.match(c[certIdx]!, /--webroot .* -d shop\.example\.com --cert-name shop\.example\.com .*-m ops@example\.test/)
    assert.equal(c[c.length - 1], 'reload')
    assert.equal(c[c.length - 2], 'nginx-t', 'the test runs right before the final reload')
    assert.deepEqual(stray(), [])
  })
  test('add again is a no-op (no nginx test, no reload, no certbot)', () => {
    clearCalls()
    const r = run('softosites-domain-add.sh', ['shop.example.com'])
    assert.equal(r.code, 0, r.err)
    assert.deepEqual(calls(), [])
    assert.match(r.err, /unchanged/)
  })
  test('add --suspended changes the block (noindex header) and reloads once', () => {
    clearCalls()
    assert.equal(run('softosites-domain-add.sh', ['--suspended', 'shop.example.com']).code, 0)
    assert.match(readFileSync(join(dirs.conf, 'softosites-shop.example.com.conf'), 'utf8'), /add_header X-Robots-Tag "noindex, nofollow" always;/)
    assert.equal(calls().filter((l) => l === 'reload').length, 1)
    assert.equal(run('softosites-domain-add.sh', ['shop.example.com']).code, 0)
    assert.ok(!readFileSync(join(dirs.conf, 'softosites-shop.example.com.conf'), 'utf8').includes('X-Robots-Tag'))
  })
  test('invalid and platform names are refused (exit 2) and nothing is written', () => {
    for (const bad of ['', 'localhost', '1.2.3.4', 'a b.com', 'x.com;rm -rf /', '-x.com', 'under_score.com', 'shop.apps.example.test', 'apps.example.test', '../../etc/x.com', 'a..com']) {
      const r = run('softosites-domain-add.sh', [bad])
      assert.equal(r.code, 2, `"${bad}" -> ${r.code} ${r.err}`)
    }
    assert.deepEqual(confs(), ['softosites-00-cache.conf', 'softosites-shop.example.com.conf'])
  })
  test('a failing nginx -t rolls the previous block back; a new domain leaves no file', () => {
    // existing domain, broken template -> previous content restored
    const before = readFileSync(join(dirs.conf, 'softosites-shop.example.com.conf'), 'utf8')
    const broken = join(dirs.tpl, 'custom-domain.conf.template')
    const good = readFileSync(broken, 'utf8')
    writeFileSync(broken, good + '\nBROKEN directive;\n')
    try {
      clearCalls()
      const r = run('softosites-domain-add.sh', ['--suspended', 'shop.example.com'])
      assert.equal(r.code, 1, r.err)
      assert.equal(readFileSync(join(dirs.conf, 'softosites-shop.example.com.conf'), 'utf8'), before)
      // new domain with a cert already issued: block refused, no file left
      mkdirSync(join(dirs.certs, 'new.example.com'), { recursive: true })
      writeFileSync(join(dirs.certs, 'new.example.com', 'fullchain.pem'), 'c')
      writeFileSync(join(dirs.certs, 'new.example.com', 'privkey.pem'), 'k')
      assert.equal(run('softosites-domain-add.sh', ['new.example.com']).code, 1)
      assert.ok(!existsSync(join(dirs.conf, 'softosites-new.example.com.conf')))
      assert.deepEqual(stray(), [])
    } finally {
      writeFileSync(broken, good)
    }
  })
  test('a failing reload also rolls back', () => {
    const before = readFileSync(join(dirs.conf, 'softosites-shop.example.com.conf'), 'utf8')
    const r = run('softosites-domain-add.sh', ['--suspended', 'shop.example.com'], { FAKE_RELOAD_FAIL: '1' })
    assert.equal(r.code, 1)
    assert.equal(readFileSync(join(dirs.conf, 'softosites-shop.example.com.conf'), 'utf8'), before)
  })
  test('certificate failure: exit 1 and the port-80 block is removed again', () => {
    const r = run('softosites-domain-add.sh', ['nocert.example.com'], { FAKE_CERTBOT_FAIL: '1' })
    assert.equal(r.code, 1)
    assert.ok(!existsSync(join(dirs.conf, 'softosites-nocert.example.com.conf')))
    assert.deepEqual(stray(), [])
  })
  test('dry-run prints the block and changes nothing', () => {
    clearCalls()
    const r = run('softosites-domain-add.sh', ['--dry-run', 'dry.example.com'])
    assert.equal(r.code, 0, r.err)
    assert.match(r.out, /DRY-RUN/)
    assert.match(r.out, /server_name dry\.example\.com;/)
    assert.ok(!existsSync(join(dirs.conf, 'softosites-dry.example.com.conf')))
    assert.deepEqual(calls(), [])
  })
  test('remove: deletes the block, tests, reloads, purges the cert; repeating is fine', () => {
    clearCalls()
    const r = run('softosites-domain-remove.sh', ['--purge-cert', 'shop.example.com'])
    assert.equal(r.code, 0, r.err)
    assert.ok(!existsSync(join(dirs.conf, 'softosites-shop.example.com.conf')))
    assert.ok(!existsSync(join(dirs.certs, 'shop.example.com')))
    assert.ok(calls().includes('reload'))
    clearCalls()
    assert.equal(run('softosites-domain-remove.sh', ['shop.example.com']).code, 0)
    assert.deepEqual(calls(), [])
  })
  test('remove refuses a file it did not write', () => {
    writeFileSync(join(dirs.conf, 'softosites-hand.example.com.conf'), '# hand made\nserver {}\n')
    assert.equal(run('softosites-domain-remove.sh', ['hand.example.com']).code, 1)
    assert.ok(existsSync(join(dirs.conf, 'softosites-hand.example.com.conf')))
    rmSync(join(dirs.conf, 'softosites-hand.example.com.conf'))
  })
  test('install-base renders the platform block', () => {
    mkdirSync(join(dirs.certs, 'apps.example.test'), { recursive: true })
    writeFileSync(join(dirs.certs, 'apps.example.test', 'fullchain.pem'), 'c')
    writeFileSync(join(dirs.certs, 'apps.example.test', 'privkey.pem'), 'k')
    const r = run('softosites-install-base.sh', [], { APP_HOST: 'apps.example.test', PROVISION_ALLOW_IPS: '127.0.0.1 ::1 192.0.2.10' })
    assert.equal(r.code, 0, r.err)
    const text = readFileSync(join(dirs.conf, 'softosites-00-base.conf'), 'utf8')
    assert.match(text, /server_name apps\.example\.test;/)
    assert.match(text, /server_name \*\.apps\.example\.test;/)
    // what a shop host serves lives in the shared include (also used by the per-shop certificate blocks)
    assert.match(text, /server_name \*\.apps\.example\.test;[\s\S]*include .*shop-locations\.inc;/)
    const shop = readFileSync(join(root, 'shop-locations.inc'), 'utf8')
    assert.match(shop, /return 308 https:\/\/apps\.example\.test\/admin;/)
    assert.ok(!/@@/.test(text) && !/@@/.test(shop))
  })
  test('install-base: the provisioning API on the app host is limited to PROVISION_ALLOW_IPS (M6)', () => {
    const text = readFileSync(join(dirs.conf, 'softosites-00-base.conf'), 'utf8')
    const appHost = text.slice(text.indexOf('server_name apps.example.test;'), text.indexOf('server_name *.apps.example.test;', text.indexOf('listen 443')))
    const block = /location \^~ \/api\/softochain\/ \{([^}]*)\}/.exec(appHost)
    assert.ok(block, 'the app host has its own /api/softochain/ location')
    const lines = block[1]!.split('\n').map((l) => l.trim()).filter(Boolean)
    assert.deepEqual(lines, [
      'allow 127.0.0.1;',
      'allow ::1;',
      'allow 192.0.2.10;',
      'deny all;',
      'proxy_pass http://127.0.0.1:3001;',
      `include ${px(join(dirs.conf, '..', 'proxy.inc'))};`,
    ])
    // The prefix location must come before the generic /api regex (nginx prefers ^~ anyway; keep it readable)
    assert.ok(appHost.indexOf('location ^~ /api/softochain/') < appHost.indexOf('location ~ ^/(admin|_serverFn|api'))
    // Shop subdomains still answer 404, not the allow-list
    // (what a shop host serves is the shared include)
    const shopHost = readFileSync(join(root, 'shop-locations.inc'), 'utf8')
    assert.match(shopHost, /location \^~ \/api\/softochain\/ \{ return 404; \}/)
  })
  test('install-base refuses a missing or unsafe PROVISION_ALLOW_IPS and changes nothing (M6)', () => {
    const before = readFileSync(join(dirs.conf, 'softosites-00-base.conf'), 'utf8')
    for (const bad of ['', '0.0.0.0/0', '::/0', 'all', '10.0.0.256', '127.0.0.1;deny', 'example.com', '1.2.3.4/33']) {
      clearCalls()
      const r = run('softosites-install-base.sh', [], { APP_HOST: 'apps.example.test', PROVISION_ALLOW_IPS: bad })
      assert.notEqual(r.code, 0, `refused: ${JSON.stringify(bad)}`)
      assert.match(r.err, /PROVISION_ALLOW_IPS/)
      assert.deepEqual(calls(), [], 'no nginx test or reload')
    }
    assert.equal(readFileSync(join(dirs.conf, 'softosites-00-base.conf'), 'utf8'), before)
    const ok = run('softosites-install-base.sh', [], { APP_HOST: 'apps.example.test', PROVISION_ALLOW_IPS: '127.0.0.1 10.1.0.0/16 2001:db8::1/128' })
    assert.equal(ok.code, 0, ok.err)
    const text = readFileSync(join(dirs.conf, 'softosites-00-base.conf'), 'utf8')
    assert.match(text, /allow 10\.1\.0\.0\/16;\s+allow 2001:db8::1\/128;\s+deny all;/)
  })
  test('sync: installs listed domains, removes the stale one, marks suspended; dry-run changes nothing', () => {
    const list = join(root, 'list.json')
    writeFileSync(list, JSON.stringify({ domains: [{ domain: 'a.example.com', shop_id: 's1', status: 'live' }, { domain: 'b.example.com', shop_id: 's2', status: 'suspended' }] }))
    const dry = run('softosites-sync-domains.sh', ['--dry-run'], { SYNC_LIST_FILE: px(list) })
    assert.equal(dry.code, 0, dry.err)
    assert.ok(!existsSync(join(dirs.conf, 'softosites-a.example.com.conf')))
    const r = run('softosites-sync-domains.sh', [], { SYNC_LIST_FILE: px(list) })
    assert.equal(r.code, 0, r.err)
    assert.ok(existsSync(join(dirs.conf, 'softosites-a.example.com.conf')))
    assert.match(readFileSync(join(dirs.conf, 'softosites-b.example.com.conf'), 'utf8'), /X-Robots-Tag/)
    // b is removed from the list (domain removed / shop deleted): its block goes, a stays
    writeFileSync(list, JSON.stringify({ domains: [{ domain: 'a.example.com', shop_id: 's1', status: 'live' }] }))
    const r2 = run('softosites-sync-domains.sh', [], { SYNC_LIST_FILE: px(list) })
    assert.equal(r2.code, 0, r2.err)
    assert.ok(existsSync(join(dirs.conf, 'softosites-a.example.com.conf')))
    assert.ok(!existsSync(join(dirs.conf, 'softosites-b.example.com.conf')))
    assert.ok(!existsSync(join(dirs.certs, 'b.example.com')), 'cert purged')
    // the base block is never touched (it is not a customer domain file)
    assert.ok(existsSync(join(dirs.conf, 'softosites-00-base.conf')))
  })
  test('sync: a malformed list changes nothing; too many removals are refused', () => {
    const list = join(root, 'bad.json')
    writeFileSync(list, '<html>502</html>')
    assert.equal(run('softosites-sync-domains.sh', [], { SYNC_LIST_FILE: px(list) }).code, 1)
    writeFileSync(list, JSON.stringify({ domains: [{ domain: 'x.example.com', status: 'weird' }] }))
    assert.equal(run('softosites-sync-domains.sh', [], { SYNC_LIST_FILE: px(list) }).code, 1)
    assert.ok(existsSync(join(dirs.conf, 'softosites-a.example.com.conf')))
    writeFileSync(list, JSON.stringify({ domains: [] }))
    const r = run('softosites-sync-domains.sh', [], { SYNC_LIST_FILE: px(list), MAX_REMOVALS: '0' })
    assert.equal(r.code, 1)
    assert.ok(existsSync(join(dirs.conf, 'softosites-a.example.com.conf')), 'refused, a still served')
  })
  test('shop certs: issues one certificate per shop host, writes per-host blocks, deletes gone shops, respects limits', () => {
    const list = join(root, 'shops.json')
    const env = (extra: Record<string, string> = {}) => ({ SYNC_LIST_FILE: px(list), APP_HOST: 'apps.example.test', SHOP_LISTEN: '1.2.3.4:443 ssl', ...extra })
    // APP_HOST's own certificate (the fallback) exists already
    mkdirSync(join(dirs.certs, 'apps.example.test'), { recursive: true })
    writeFileSync(list, JSON.stringify({ hosts: ['demo.apps.example.test', 'shop2.apps.example.test', 'deep.x.apps.example.test', 'evil.example.com'] }))
    clearCalls()
    const dry = run('softosites-sync-shop-certs.sh', ['--dry-run'], env())
    assert.equal(dry.code, 0, dry.err)
    assert.ok(!existsSync(join(dirs.conf, 'softosites-00-shopcerts.conf')), 'dry run writes nothing')
    assert.equal(calls().filter((c) => c.startsWith('certbot')).length, 0)
    const r = run('softosites-sync-shop-certs.sh', [], env())
    assert.equal(r.code, 0, r.err)
    const issued = calls().filter((c) => c.startsWith('certbot certonly'))
    assert.equal(issued.length, 2, 'only the two single-label hosts under APP_HOST')
    assert.ok(issued.every((c) => c.includes('--webroot') && c.includes('--key-type ecdsa')))
    const conf = readFileSync(join(dirs.conf, 'softosites-00-shopcerts.conf'), 'utf8')
    assert.match(conf, /listen 1\.2\.3\.4:443 ssl;\s+server_name demo\.apps\.example\.test;/)
    assert.match(conf, /server_name shop2\.apps\.example\.test;/)
    assert.doesNotMatch(conf, /evil|deep/)
    assert.match(conf, /include .*shop-locations\.inc;/)
    assert.match(readFileSync(join(root, 'shop-locations.inc'), 'utf8'), /location \/ \{/)
    assert.deepEqual(stray(), [])
    // idempotent: a second run issues nothing and does not reload
    clearCalls()
    assert.equal(run('softosites-sync-shop-certs.sh', [], env()).code, 0)
    assert.deepEqual(calls(), [])
    // shop2 is deleted: its block goes, then its certificate
    writeFileSync(list, JSON.stringify({ hosts: ['demo.apps.example.test'] }))
    assert.equal(run('softosites-sync-shop-certs.sh', [], env()).code, 0)
    assert.doesNotMatch(readFileSync(join(dirs.conf, 'softosites-00-shopcerts.conf'), 'utf8'), /shop2/)
    assert.ok(!existsSync(join(dirs.certs, 'shop2.apps.example.test')))
    assert.ok(existsSync(join(dirs.certs, 'demo.apps.example.test')))
    // an empty list (ShopNex problem) deletes no certificate
    writeFileSync(list, JSON.stringify({ hosts: [] }))
    assert.equal(run('softosites-sync-shop-certs.sh', [], env()).code, 0)
    assert.ok(existsSync(join(dirs.certs, 'demo.apps.example.test')))
    // limits: per run and per week; a failed host waits before it is retried
    writeFileSync(list, JSON.stringify({ hosts: ['n1.apps.example.test', 'n2.apps.example.test', 'n3.apps.example.test'] }))
    clearCalls()
    assert.equal(run('softosites-sync-shop-certs.sh', [], env({ MAX_NEW_PER_RUN: '1' })).code, 0)
    assert.equal(calls().filter((c) => c.startsWith('certbot certonly')).length, 1)
    clearCalls()
    assert.equal(run('softosites-sync-shop-certs.sh', [], env({ MAX_NEW_PER_WEEK: '1' })).code, 0)
    assert.equal(calls().filter((c) => c.startsWith('certbot certonly')).length, 0, 'weekly limit reached')
    clearCalls()
    assert.equal(run('softosites-sync-shop-certs.sh', [], env({ FAKE_CERTBOT_FAIL: '1' })).code, 1)
    clearCalls()
    run('softosites-sync-shop-certs.sh', [], env())
    assert.equal(calls().filter((c) => c.startsWith('certbot certonly')).length, 0, 'failed hosts wait RETRY_AFTER')
  })
  test('shop certs: a malformed list or a bad SHOP_LISTEN changes nothing', () => {
    const list = join(root, 'shops-bad.json')
    const before = readFileSync(join(dirs.conf, 'softosites-00-shopcerts.conf'), 'utf8')
    writeFileSync(list, '<html>502</html>')
    assert.equal(run('softosites-sync-shop-certs.sh', [], { SYNC_LIST_FILE: px(list), APP_HOST: 'apps.example.test' }).code, 1)
    writeFileSync(list, JSON.stringify({ hosts: ['a.apps.example.test'] }))
    assert.equal(run('softosites-sync-shop-certs.sh', [], { SYNC_LIST_FILE: px(list), APP_HOST: 'apps.example.test', SHOP_LISTEN: '443 ssl; include /etc/passwd' }).code, 1)
    assert.equal(readFileSync(join(dirs.conf, 'softosites-00-shopcerts.conf'), 'utf8'), before)
  })
})
