// Fixes from the architecture review: paid activation with a custom domain, SSO never signs in a super admin.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { after, before, beforeEach, describe, test } from 'node:test'
import * as fx from './fixtures'

const { db } = fx
const { softochainRoutes } = await import('../src/routes')
const { makeSsoToken } = await import('../src/sso')
const life = (await import('../src')).shopLifecycle
const { user } = await import('@shopnex/core/schema')
const { eq } = await import('drizzle-orm')

before(fx.prepareDatabase)
beforeEach(fx.cleanup)
after(fx.cleanup)

let project = 94000
const mkShop = async () => life.createPreview({ project_no: ++project, kind: 'store', name: 'Rong Bazar' })

describe('review fixes', () => {
  test('activating with a custom domain works: the plan is set before the domain is attached', async () => {
    const shop = await mkShop()
    const live = await life.activate(shop.shop_id, { plan: 'store', order_id: 77, slug: 'rongdomain', custom_domain: 'rongdomain.example.com' })
    assert.equal(live.status, 'active')
    assert.equal(live.plan, 'store')
    assert.ok(live.domains.some((d) => d.domain === 'rongdomain.example.com'))
  })

  test('SSO refuses a user who is a platform super admin', async () => {
    const shop = await mkShop()
    const email = `${fx.unique()}@sc-test.example`
    const iat = Math.floor(Date.now() / 1000)
    const tok = () => makeSsoToken(fx.SECRET, { shop_id: shop.shop_id, ref: `fb_client_${email.split('@')[0]}`, email, name: 'X', role: 'owner', iat, exp: iat + 60, jti: randomBytes(16).toString('hex') } as never)
    const first = await softochainRoutes.request(`/sso/fossbilling?token=${encodeURIComponent(tok())}`)
    assert.equal(first.status, 302)
    await db.update(user).set({ role: 'admin' }).where(eq(user.email, email))
    const second = await softochainRoutes.request(`/sso/fossbilling?token=${encodeURIComponent(tok())}`)
    assert.notEqual(second.status, 302)
    assert.equal(second.headers.get('set-cookie'), null)
  })
})
