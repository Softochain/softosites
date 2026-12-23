import { type Notification } from './email.schema'
// Built-in Liquid for each notification: what a shop sends until it edits one (Settings → Notifications), and
// what "Revert to default" goes back to. Simple table HTML with inline styles, the kind email clients render;
// the single 560px column shrinks to the phone's width (viewport meta, width:100% tables).
// Every default exists in English and Bangla: a shop (or an order) in Bangla gets the Bangla words, and the
// merchant's own edits replace either. Buttons use the shop's accent colour (Settings → Email → Sender).

export type EmailLocale = 'en' | 'bn'
export const EMAIL_LOCALES: readonly EmailLocale[] = ['en', 'bn']

/** "bn", "bn-BD" → bn; anything else → en */
export const localeOf = (language: string | null | undefined): EmailLocale =>
  language?.toLowerCase().startsWith('bn') ? 'bn' : 'en'

// SoftoChain emerald (700: white button text on it passes WCAG AA) until the shop picks its own
const ACCENT = "{{ shop.accent_color | default: '#047857' }}"
const BUTTON = `display:inline-block;background:${ACCENT};color:#ffffff;text-decoration:none;padding:12px 20px;border-radius:6px;font-weight:600;`
const BOX = 'background:#f4f4f5;border-radius:6px;padding:16px;margin:0 0 24px;'
const MUTED = 'color:#71717a;'

const en = {
  subtotal: 'Subtotal',
  discount: 'Discount',
  shipping: 'Shipping',
  includingTax: 'Including tax',
  tax: 'Tax',
  total: 'Total',
  shippingAddress: 'Shipping address',
  pickupPoint: 'Pickup point',
  there: 'there',
  hi: 'Hi',
  confirmTitle: 'Thank you for your order!',
  confirmIntro: "we've received order {{ order.name }} and are getting it ready.",
  howToPay: 'How to pay',
  viewOrder: 'View your order',
  shippedTitle: 'Your order is on its way',
  shippedIntro: 'order {{ order.name }} has shipped.',
  trackingNumberOf: '{{ fulfillment.tracking_company }} tracking number',
  trackingNumber: 'Tracking number',
  track: 'Track your package',
  cancelledTitle: 'Your order has been cancelled',
  cancelledIntro: 'order {{ order.name }} was cancelled',
  reasonCustomer: ' at your request',
  reasonInventory: ' because some items are no longer in stock',
  reasonDeclined: ' because the payment was declined',
  refundNote: 'Your payment is being refunded to the way you paid.',
  staffTitle: 'New order {{ order.name }}',
  staffIntro: 'placed an order for',
  awaiting: ', awaiting payment',
  by: 'by',
  noteFrom: 'Note from the customer',
  codeTitle: 'Your sign-in code',
  codeIntro: 'Enter this code to sign in to {{ shop.name }}. It expires in {{ expires_in_minutes }} minutes.',
  ignore: "If you didn't ask for this, you can ignore this email.",
  ignoreCode: "If you didn't ask for this code, you can ignore this email.",
  cartTitle1: 'You left something behind',
  cartTitle2: 'Your cart is still waiting',
  cartTitle3: 'Last chance to complete your order',
  cartIntro1: 'your cart at {{ shop.name }} is waiting for you.',
  cartIntro2: 'we saved the items in your cart. They are still available, but we cannot hold them for ever.',
  cartIntro3: 'this is our last reminder about your cart at {{ shop.name }}. Complete your order before the items sell out.',
  complete: 'Complete your order',
  cartFooter: "You're getting this because you started a checkout at {{ shop.name }}.",
  unsubscribe: 'Unsubscribe',
  paidTitle: 'Payment received',
  paidIntro: "we've received your payment of {{ order.total_price | money }} for order {{ order.name }}. We're now preparing your order and will email you when it ships.",
  deliveredTitle: 'Your order was delivered',
  deliveredIntro: 'order {{ order.name }} has been delivered. We hope you enjoy it!',
  deliveredHelp: 'Something wrong with your order? Just reply to this email.',
  refundedTitle: 'Your refund is on its way',
  refundedIntro: 'order {{ order.name }} has been {% if order.financial_status == \'partially_refunded\' %}partly {% endif %}refunded. The money goes back to the way you paid; it can take a few days to appear.',
  welcomeTitle: 'Welcome to {{ shop.name }}',
  welcomeIntro: 'your account is ready. You can follow your orders, save addresses and check out faster.',
  myAccount: 'Go to my account',
  verifyTitle: 'Confirm your email',
  verifyIntro: 'confirm this is your email address to finish creating your account at {{ shop.name }}. The link works for {{ expires_in_hours }} hours.',
  verify: 'Confirm email',
  resetTitle: 'Reset your password',
  resetIntro: 'we received a request to reset the password of your {{ shop.name }} account. The link works for {{ expires_in_minutes }} minutes and only once.',
  reset: 'Choose a new password',
  linkFallback: 'Or paste this link into your browser:',
  subjects: {
    order_confirmation: 'Order {{ order.name }} confirmed',
    shipping_confirmation: 'Order {{ order.name }} is on its way',
    order_cancelled: 'Order {{ order.name }} has been cancelled',
    staff_order: '[{{ shop.name }}] New order {{ order.name }} ({{ order.total_price | money }})',
    login_code: '{{ code }} is your {{ shop.name }} sign-in code',
    abandoned_cart:
      "{% case reminder_number %}{% when 2 %}Your cart at {{ shop.name }} is still waiting{% when 3 %}Last chance: your cart at {{ shop.name }}{% else %}You left something in your cart at {{ shop.name }}{% endcase %}",
    payment_received: 'Payment received for order {{ order.name }}',
    order_delivered: 'Order {{ order.name }} was delivered',
    order_refunded: 'Refund for order {{ order.name }}',
    customer_welcome: 'Welcome to {{ shop.name }}',
    customer_verify: 'Confirm your email for {{ shop.name }}',
    password_reset: 'Reset your {{ shop.name }} password',
  },
}

type Words = typeof en

const bn: Words = {
  subtotal: 'সাবটোটাল',
  discount: 'ছাড়',
  shipping: 'ডেলিভারি চার্জ',
  includingTax: 'ট্যাক্সসহ',
  tax: 'ট্যাক্স',
  total: 'মোট',
  shippingAddress: 'ডেলিভারির ঠিকানা',
  pickupPoint: 'পিকআপ পয়েন্ট',
  there: '',
  hi: 'হ্যালো',
  confirmTitle: 'আপনার অর্ডারের জন্য ধন্যবাদ!',
  confirmIntro: 'আমরা আপনার অর্ডার {{ order.name }} পেয়েছি এবং প্রস্তুত করছি।',
  howToPay: 'যেভাবে পেমেন্ট করবেন',
  viewOrder: 'অর্ডার দেখুন',
  shippedTitle: 'আপনার অর্ডার পাঠানো হয়েছে',
  shippedIntro: 'অর্ডার {{ order.name }} কুরিয়ারে পাঠানো হয়েছে।',
  trackingNumberOf: '{{ fulfillment.tracking_company }} ট্র্যাকিং নম্বর',
  trackingNumber: 'ট্র্যাকিং নম্বর',
  track: 'পার্সেল ট্র্যাক করুন',
  cancelledTitle: 'আপনার অর্ডার বাতিল করা হয়েছে',
  cancelledIntro: 'অর্ডার {{ order.name }} বাতিল করা হয়েছে',
  reasonCustomer: ' (আপনার অনুরোধে)',
  reasonInventory: ' (কিছু পণ্য স্টকে নেই)',
  reasonDeclined: ' (পেমেন্ট সফল হয়নি)',
  refundNote: 'আপনি যেভাবে পেমেন্ট করেছেন, সেভাবেই টাকা ফেরত দেওয়া হচ্ছে।',
  staffTitle: 'নতুন অর্ডার {{ order.name }}',
  staffIntro: 'একটি অর্ডার দিয়েছেন, মোট',
  awaiting: ', পেমেন্টের অপেক্ষায়',
  by: '—',
  noteFrom: 'ক্রেতার নোট',
  codeTitle: 'আপনার সাইন-ইন কোড',
  codeIntro: '{{ shop.name }}-এ সাইন ইন করতে এই কোডটি দিন। কোডটি {{ expires_in_minutes }} মিনিট কাজ করবে।',
  ignore: 'আপনি এটি না চেয়ে থাকলে ইমেইলটি উপেক্ষা করুন।',
  ignoreCode: 'আপনি এই কোড না চেয়ে থাকলে ইমেইলটি উপেক্ষা করুন।',
  cartTitle1: 'আপনার কার্টে কিছু পণ্য রয়ে গেছে',
  cartTitle2: 'আপনার কার্ট এখনও অপেক্ষা করছে',
  cartTitle3: 'অর্ডার সম্পূর্ণ করার শেষ সুযোগ',
  cartIntro1: '{{ shop.name }}-এ আপনার কার্ট আপনার জন্য অপেক্ষা করছে।',
  cartIntro2: 'আপনার কার্টের পণ্যগুলো আমরা সংরক্ষণ করে রেখেছি। এগুলো এখনও পাওয়া যাচ্ছে, তবে বেশিদিন রাখা সম্ভব নয়।',
  cartIntro3: '{{ shop.name }}-এ আপনার কার্ট নিয়ে এটিই আমাদের শেষ রিমাইন্ডার। স্টক শেষ হওয়ার আগে অর্ডার সম্পূর্ণ করুন।',
  complete: 'অর্ডার সম্পূর্ণ করুন',
  cartFooter: 'আপনি {{ shop.name }}-এ চেকআউট শুরু করেছিলেন বলে এই ইমেইল পাচ্ছেন।',
  unsubscribe: 'আনসাবস্ক্রাইব',
  paidTitle: 'পেমেন্ট পাওয়া গেছে',
  paidIntro: 'অর্ডার {{ order.name }}-এর জন্য আপনার {{ order.total_price | money }} পেমেন্ট আমরা পেয়েছি। এখন অর্ডারটি প্রস্তুত করা হচ্ছে, পাঠানো হলে আমরা ইমেইল করব।',
  deliveredTitle: 'আপনার অর্ডার ডেলিভারি হয়েছে',
  deliveredIntro: 'অর্ডার {{ order.name }} ডেলিভারি সম্পন্ন হয়েছে। আশা করি পণ্যটি আপনার ভালো লাগবে!',
  deliveredHelp: 'অর্ডারে কোনো সমস্যা হলে এই ইমেইলের উত্তর দিন।',
  refundedTitle: 'আপনার রিফান্ড প্রক্রিয়াধীন',
  refundedIntro: 'অর্ডার {{ order.name }}-এর {% if order.financial_status == \'partially_refunded\' %}আংশিক {% endif %}রিফান্ড করা হয়েছে। আপনি যেভাবে পেমেন্ট করেছেন সেভাবেই টাকা ফেরত যাবে; পৌঁছাতে কয়েক দিন লাগতে পারে।',
  welcomeTitle: '{{ shop.name }}-এ স্বাগতম',
  welcomeIntro: 'আপনার অ্যাকাউন্ট তৈরি হয়েছে। এখান থেকে অর্ডার ট্র্যাক করতে, ঠিকানা সেভ করতে এবং দ্রুত চেকআউট করতে পারবেন।',
  myAccount: 'আমার অ্যাকাউন্ট',
  verifyTitle: 'আপনার ইমেইল নিশ্চিত করুন',
  verifyIntro: '{{ shop.name }}-এ অ্যাকাউন্ট তৈরি শেষ করতে নিশ্চিত করুন যে এটি আপনার ইমেইল। লিংকটি {{ expires_in_hours }} ঘণ্টা কাজ করবে।',
  verify: 'ইমেইল নিশ্চিত করুন',
  resetTitle: 'পাসওয়ার্ড রিসেট করুন',
  resetIntro: 'আপনার {{ shop.name }} অ্যাকাউন্টের পাসওয়ার্ড রিসেটের অনুরোধ পেয়েছি। লিংকটি {{ expires_in_minutes }} মিনিট এবং একবারই কাজ করবে।',
  reset: 'নতুন পাসওয়ার্ড দিন',
  linkFallback: 'অথবা এই লিংকটি ব্রাউজারে পেস্ট করুন:',
  subjects: {
    order_confirmation: 'অর্ডার {{ order.name }} নিশ্চিত হয়েছে',
    shipping_confirmation: 'অর্ডার {{ order.name }} পাঠানো হয়েছে',
    order_cancelled: 'অর্ডার {{ order.name }} বাতিল করা হয়েছে',
    staff_order: '[{{ shop.name }}] নতুন অর্ডার {{ order.name }} ({{ order.total_price | money }})',
    login_code: '{{ shop.name }}-এ সাইন ইনের কোড: {{ code }}',
    abandoned_cart:
      '{% case reminder_number %}{% when 2 %}{{ shop.name }}-এ আপনার কার্ট এখনও অপেক্ষা করছে{% when 3 %}শেষ সুযোগ: {{ shop.name }}-এ আপনার কার্ট{% else %}{{ shop.name }}-এ আপনার কার্টে কিছু পণ্য রয়ে গেছে{% endcase %}',
    payment_received: 'অর্ডার {{ order.name }}-এর পেমেন্ট পাওয়া গেছে',
    order_delivered: 'অর্ডার {{ order.name }} ডেলিভারি হয়েছে',
    order_refunded: 'অর্ডার {{ order.name }}-এর রিফান্ড',
    customer_welcome: '{{ shop.name }}-এ স্বাগতম',
    customer_verify: '{{ shop.name }}: আপনার ইমেইল নিশ্চিত করুন',
    password_reset: '{{ shop.name }}: পাসওয়ার্ড রিসেট',
  },
}

const greeting = (w: Words, name: string) =>
  w.there ? `${w.hi} {{ ${name} | default: '${w.there}' }},` : `${w.hi}{% if ${name} %} {{ ${name} }}{% endif %},`

function build(w: Words): Record<Notification, { subject: string; body: string }> {
  const hiOrder = greeting(w, 'order.customer.first_name')
  const hiCustomer = greeting(w, 'customer.first_name')
  const h1 = (text: string) => `<h1 style="font-size:22px;margin:0 0 8px;">${text}</h1>`
  const button = (href: string, label: string) =>
    `<p style="margin:0 0 24px;"><a href="${href}" style="${BUTTON}">${label}</a></p>`
  const fallbackLink = (href: string) =>
    `<p style="margin:0 0 16px;${MUTED}font-size:13px;word-break:break-all;">${w.linkFallback}<br>${href}</p>`

  const ITEMS = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin:0 0 16px;">
  {% for line in order.line_items %}
  <tr>
    <td style="padding:10px 0;border-bottom:1px solid #e4e4e7;vertical-align:middle;">
      {% if line.image_url %}<img src="{{ line.image_url }}" alt="" width="48" height="48" style="border-radius:4px;object-fit:cover;vertical-align:middle;margin-right:12px;">{% endif %}
      {{ line.title }}{% if line.variant_title %} <span style="${MUTED}">· {{ line.variant_title }}</span>{% endif %} × {{ line.quantity }}
    </td>
    <td align="right" style="padding:10px 0;border-bottom:1px solid #e4e4e7;vertical-align:middle;white-space:nowrap;">{{ line.line_price | money }}</td>
  </tr>
  {% endfor %}
</table>`

  const TOTALS = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="font-size:14px;margin:0 0 8px;">
  <tr><td style="padding:2px 0;${MUTED}">${w.subtotal}</td><td align="right">{{ order.subtotal_price | money }}</td></tr>
  {% if order.total_discounts > 0 %}<tr><td style="padding:2px 0;${MUTED}">${w.discount}{% if order.discount_codes.size > 0 %} ({{ order.discount_codes | join: ', ' }}){% endif %}</td><td align="right">−{{ order.total_discounts | money }}</td></tr>{% endif %}
  {% if order.shipping_method %}<tr><td style="padding:2px 0;${MUTED}">${w.shipping} ({{ order.shipping_method.title }})</td><td align="right">{{ order.shipping_price | money }}</td></tr>{% endif %}
  {% if order.total_tax > 0 %}<tr><td style="padding:2px 0;${MUTED}">{% if order.taxes_included %}${w.includingTax}{% else %}${w.tax}{% endif %}</td><td align="right">{{ order.total_tax | money }}</td></tr>{% endif %}
  <tr><td style="padding:10px 0 0;font-size:16px;font-weight:600;">${w.total}</td><td align="right" style="padding:10px 0 0;font-size:16px;font-weight:600;">{{ order.total_price | money }}</td></tr>
</table>`

  const ADDRESS = `{% if order.shipping_address %}
<h2 style="font-size:15px;margin:24px 0 4px;">${w.shippingAddress}</h2>
<p style="margin:0;color:#3f3f46;">
  {{ order.shipping_address.name }}<br>
  {% if order.shipping_address.company %}{{ order.shipping_address.company }}<br>{% endif %}
  {{ order.shipping_address.address1 }}{% if order.shipping_address.address2 %}, {{ order.shipping_address.address2 }}{% endif %}<br>
  {{ order.shipping_address.city }}{% if order.shipping_address.province %}, {{ order.shipping_address.province }}{% endif %} {{ order.shipping_address.zip }}<br>
  {{ order.shipping_address.country }}
</p>
{% endif %}{% if order.shipping_method.pickup_point %}
<h2 style="font-size:15px;margin:24px 0 4px;">${w.pickupPoint}</h2>
<p style="margin:0;color:#3f3f46;">
  {{ order.shipping_method.pickup_point.name }}<br>
  {{ order.shipping_method.pickup_point.address1 }}{% if order.shipping_method.pickup_point.address2 %}, {{ order.shipping_method.pickup_point.address2 }}{% endif %}<br>
  {{ order.shipping_method.pickup_point.zip }} {{ order.shipping_method.pickup_point.city }}
</p>
{% endif %}`

  // The customer's link to the order on the storefront (only when the shop has accounts and a storefront)
  const ORDER_LINK = `{% if order.status_url %}${button('{{ order.status_url }}', w.viewOrder)}{% endif %}`

  const LAYOUT = `<!doctype html>
<html lang="{{ locale | default: 'en' }}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light">
  <title>{{ subject }}</title>
</head>
<body style="margin:0;padding:0;background:#f4f4f5;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'Noto Sans Bengali',Helvetica,Arial,sans-serif;color:#18181b;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f4f5;padding:24px 12px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:8px;text-align:left;border-top:4px solid ${ACCENT};">
          <tr>
            <td style="padding:24px 24px;border-bottom:1px solid #e4e4e7;">
              {% if shop.logo_url %}<img src="{{ shop.logo_url }}" alt="{{ shop.name }}" height="40" style="display:block;height:40px;width:auto;max-width:100%;">{% else %}<strong style="font-size:18px;">{{ shop.name }}</strong>{% endif %}
            </td>
          </tr>
          <tr>
            <td style="padding:28px 24px;font-size:15px;line-height:1.6;">
              {{ content_for_layout }}
            </td>
          </tr>
        </table>
        <p style="font-size:12px;${MUTED}margin:16px 0 0;">
          {{ shop.name }}{% if shop.url %} · <a href="{{ shop.url }}" style="${MUTED}">{{ shop.url | remove: 'https://' | remove: 'http://' }}</a>{% endif %}
        </p>
        {% if platform.powered_by != blank %}<p style="font-size:11px;${MUTED}margin:8px 0 0;">Sent with <a href="{{ platform.url }}" style="${MUTED}">{{ platform.powered_by }}</a></p>{% endif %}
      </td>
    </tr>
  </table>
</body>
</html>
`

  const ORDER_CONFIRMATION = `${h1(w.confirmTitle)}
<p style="margin:0 0 24px;">${hiOrder} ${w.confirmIntro}</p>

{% if order.financial_status == 'pending' and order.payment_instructions %}
<div style="${BOX}">
  <strong>${w.howToPay}{% if order.payment_method %} ({{ order.payment_method }}){% endif %}</strong><br>
  {{ order.payment_instructions | newline_to_br }}
</div>
{% endif %}

${ITEMS}
${TOTALS}
${ADDRESS}
`

  const SHIPPING_CONFIRMATION = `${h1(w.shippedTitle)}
<p style="margin:0 0 24px;">${hiOrder} ${w.shippedIntro}</p>

{% if fulfillment.tracking_number or fulfillment.tracking_url %}
<div style="${BOX}">
  {% if fulfillment.tracking_number %}
  {% if fulfillment.tracking_company %}${w.trackingNumberOf}{% else %}${w.trackingNumber}{% endif %}: <strong>{{ fulfillment.tracking_number }}</strong><br>
  {% endif %}
  {% if fulfillment.tracking_url %}<a href="{{ fulfillment.tracking_url }}" style="${BUTTON}margin-top:12px;">${w.track}</a>{% endif %}
</div>
{% endif %}

${ITEMS}
${ADDRESS}
`

  const ORDER_CANCELLED = `${h1(w.cancelledTitle)}
<p style="margin:0 0 24px;">
  ${hiOrder} ${w.cancelledIntro}{% case order.cancel_reason %}{% when 'customer' %}${w.reasonCustomer}{% when 'inventory' %}${w.reasonInventory}{% when 'declined' %}${w.reasonDeclined}{% endcase %}.
  {% if order.financial_status == 'paid' or order.financial_status == 'partially_paid' or order.financial_status == 'refunded' %}${w.refundNote}{% endif %}
</p>

${ITEMS}
${TOTALS}
`

  const STAFF_ORDER = `${h1(w.staffTitle)}
<p style="margin:0 0 24px;">
  {{ order.customer.name | default: order.email }} ${w.staffIntro} {{ order.total_price | money }}{% if order.financial_status == 'pending' %}${w.awaiting}{% if order.payment_method %} ${w.by} {{ order.payment_method }}{% endif %}{% endif %}.
</p>
<p style="margin:0 0 24px;"><a href="{{ order.admin_url }}" style="${BUTTON}">View order</a></p>

${ITEMS}
${TOTALS}
{% if order.note %}
<h2 style="font-size:15px;margin:24px 0 4px;">${w.noteFrom}</h2>
<p style="margin:0;color:#3f3f46;">{{ order.note | newline_to_br }}</p>
{% endif %}
${ADDRESS}
`

  const LOGIN_CODE = `${h1(w.codeTitle)}
<p style="margin:0 0 24px;">${w.codeIntro}</p>
<div style="${BOX}text-align:center;font-size:32px;font-weight:700;letter-spacing:8px;">{{ code }}</div>
<p style="margin:0;${MUTED}font-size:13px;">${w.ignoreCode}</p>
`

  const ABANDONED_CART = `${h1(`{% case reminder_number %}{% when 2 %}${w.cartTitle2}{% when 3 %}${w.cartTitle3}{% else %}${w.cartTitle1}{% endcase %}`)}
<p style="margin:0 0 24px;">${w.hi}{% if checkout.first_name %} {{ checkout.first_name }}{% endif %}, {% case reminder_number %}{% when 2 %}${w.cartIntro2}{% when 3 %}${w.cartIntro3}{% else %}${w.cartIntro1}{% endcase %}</p>

<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin:0 0 16px;">
  {% for line in checkout.line_items %}
  <tr>
    <td style="padding:10px 0;border-bottom:1px solid #e4e4e7;vertical-align:middle;">
      {% if line.image_url %}<img src="{{ line.image_url }}" alt="" width="48" height="48" style="border-radius:4px;object-fit:cover;vertical-align:middle;margin-right:12px;">{% endif %}
      {{ line.title }}{% if line.variant_title %} <span style="${MUTED}">· {{ line.variant_title }}</span>{% endif %} × {{ line.quantity }}
    </td>
    <td align="right" style="padding:10px 0;border-bottom:1px solid #e4e4e7;vertical-align:middle;white-space:nowrap;">{{ line.line_price | money }}</td>
  </tr>
  {% endfor %}
</table>

${button('{{ checkout.url }}', w.complete)}

<p style="margin:0;${MUTED}font-size:12px;">
  ${w.cartFooter}
  <a href="{{ unsubscribe_url }}" style="${MUTED}">${w.unsubscribe}</a>
</p>
`

  const PAYMENT_RECEIVED = `${h1(w.paidTitle)}
<p style="margin:0 0 24px;">${hiOrder} ${w.paidIntro}</p>
${ORDER_LINK}
${ITEMS}
${TOTALS}
`

  const ORDER_DELIVERED = `${h1(w.deliveredTitle)}
<p style="margin:0 0 24px;">${hiOrder} ${w.deliveredIntro}</p>
${ORDER_LINK}
${ITEMS}
<p style="margin:16px 0 0;${MUTED}font-size:13px;">${w.deliveredHelp}</p>
`

  const ORDER_REFUNDED = `${h1(w.refundedTitle)}
<p style="margin:0 0 24px;">${hiOrder} ${w.refundedIntro}</p>
${ORDER_LINK}
${ITEMS}
${TOTALS}
`

  const CUSTOMER_WELCOME = `${h1(w.welcomeTitle)}
<p style="margin:0 0 24px;">${hiCustomer} ${w.welcomeIntro}</p>
{% if account_url %}${button('{{ account_url }}', w.myAccount)}{% endif %}
`

  const CUSTOMER_VERIFY = `${h1(w.verifyTitle)}
<p style="margin:0 0 24px;">${hiCustomer} ${w.verifyIntro}</p>
${button('{{ verify_url }}', w.verify)}
${fallbackLink('{{ verify_url }}')}
<p style="margin:0;${MUTED}font-size:13px;">${w.ignore}</p>
`

  const PASSWORD_RESET = `${h1(w.resetTitle)}
<p style="margin:0 0 24px;">${hiCustomer} ${w.resetIntro}</p>
${button('{{ reset_url }}', w.reset)}
${fallbackLink('{{ reset_url }}')}
<p style="margin:0;${MUTED}font-size:13px;">${w.ignore}</p>
`

  return {
    order_confirmation: { subject: w.subjects.order_confirmation, body: ORDER_CONFIRMATION },
    shipping_confirmation: { subject: w.subjects.shipping_confirmation, body: SHIPPING_CONFIRMATION },
    order_cancelled: { subject: w.subjects.order_cancelled, body: ORDER_CANCELLED },
    staff_order: { subject: w.subjects.staff_order, body: STAFF_ORDER },
    login_code: { subject: w.subjects.login_code, body: LOGIN_CODE },
    abandoned_cart: { subject: w.subjects.abandoned_cart, body: ABANDONED_CART },
    payment_received: { subject: w.subjects.payment_received, body: PAYMENT_RECEIVED },
    order_delivered: { subject: w.subjects.order_delivered, body: ORDER_DELIVERED },
    order_refunded: { subject: w.subjects.order_refunded, body: ORDER_REFUNDED },
    customer_welcome: { subject: w.subjects.customer_welcome, body: CUSTOMER_WELCOME },
    customer_verify: { subject: w.subjects.customer_verify, body: CUSTOMER_VERIFY },
    password_reset: { subject: w.subjects.password_reset, body: PASSWORD_RESET },
    // Its "subject" is never sent: the layout only wraps the other notifications
    layout: { subject: '', body: LAYOUT },
  }
}

/** English defaults (also what a template row stored as "default" means for an English shop) */
export const DEFAULTS = build(en)
export const DEFAULTS_BY_LOCALE: Record<EmailLocale, Record<Notification, { subject: string; body: string }>> = {
  en: DEFAULTS,
  bn: build(bn),
}

export const defaultsFor = (locale: EmailLocale) => DEFAULTS_BY_LOCALE[locale]
