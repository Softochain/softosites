// The platform line under every email the layout wraps (SoftoChain branding)
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { defaultsFor } from '../src/defaults'
import { render } from '../src/liquid'
import { platformScope } from '../src/platform'

describe('email platform line', () => {
  test('defaults, off, and https-only link', () => {
    assert.deepEqual(platformScope({}), { powered_by: 'SoftoSites by SoftoChain', url: 'https://softochain.com' })
    assert.equal(platformScope({ PLATFORM_POWERED_BY: 'off' }).powered_by, '')
    assert.equal(platformScope({ PLATFORM_URL: 'http://x.test' }).url, 'https://softochain.com')
  })
  test('the default layout shows it, and hides it when empty', async () => {
    const layout = defaultsFor('en').layout.body
    const shop = { name: 'Demo' }
    const on = await render(layout, { shop, subject: 's', platform: platformScope({}) }, { html: true })
    assert.ok(on.ok && on.output.includes('Sent with <a href="https://softochain.com"'), 'line shown')
    assert.ok(on.ok && on.output.includes('#047857'), 'SoftoChain accent by default')
    const off = await render(layout, { shop, subject: 's', platform: platformScope({ PLATFORM_POWERED_BY: '' }) }, { html: true })
    assert.ok(off.ok && !off.output.includes('Sent with'), 'line hidden')
  })
})
