// The HTML of the customer account pages. Themes don't need templates for them: this is the page's content,
// shown inside the theme's layout (ThemePage 'account'). Markup is plain with a few classes and colors that
// follow the theme (currentColor, inherit), so it fits any theme without its CSS.
import { formatMoney } from '@shopnex/storefront-sdk/money'
import type { Customer, CustomerAddress, CustomerOrder } from '@shopnex/storefront-sdk'
import type { AccountErrorKey, AccountKey as AccountKeyOf, Say } from './account-text'

export const esc = (value: string | number | null | undefined) =>
  String(value ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

const STYLE = `<style>
.sx-account{max-width:48rem;margin:0 auto;padding:2.5rem 1rem;font:inherit;color:inherit}
.sx-account h1{font-size:1.75rem;margin:0 0 1rem}
.sx-account h2{font-size:1.15rem;margin:2rem 0 .75rem}
.sx-account p{margin:0 0 1rem}
.sx-account label{display:block;font-weight:600;margin:0 0 .35rem}
.sx-account input[type=email],.sx-account input[type=text],.sx-account input[type=tel],.sx-account input[type=password]{display:block;width:100%;box-sizing:border-box;padding:.65rem .75rem;border:1px solid currentColor;border-radius:.375rem;background:transparent;color:inherit;font:inherit;margin:0 0 1rem}
.sx-account input.sx-code{font-size:1.5rem;letter-spacing:.4em;text-align:center}
.sx-account button{display:inline-block;padding:.65rem 1.25rem;border:1px solid currentColor;border-radius:.375rem;background:transparent;color:inherit;font:inherit;font-weight:600;cursor:pointer}
.sx-account button:hover{opacity:.7}
.sx-account button.sx-link{background:none;border:0;padding:0;font-weight:inherit;text-decoration:underline}
.sx-account .sx-error{padding:.75rem 1rem;border:1px solid #b91c1c;color:#b91c1c;border-radius:.375rem;margin:0 0 1rem}
.sx-account .sx-note{opacity:.7;font-size:.9rem}
.sx-account table{width:100%;border-collapse:collapse}
.sx-account th,.sx-account td{text-align:left;padding:.65rem .5rem;border-bottom:1px solid rgba(128,128,128,.35);vertical-align:top}
.sx-account td.sx-num,.sx-account th.sx-num{text-align:right;white-space:nowrap}
.sx-account .sx-row{display:flex;justify-content:space-between;align-items:baseline;gap:1rem;flex-wrap:wrap}
.sx-account .sx-badge{display:inline-block;padding:.1rem .5rem;border:1px solid currentColor;border-radius:999px;font-size:.8rem;opacity:.8}
.sx-account .sx-check{display:flex;gap:.5rem;align-items:center;font-weight:400;margin:0 0 1rem}
.sx-account .sx-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(14rem,1fr));gap:0 1rem}
.sx-account .sx-card{border:1px solid rgba(128,128,128,.35);border-radius:.5rem;padding:1rem;margin:0 0 1rem}
.sx-account .sx-actions{display:flex;gap:1rem;flex-wrap:wrap;margin-top:.5rem}
.sx-account hr{border:0;border-top:1px solid rgba(128,128,128,.35);margin:2rem 0}
.sx-account img{width:3rem;height:3rem;object-fit:cover;border-radius:.25rem;vertical-align:middle;margin-right:.75rem}
</style>`

const button = (label: string, className = '') =>
  `<button type="submit"${className ? ` class="${className}"` : ''}>${esc(label)}</button>`

const wrap = (inner: string) => `${STYLE}<div class="sx-account">${inner}</div>`

const error = (message: string | null) => (message ? `<p class="sx-error" role="alert">${esc(message)}</p>` : '')

// `error` is a key of the `customer.errors` texts
export function loginEmailForm(opts: { email?: string; next: string; error?: AccountErrorKey | null }, say: Say) {
  return wrap(`<h1>${esc(say('customer.login.title'))}</h1>
${error(opts.error ? say(opts.error) : null)}
<h2>${esc(say('customer.login.withPassword'))}</h2>
<form method="post" action="/account/login">
  <input type="hidden" name="step" value="password">
  <input type="hidden" name="next" value="${esc(opts.next)}">
  <label for="sx-pw-email">${esc(say('customer.login.email'))}</label>
  <input id="sx-pw-email" type="email" name="email" value="${esc(opts.email)}" autocomplete="username" inputmode="email" required>
  <label for="sx-password">${esc(say('customer.login.password'))}</label>
  <input id="sx-password" type="password" name="password" autocomplete="current-password" maxlength="200" required>
  ${button(say('customer.login.signIn'))}
  <p class="sx-note" style="margin-top:.75rem"><a href="/account/forgot">${esc(say('customer.login.forgot'))}</a> · ${esc(say('customer.login.noAccount'))} <a href="/account/register">${esc(say('customer.login.create'))}</a></p>
</form>
<hr>
<h2>${esc(say('customer.login.withCode'))}</h2>
<p>${esc(say('customer.login.intro'))}</p>
<form method="post" action="/account/login">
  <input type="hidden" name="step" value="email">
  <input type="hidden" name="next" value="${esc(opts.next)}">
  <label for="sx-email">${esc(say('customer.login.email'))}</label>
  <input id="sx-email" type="email" name="email" value="${esc(opts.email)}" autocomplete="email" inputmode="email" required>
  ${button(say('customer.login.sendCode'))}
</form>`)
}

export function loginCodeForm(opts: { email: string; next: string; error?: AccountErrorKey | null }, say: Say) {
  // The address stands out in bold: it goes in after the sentence is escaped
  const sent = esc(say('customer.code.sent', { email: '\u0001' })).replace(
    '\u0001',
    `<strong>${esc(opts.email)}</strong>`,
  )
  return wrap(`<h1>${esc(say('customer.code.title'))}</h1>
<p>${sent}</p>
${error(opts.error ? say(opts.error) : null)}
<form method="post" action="/account/login">
  <input type="hidden" name="step" value="code">
  <input type="hidden" name="email" value="${esc(opts.email)}">
  <input type="hidden" name="next" value="${esc(opts.next)}">
  <label for="sx-code">${esc(say('customer.code.label'))}</label>
  <input id="sx-code" class="sx-code" type="text" name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9 ]*" maxlength="12" required autofocus>
  ${button(say('customer.code.signIn'))}
</form>
<form method="post" action="/account/login" style="margin-top:1rem">
  <input type="hidden" name="step" value="email">
  <input type="hidden" name="email" value="${esc(opts.email)}">
  <input type="hidden" name="next" value="${esc(opts.next)}">
  ${button(say('customer.code.resend'), 'sx-link')}
  <span class="sx-note"> · ${esc(say('customer.code.wrongAddress'))} <a href="/account/login?next=${encodeURIComponent(opts.next)}">${esc(say('customer.code.startOver'))}</a></span>
</form>`)
}

// The statuses that have a text (customer.status.*); any other shows as the shop's system names it
const STATUSES = [
  'pending',
  'authorized',
  'partially_paid',
  'paid',
  'partially_refunded',
  'refunded',
  'voided',
  'unfulfilled',
  'partially_fulfilled',
  'fulfilled',
  'cancelled',
  'delivered',
] as const
const hasText = (status: string): status is (typeof STATUSES)[number] =>
  (STATUSES as readonly string[]).includes(status)

function statusOf(order: CustomerOrder, say: Say) {
  // Once it's paid, what the customer waits for is the shipment
  const status = order.cancelledAt
    ? 'cancelled'
    : order.financialStatus === 'paid' || order.financialStatus === 'partially_refunded'
      ? order.fulfillmentStatus === 'fulfilled' && order.fulfillments.some((f) => f.deliveredAt)
        ? 'delivered'
        : order.fulfillmentStatus
      : order.financialStatus
  return hasText(status) ? say(`customer.status.${status}`) : status
}

const date = (iso: string, language: string) => {
  const options = { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' } as const
  try {
    return new Date(iso).toLocaleDateString(language, options)
  } catch {
    return new Date(iso).toLocaleDateString('en', options)
  }
}

export function accountPage(
  opts: {
    customer: Customer
    orders: CustomerOrder[]
    nextCursor: string | null
    notice?: 'customer.account.saved' | 'customer.account.passwordSaved' | null
    error?: AccountErrorKey | null
  },
  say: Say,
  language: string,
) {
  const { customer, orders } = opts
  const rows = orders
    .map(
      (o) => `<tr>
  <td><a href="/account/orders/${esc(o.id)}">#${esc(o.orderNumber)}</a></td>
  <td>${esc(date(o.createdAt, language))}</td>
  <td><span class="sx-badge">${esc(statusOf(o, say))}</span></td>
  <td class="sx-num">${esc(formatMoney(o.totalPrice))}</td>
</tr>`,
    )
    .join('')
  return wrap(`<div class="sx-row">
  <h1>${esc(say('customer.account.title'))}</h1>
  <form method="post" action="/account/logout">${button(say('customer.account.signOut'), 'sx-link')}</form>
</div>
${opts.notice ? `<p>${esc(say(opts.notice))}</p>` : ''}
${error(opts.error ? say(opts.error) : null)}
<h2>${esc(say('customer.account.orders'))}</h2>
${
  orders.length
    ? `<table><thead><tr><th>${esc(say('customer.orders.order'))}</th><th>${esc(say('customer.orders.date'))}</th><th>${esc(say('customer.orders.status'))}</th><th class="sx-num">${esc(say('customer.orders.total'))}</th></tr></thead><tbody>${rows}</tbody></table>`
    : `<p>${esc(say('customer.account.noOrders'))} <a href="/products">${esc(say('customer.account.startShopping'))}</a></p>`
}
${opts.nextCursor ? `<p style="margin-top:1rem"><a href="/account?after=${encodeURIComponent(opts.nextCursor)}">${esc(say('customer.account.older'))}</a></p>` : ''}
<h2>${esc(say('customer.account.details'))}</h2>
<form method="post" action="/account">
  <p class="sx-note">${esc(say('customer.account.signedInAs', { email: customer.email }))}</p>
  <label for="sx-name">${esc(say('customer.account.name'))}</label>
  <input id="sx-name" type="text" name="name" value="${esc(customer.name)}" autocomplete="name" maxlength="200">
  <label for="sx-phone">${esc(say('customer.account.phone'))}</label>
  <input id="sx-phone" type="tel" name="phone" value="${esc(customer.phone)}" autocomplete="tel" maxlength="40">
  ${button(say('customer.account.save'))}
</form>
<h2>${esc(say('customer.account.addresses'))}</h2>
<p><a href="/account/addresses">${esc(say('customer.account.manageAddresses'))}</a> (${esc(customer.addresses?.length ?? 0)})</p>
<h2>${esc(say('customer.account.passwordTitle'))}</h2>
${customer.hasPassword ? '' : `<p class="sx-note">${esc(say('customer.account.noPassword'))}</p>`}
<form method="post" action="/account">
  <input type="hidden" name="action" value="password">
  <input type="text" name="username" value="${esc(customer.email)}" autocomplete="username" hidden>
  ${
    customer.hasPassword
      ? `<label for="sx-current">${esc(say('customer.account.currentPassword'))}</label>
  <input id="sx-current" type="password" name="current" autocomplete="current-password" maxlength="200" required>`
      : ''
  }
  <label for="sx-new">${esc(say('customer.reset.password'))}</label>
  <input id="sx-new" type="password" name="password" autocomplete="new-password" minlength="8" maxlength="200" required>
  ${button(say('customer.reset.submit'))}
</form>`)
}

/** One-field-and-button pages: register, forgot, reset, verify, and what they say once sent */
export function registerForm(opts: { email?: string; name?: string; error?: AccountErrorKey | null }, say: Say) {
  return wrap(`<h1>${esc(say('customer.register.title'))}</h1>
${error(opts.error ? say(opts.error) : null)}
<form method="post" action="/account/register">
  <label for="sx-name">${esc(say('customer.register.name'))}</label>
  <input id="sx-name" type="text" name="name" value="${esc(opts.name)}" autocomplete="name" maxlength="120">
  <label for="sx-email">${esc(say('customer.login.email'))}</label>
  <input id="sx-email" type="email" name="email" value="${esc(opts.email)}" autocomplete="username" inputmode="email" required>
  <label for="sx-password">${esc(say('customer.login.password'))}</label>
  <input id="sx-password" type="password" name="password" autocomplete="new-password" minlength="8" maxlength="200" required>
  <p class="sx-note">${esc(say('customer.register.passwordHint'))}</p>
  ${button(say('customer.register.submit'))}
</form>
<p class="sx-note" style="margin-top:1rem">${esc(say('customer.register.haveAccount'))} <a href="/account/login">${esc(say('customer.login.signIn'))}</a></p>`)
}

/** "We sent an email": the address stands out, the rest is escaped */
export function sentPage(title: AccountKeyOf, text: AccountKeyOf, email: string, say: Say) {
  const sent = esc(say(text, { email: '\u0001' })).replace('\u0001', `<strong>${esc(email)}</strong>`)
  return wrap(`<h1>${esc(say(title))}</h1><p>${sent}</p><p><a href="/account/login">${esc(say('customer.login.signIn'))}</a></p>`)
}

export function forgotForm(opts: { email?: string; error?: AccountErrorKey | null }, say: Say) {
  return wrap(`<h1>${esc(say('customer.forgot.title'))}</h1>
<p>${esc(say('customer.forgot.intro'))}</p>
${error(opts.error ? say(opts.error) : null)}
<form method="post" action="/account/forgot">
  <label for="sx-email">${esc(say('customer.login.email'))}</label>
  <input id="sx-email" type="email" name="email" value="${esc(opts.email)}" autocomplete="email" inputmode="email" required autofocus>
  ${button(say('customer.forgot.submit'))}
</form>`)
}

export function resetForm(opts: { token: string; error?: AccountErrorKey | null }, say: Say) {
  return wrap(`<h1>${esc(say('customer.reset.title'))}</h1>
${error(opts.error ? say(opts.error) : null)}
${
  opts.error === 'customer.errors.invalidToken'
    ? `<p><a href="/account/forgot">${esc(say('customer.forgot.submit'))}</a></p>`
    : `<form method="post" action="/account/reset">
  <input type="hidden" name="token" value="${esc(opts.token)}">
  <label for="sx-password">${esc(say('customer.reset.password'))}</label>
  <input id="sx-password" type="password" name="password" autocomplete="new-password" minlength="8" maxlength="200" required autofocus>
  <p class="sx-note">${esc(say('customer.register.passwordHint'))}</p>
  ${button(say('customer.reset.submit'))}
</form>`
}`)
}

// A button rather than a link that confirms on open: mail scanners open links, and would spend the token
export function verifyForm(opts: { token: string; error?: AccountErrorKey | null }, say: Say) {
  return wrap(`<h1>${esc(say('customer.verify.title'))}</h1>
${error(opts.error ? say(opts.error) : null)}
${
  opts.error
    ? `<p><a href="/account/login">${esc(say('customer.login.signIn'))}</a></p>`
    : `<p>${esc(say('customer.verify.body'))}</p>
<form method="post" action="/account/verify">
  <input type="hidden" name="token" value="${esc(opts.token)}">
  ${button(say('customer.verify.submit'))}
</form>`
}`)
}

const addressLines = (a: CustomerAddress) =>
  [
    [a.firstName, a.lastName].filter(Boolean).join(' '),
    a.company,
    a.address1,
    a.address2,
    [a.zip, a.city].filter(Boolean).join(' '),
    a.province,
    a.countryCode,
    a.phone,
  ]
    .filter(Boolean)
    .map(esc)
    .join('<br>')

const hidden = (a: CustomerAddress) =>
  (['firstName', 'lastName', 'company', 'address1', 'address2', 'city', 'province', 'zip', 'countryCode', 'phone'] as const)
    .map((k) => `<input type="hidden" name="${k}" value="${esc(a[k])}">`)
    .join('')

export function addressesPage(
  opts: { addresses: CustomerAddress[]; notice?: boolean; error?: AccountErrorKey | null },
  say: Say,
) {
  const field = (name: string, label: AccountKeyOf, extra = '') =>
    `<div><label for="sx-${name}">${esc(say(label))}</label><input id="sx-${name}" type="text" name="${name}" ${extra}></div>`
  const cards = opts.addresses
    .map(
      (a, i) => `<div class="sx-card">
  ${i === 0 ? `<p><span class="sx-badge">${esc(say('customer.addresses.default'))}</span></p>` : ''}
  <p>${addressLines(a)}</p>
  <div class="sx-actions">
    ${
      i === 0
        ? ''
        : `<form method="post" action="/account/addresses"><input type="hidden" name="action" value="default"><input type="hidden" name="id" value="${esc(a.id)}">${hidden(a)}${button(say('customer.addresses.makeDefault'), 'sx-link')}</form>`
    }
    <form method="post" action="/account/addresses"><input type="hidden" name="action" value="delete"><input type="hidden" name="id" value="${esc(a.id)}">${button(say('customer.addresses.delete'), 'sx-link')}</form>
  </div>
</div>`,
    )
    .join('')
  return wrap(`<p><a href="/account">← ${esc(say('customer.account.title'))}</a></p>
<h1>${esc(say('customer.addresses.title'))}</h1>
${opts.notice ? `<p>${esc(say('customer.addresses.saved'))}</p>` : ''}
${error(opts.error ? say(opts.error) : null)}
${cards || `<p>${esc(say('customer.addresses.none'))}</p>`}
<h2>${esc(say('customer.addresses.add'))}</h2>
<form method="post" action="/account/addresses">
  <input type="hidden" name="action" value="add">
  <div class="sx-grid">
    ${field('firstName', 'customer.addresses.firstName', 'autocomplete="given-name" maxlength="100"')}
    ${field('lastName', 'customer.addresses.lastName', 'autocomplete="family-name" maxlength="100"')}
  </div>
  ${field('company', 'customer.addresses.company', 'autocomplete="organization" maxlength="100"')}
  ${field('address1', 'customer.addresses.address1', 'autocomplete="address-line1" maxlength="200" required')}
  ${field('address2', 'customer.addresses.address2', 'autocomplete="address-line2" maxlength="200"')}
  <div class="sx-grid">
    ${field('city', 'customer.addresses.city', 'autocomplete="address-level2" maxlength="100" required')}
    ${field('province', 'customer.addresses.province', 'autocomplete="address-level1" maxlength="100"')}
    ${field('zip', 'customer.addresses.zip', 'autocomplete="postal-code" maxlength="20"')}
    ${field('countryCode', 'customer.addresses.country', 'autocomplete="country" maxlength="2" pattern="[A-Za-z]{2}" required')}
  </div>
  ${field('phone', 'customer.addresses.phone', 'autocomplete="tel" maxlength="30"')}
  <label class="sx-check"><input type="checkbox" name="isDefault" value="1"> ${esc(say('customer.addresses.setDefault'))}</label>
  ${button(say('customer.addresses.save'))}
</form>`)
}

export function orderPage(order: CustomerOrder, say: Say, language: string) {
  const total = (label: string, value: string) => `<tr><td>${esc(label)}</td><td class="sx-num">${esc(value)}</td></tr>`
  const lines = order.lines
    .map(
      (l) => `<tr>
  <td>${l.image ? `<img src="${esc(l.image.url)}" alt="">` : ''}${esc(l.title)}${l.variantTitle ? ` <span class="sx-note">· ${esc(l.variantTitle)}</span>` : ''} × ${esc(l.quantity)}</td>
  <td class="sx-num">${esc(formatMoney(l.totalPrice))}</td>
</tr>`,
    )
    .join('')
  const a = order.shippingAddress
  const tracking = order.fulfillments
    .filter((f) => f.trackingNumber || f.trackingUrl)
    .map((f) => {
      const label = [f.trackingCompany, f.trackingNumber].filter(Boolean).join(' ')
      const href = f.trackingUrl && /^https?:\/\//i.test(f.trackingUrl) ? f.trackingUrl : null
      return `<p>${href ? `<a href="${esc(href)}" rel="noopener">${esc(label || say('customer.order.trackPackage'))}</a>` : esc(label)}</p>`
    })
    .join('')
  return wrap(`<p><a href="/account">← ${esc(say('customer.account.title'))}</a></p>
<div class="sx-row"><h1>${esc(say('customer.order.title', { number: order.orderNumber }))}</h1><span class="sx-badge">${esc(statusOf(order, say))}</span></div>
<p class="sx-note">${esc(say('customer.order.placedOn', { date: date(order.createdAt, language) }))}</p>
${order.paymentInstructions ? `<h2>${esc(order.paymentMethod ? say('customer.order.howToPayWith', { method: order.paymentMethod }) : say('customer.order.howToPay'))}</h2><p style="white-space:pre-line">${esc(order.paymentInstructions)}</p>` : ''}
${tracking ? `<h2>${esc(say('customer.order.tracking'))}</h2>${tracking}` : ''}
<h2>${esc(say('customer.order.items'))}</h2>
<table><tbody>${lines}</tbody></table>
<table style="margin-top:1rem"><tbody>
  ${total(say('customer.order.subtotal'), formatMoney(order.subtotalPrice))}
  ${order.totalDiscounts.amountMinor > 0 ? total(say('customer.order.discounts'), `−${formatMoney(order.totalDiscounts)}`) : ''}
  ${total(say('customer.order.shipping'), formatMoney(order.shippingPrice))}
  ${order.totalTax.amountMinor > 0 ? total(say('customer.order.tax'), formatMoney(order.totalTax)) : ''}
  <tr><td><strong>${esc(say('customer.order.total'))}</strong></td><td class="sx-num"><strong>${esc(formatMoney(order.totalPrice))}</strong></td></tr>
</tbody></table>
${
  a
    ? `<h2>${esc(say('customer.order.shippingAddress'))}</h2><p>${[
        a.name,
        a.company,
        a.address1,
        a.address2,
        [a.zip, a.city].filter(Boolean).join(' '),
        a.province,
        a.countryCode,
      ]
        .filter(Boolean)
        .map(esc)
        .join('<br>')}</p>`
    : ''
}`)
}
