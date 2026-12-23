// The platform line every storefront page ends with (SoftoChain branding), and its server settings.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { poweredByHtml, withPoweredBy } from '../src/core/powered-by'

describe('powered by', () => {
  test('defaults to SoftoSites by SoftoChain, linking to softochain.com', () => {
    const line = poweredByHtml({})
    assert.match(line, /Powered by <a href="https:\/\/softochain\.com"[^>]*>SoftoSites by SoftoChain<\/a>/)
  })
  test('PLATFORM_POWERED_BY empty or off hides it; PLATFORM_URL must be https', () => {
    assert.equal(poweredByHtml({ PLATFORM_POWERED_BY: '' }), '')
    assert.equal(poweredByHtml({ PLATFORM_POWERED_BY: 'OFF' }), '')
    assert.match(poweredByHtml({ PLATFORM_URL: 'javascript:alert(1)' }), /href="https:\/\/softochain\.com"/)
    assert.match(poweredByHtml({ PLATFORM_URL: 'https://example.com/x' }), /href="https:\/\/example\.com\/x"/)
  })
  test('the name is escaped', () => {
    assert.match(poweredByHtml({ PLATFORM_POWERED_BY: '<b>"x"</b>' }), /&#60;b&#62;&#34;x&#34;&#60;\/b&#62;/)
  })
  test('goes before the last </body>, or at the end without one', () => {
    assert.equal(withPoweredBy('<html><body>a</body></html>', 'L'), '<html><body>aL</body></html>')
    assert.equal(withPoweredBy('frag', 'L'), 'fragL')
    assert.equal(withPoweredBy('<body></body>', ''), '<body></body>')
  })
})
