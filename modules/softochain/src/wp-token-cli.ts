// Standalone CLI to mint a site-bound SoftoChain WordPress AI Builder token (scwp_...).
// Uses only Node built-ins so it runs directly inside node:24-slim containers without loading the app or DB.
// Reads the signing secret from --secret-stdin (preferred) or SOFTOCHAIN_WP_BUILDER_SECRET / SOFTOCHAIN_SHARED_SECRET.
// Never accepts a secret as a CLI flag and never prints secrets.
//
// Usage:
//   node modules/softochain/src/wp-token-cli.ts --site wp-test.softochain.com --days 365 --cap 20
//   printf '%s' "$SECRET" | node modules/softochain/src/wp-token-cli.ts --site wp-test.softochain.com --secret-stdin
import { createHmac, hkdfSync } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'

const TOKEN_PREFIX = 'scwp_'
const KEY_SALT = 'softochain-key-derivation'
const KEY_INFO = 'softochain-wp-builder-v1'
const HOST_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/

function normalizeSiteHost(input: string): string | null {
  const trimmed = input.trim()
  if (!trimmed || /[\s*:/?#\\]/.test(trimmed)) return null
  const lower = trimmed.toLowerCase().replace(/\.$/, '')
  if (!lower || lower.length > 253 || lower.includes('..')) return null
  return lower.split('.').every((label) => HOST_LABEL_RE.test(label)) ? lower : null
}

function parsePositiveInt(raw: string | undefined, fallback: number, min: number, max: number, name: string): number {
  if (raw === undefined) return fallback
  if (!/^\d+$/.test(raw.trim())) throw new Error(`${name} must be an integer between ${min} and ${max}.`)
  const n = Number(raw.trim())
  if (!Number.isSafeInteger(n) || n < min || n > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max}.`)
  }
  return n
}

function main(): void {
  const { values } = parseArgs({
    options: {
      site: { type: 'string' },
      days: { type: 'string' },
      cap: { type: 'string' },
      plan: { type: 'string' },
      'secret-stdin': { type: 'boolean', default: false },
    },
    strict: true,
    allowPositionals: false,
  })

  if (!values.site) throw new Error('--site is required (plain hostname, e.g. wp-test.softochain.com).')
  const site = normalizeSiteHost(values.site)
  if (!site) throw new Error('--site must be a valid plain hostname without scheme, port, path, or wildcard.')

  const days = parsePositiveInt(values.days, 365, 1, 3650, '--days')
  const dailyCap = parsePositiveInt(values.cap, 20, 1, 500, '--cap')

  let plan: string | undefined
  if (values.plan !== undefined) {
    const trimmed = values.plan.trim()
    if (!trimmed || trimmed.length > 64) throw new Error('--plan must be 1 to 64 characters.')
    plan = trimmed
  }

  let secret = ''
  if (values['secret-stdin']) {
    secret = readFileSync(0, 'utf8').trim()
    if (!secret) throw new Error('No signing secret received on stdin.')
  } else {
    secret = process.env.SOFTOCHAIN_WP_BUILDER_SECRET?.trim() || process.env.SOFTOCHAIN_SHARED_SECRET?.trim() || ''
    if (!secret) {
      throw new Error('Signing secret is not set (use --secret-stdin or SOFTOCHAIN_WP_BUILDER_SECRET / SOFTOCHAIN_SHARED_SECRET).')
    }
  }

  const exp = Math.floor(Date.now() / 1000) + days * 86_400
  const payload = { site, exp, dailyCap, ...(plan !== undefined && { plan }) }
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url')
  const derivedKey = Buffer.from(hkdfSync('sha256', secret, KEY_SALT, KEY_INFO, 32))
  const sig = createHmac('sha256', derivedKey).update(body).digest('base64url')
  process.stdout.write(`${TOKEN_PREFIX}${body}.${sig}\n`)
}

try {
  main()
} catch (error) {
  const message = error instanceof Error ? error.message : 'Failed to mint token.'
  process.stderr.write(`Error: ${message}\n`)
  process.exit(1)
}
