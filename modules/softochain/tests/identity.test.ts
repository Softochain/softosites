// C1: SSO and claim bind the person to the FOSSBilling client ref, never to an existing ShopNex user found by email.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { after, before, beforeEach, describe, test } from 'node:test'
import * as fx from './fixtures'

const { db } = fx
const { softochainRoutes } = await import('../src/routes')
const { makeSsoToken } = await import('../src/sso')
const life = (await import('../src')).shopLifecycle
const { auth, withSignUpAllowed } = await import('@shopnex/auth')
const { shopMembers } = await import('@shopnex/tenancy/schema')
const { softochainIdentities } = await import('../src/softochain.schema')
const { eq } = await import('drizzle-orm')

before(fx.prepareDatabase)
beforeEach(fx.cleanup)
after(fx.cleanup)

let project = 96000
const token = (shop_id: string, email: string, ref?: string) => {
  const iat = Math.floor(Date.now() / 1000)
  return makeSsoToken(fx.SECRET, { shop_id, ...(ref ? { ref } : {}), email, name: 'X', role: 'owner', iat, exp: iat + 60, jti: randomBytes(16).toString('hex') })
}
const sso = (t: string) => softochainRoutes.request(`/sso/fossbilling?token=${encodeURIComponent(t)}`)
/** A ShopNex user that exists outside the FOSSBilling path (e.g. staff invited to another shop) */
const plainUser = async (email: string, role?: string) => {
  const ctx = await auth.$context
  const u = await withSignUpAllowed(() => ctx.internalAdapter.createUser({ email, name: 'Victim', emailVerified: true }))
  if (role) await ctx.internalAdapter.updateUser(u.id, { role })
  return u
}
const sessionEmail = async (res: Response) => {
  const cookie = res.headers.get('set-cookie')!.split(';')[0]!
  return (await auth.api.getSession({ headers: new Headers({ cookie }) }))?.user.email
}

describe('C1 identity binding', () => {
  test('SSO with the email of an existing non-FOSSBilling user is refused and makes no membership', async () => {
    const victim = await plainUser(`${fx.unique()}@sc-test.example`)
    const shop = await life.createPreview({ project_no: ++project, kind: 'store', name: 'Guest' })
    const res = await sso(token(shop.shop_id, victim.email, `fb_client_attacker${fx.unique()}`))
    assert.equal(res.status, 401)
    assert.equal(res.headers.get('set-cookie'), null)
    const members = await db.select().from(shopMembers).where(eq(shopMembers.userId, victim.id))
    assert.equal(members.length, 0)
  })

  test('claim and create with someone else\'s email are a 409 conflict', async () => {
    const victim = await plainUser(`${fx.unique()}@sc-test.example`)
    const shop = await life.createPreview({ project_no: ++project, kind: 'store', name: 'Guest' })
    await assert.rejects(life.claim(shop.shop_id, { ref: `fb_client_a${fx.unique()}`, email: victim.email, name: 'A' }), /another account/)
    await assert.rejects(
      life.createPreview({ project_no: ++project, kind: 'store', name: 'X', owner: { ref: `fb_client_b${fx.unique()}`, email: victim.email, name: 'B' } }),
      /another account/,
    )
  })

  test('a token for a different client than the shop owner is refused, even with the owner\'s email', async () => {
    const o = fx.owner()
    const shop = await life.createPreview({ project_no: ++project, kind: 'store', name: 'Owned', owner: o })
    assert.equal((await sso(token(shop.shop_id, o.email, `fb_client_other${fx.unique()}`))).status, 401)
    const ok = await sso(token(shop.shop_id, o.email, o.ref))
    assert.equal(ok.status, 302)
    assert.equal(await sessionEmail(ok), o.email)
  })

  test('the bound client keeps its user after changing its billing email', async () => {
    const o = fx.owner()
    const shop = await life.createPreview({ project_no: ++project, kind: 'store', name: 'Owned', owner: o })
    const res = await sso(token(shop.shop_id, `new-${fx.unique()}@sc-test.example`, o.ref))
    assert.equal(res.status, 302)
    assert.equal(await sessionEmail(res), o.email)
  })

  test('a legacy token without ref signs in only with the bound owner\'s email', async () => {
    const o = fx.owner()
    const shop = await life.createPreview({ project_no: ++project, kind: 'store', name: 'Owned', owner: o })
    assert.equal((await sso(token(shop.shop_id, `${fx.unique()}@sc-test.example`))).status, 401)
    assert.equal((await sso(token(shop.shop_id, o.email))).status, 302)
    const guest = await life.createPreview({ project_no: ++project, kind: 'store', name: 'Guest' })
    assert.equal((await sso(token(guest.shop_id, o.email))).status, 401)
  })

  test('a guest preview is bound to the first client that opens it; another client is then refused', async () => {
    const guest = await life.createPreview({ project_no: ++project, kind: 'store', name: 'Guest' })
    const a = fx.owner()
    assert.equal((await sso(token(guest.shop_id, a.email, a.ref))).status, 302)
    const b = fx.owner()
    assert.equal((await sso(token(guest.shop_id, b.email, b.ref))).status, 401)
    const [bound] = await db.select().from(softochainIdentities).where(eq(softochainIdentities.ownerRef, a.ref))
    assert.ok(bound)
  })

  test('a platform super admin email is never taken over', async () => {
    const admin = await plainUser(`${fx.unique()}@sc-test.example`, 'admin')
    const shop = await life.createPreview({ project_no: ++project, kind: 'store', name: 'Guest' })
    assert.equal((await sso(token(shop.shop_id, admin.email, `fb_client_x${fx.unique()}`))).status, 401)
  })
})
