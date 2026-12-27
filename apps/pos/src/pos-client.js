// The counter screen in the browser (served at /assets/pos.js). Plain JavaScript, no build step, no framework.
// - search by name/SKU; a barcode from a keyboard-wedge scanner (fast keys + Enter) or the camera (BarcodeDetector)
//   adds the product at once
// - cart with line and order discounts; totals with the shop's VAT and cash rounding (cart.js, the server's rules)
// - customer by phone; split payments (cash with change, card, bKash with TrxID, due for a named customer)
// - hold/resume, receipts (print 80 mm, email, SMS), returns, register open/close with X/Z, daily report
// - offline: every sale goes into an IndexedDB queue first, keyed by its client key, and is sent until ShopNex has it.
//   A replay of a key ShopNex already has is answered with the same sale, so nothing is sold twice.
import { cartTotals, newSaleKey, previewPayment } from '/assets/cart.js'

const config = JSON.parse(document.getElementById('pos-config').textContent)
const t = config.texts
const $ = (id) => document.getElementById(id)
const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
const fmt = new Intl.NumberFormat(config.language === 'bn' ? 'bn-BD' : 'en-BD', { style: 'currency', currency: config.currency })
const money = (cents) => fmt.format((cents || 0) / 100)
const toCents = (v) => {
  const n = Number(String(v ?? '').replace(/[^\d.]/g, ''))
  return Number.isFinite(n) ? Math.round(n * 100) : 0
}

// --- the app bridge (window.shopnex, set by /shopnex/app.js) ---
const bridge = () =>
  new Promise((resolve) => {
    const check = () => (window.shopnex ? resolve(window.shopnex) : setTimeout(check, 30))
    check()
  })
class NetworkError extends Error {}
class ApiError extends Error {
  constructor(status, message, code) {
    super(message)
    this.status = status
    this.code = code
  }
}
async function api(path, options = {}) {
  const b = await bridge()
  let res
  try {
    res = await b.authenticatedFetch(path, {
      ...options,
      headers: { 'content-type': 'application/json', ...(options.headers || {}) },
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    })
  } catch (error) {
    throw new NetworkError(String(error))
  }
  if (res.status >= 500 && res.status !== 502) throw new NetworkError(`HTTP ${res.status}`)
  const type = res.headers.get('content-type') || ''
  const data = type.includes('json') ? await res.json().catch(() => ({})) : await res.text()
  if (!res.ok) throw new ApiError(res.status, data?.error || `HTTP ${res.status}`, data?.code)
  return data
}
function toast(message, isError) {
  window.shopnex?.toast?.(message, { isError: !!isError })
  const el = document.createElement('div')
  el.className = 'toast'
  el.textContent = message
  document.body.append(el)
  setTimeout(() => el.remove(), 2600)
}

// --- IndexedDB: the offline queue and a cache of what was seen (state, products) ---
const DB_NAME = 'shopnex-pos'
let dbPromise
function idb() {
  dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1)
    req.onupgradeneeded = () => {
      req.result.createObjectStore('queue', { keyPath: 'key' })
      req.result.createObjectStore('cache')
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
  return dbPromise
}
async function tx(store, mode, fn) {
  const db = await idb()
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(store, mode)
    const result = fn(transaction.objectStore(store))
    transaction.oncomplete = () => resolve(result?.result ?? result)
    transaction.onerror = () => reject(transaction.error)
  })
}
const queue = {
  put: (item) => tx('queue', 'readwrite', (s) => s.put(item)),
  remove: (key) => tx('queue', 'readwrite', (s) => s.delete(key)),
  all: async () => ((await tx('queue', 'readonly', (s) => s.getAll())) || []).filter((i) => i.shop === config.shopKey),
}
const cache = {
  get: (k) => tx('cache', 'readonly', (s) => s.get(`${config.shopKey}:${k}`)),
  set: (k, v) => tx('cache', 'readwrite', (s) => s.put(v, `${config.shopKey}:${k}`)),
}

// --- safe storage (third-party iframe policies can throw SecurityError) ---
function readStore(key) {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}
function writeStore(key, value) {
  try {
    localStorage.setItem(key, value)
  } catch {}
}

// --- state ---
const state = {
  settings: { taxRatePercent: 0, taxIncluded: true, roundingStepCents: 0, smsEnabled: false, askFloat: true },
  registers: [],
  sessions: [],
  held: [],
  registerId: readStore(`pos-register:${config.shopKey}`) || null,
  online: navigator.onLine,
  products: new Map(),
  cart: emptyCart(),
  manager: config.manager,
}
function emptyCart() {
  return { lines: [], orderDiscountCents: 0, customer: null }
}
const register = () => state.registers.find((r) => r.id === state.registerId) || null
const session = () => state.sessions.find((s) => s.registerId === state.registerId && !s.closedAt) || null
const tax = () => (state.settings.taxRatePercent > 0 ? { ratePercent: state.settings.taxRatePercent, included: state.settings.taxIncluded } : null)
const totals = () =>
  cartTotals(state.cart.lines, { orderDiscountCents: state.cart.orderDiscountCents, tax: tax(), roundingStepCents: state.settings.roundingStepCents })
const saveCart = () => writeStore(`pos-cart:${config.shopKey}`, JSON.stringify(state.cart))

async function loadState() {
  try {
    const s = await api('/api/state')
    Object.assign(state, { settings: s.settings, registers: s.registers, sessions: s.sessions, held: s.held, manager: s.manager })
    await cache.set('state', s)
    setOnline(true)
  } catch (error) {
    if (!(error instanceof NetworkError)) throw error
    const s = await cache.get('state')
    if (s) Object.assign(state, { settings: s.settings, registers: s.registers, sessions: s.sessions, held: s.held })
    setOnline(false)
  }
  if (!register()) state.registerId = state.registers.find((r) => r.active)?.id ?? null
  renderBar()
  renderCart()
}

function setOnline(online) {
  state.online = online
  $('offline-banner').hidden = online
}

// --- top bar ---
async function renderBar() {
  const chip = $('register-chip')
  const r = register()
  const open = !!session()
  chip.textContent = r ? `${r.name} · ${open ? '●' : '○'}` : t.register
  chip.className = `chip ${open ? 'open' : 'closed'}`
  $('held-count').textContent = state.held.length ? String(state.held.length) : ''
  const pending = await queue.all().then(
    (items) => items.length,
    () => 0,
  )
  const sync = $('sync-chip')
  sync.hidden = pending === 0
  sync.textContent = `${pending} ${t.queued}`
}

// --- catalog search and scanning ---
let searchTimer
let searchSeq = 0
async function search(q, { scan = false } = {}) {
  const seq = ++searchSeq
  let results
  try {
    results = await api(`/api/products?q=${encodeURIComponent(q)}`)
    setOnline(true)
    for (const p of results) state.products.set(p.variantId, p)
    cache.set('products', [...state.products.values()].slice(-2000)).catch(() => {})
  } catch (error) {
    if (!(error instanceof NetworkError)) return toast(error.message, true)
    setOnline(false)
    if (!state.products.size) for (const p of (await cache.get('products')) || []) state.products.set(p.variantId, p)
    const needle = q.toLowerCase()
    results = [...state.products.values()].filter(
      (p) => !needle || p.barcode === q || p.sku?.toLowerCase() === needle || `${p.title} ${p.variantTitle ?? ''} ${p.sku ?? ''}`.toLowerCase().includes(needle),
    )
  }
  if (seq !== searchSeq) return
  if (scan) {
    const exact = results.filter((p) => p.barcode === q || p.sku === q)
    if (exact.length === 1) {
      addToCart(exact[0])
      $('search').value = ''
      beep()
      return renderResults([])
    }
  }
  renderResults(results)
}
function renderResults(results) {
  const grid = $('results')
  if (!results.length) {
    grid.innerHTML = `<div class="hint">${esc($('search').value ? '—' : t.empty)}</div>`
    return
  }
  grid.innerHTML = results
    .slice(0, 60)
    .map((p) => {
      const out = p.inventoryQuantity != null && p.inventoryQuantity <= 0 && p.inventoryPolicy !== 'continue'
      const stock = p.inventoryQuantity == null ? '' : out ? t.outOfStock : `${p.inventoryQuantity} ${t.inStock}`
      return `<button type="button" class="tile${out ? ' out' : ''}" data-variant="${esc(p.variantId)}">
        <span class="t">${esc(p.title)}</span>${p.variantTitle ? `<span class="v">${esc(p.variantTitle)}</span>` : ''}
        <span class="p">${money(p.priceCents)}</span><span class="s">${esc(stock)}${p.sku ? ` · ${esc(p.sku)}` : ''}</span></button>`
    })
    .join('')
}
$('results').addEventListener('click', (e) => {
  const tile = e.target.closest('[data-variant]')
  if (tile) addToCart(state.products.get(tile.dataset.variant))
})
$('search').addEventListener('input', (e) => {
  clearTimeout(searchTimer)
  searchTimer = setTimeout(() => search(e.target.value.trim()), 220)
})
$('search').addEventListener('keydown', (e) => {
  if (e.key !== 'Enter') return
  e.preventDefault()
  clearTimeout(searchTimer)
  const q = e.target.value.trim()
  if (q) search(q, { scan: true })
})

// A keyboard-wedge scanner types fast and ends with Enter; caught anywhere outside a text field
let wedge = ''
let wedgeAt = 0
document.addEventListener('keydown', (e) => {
  const el = document.activeElement
  if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT')) return
  if ($('sheet').open) return
  const now = performance.now()
  if (now - wedgeAt > 60) wedge = ''
  wedgeAt = now
  if (e.key === 'Enter' && wedge.length >= 4) {
    const code = wedge
    wedge = ''
    $('search').value = code
    search(code, { scan: true })
  } else if (e.key.length === 1) wedge += e.key
})

// Camera scanning where the browser has BarcodeDetector (Chrome on Android, Edge, Safari 17+ with the flag)
let scanStream = null
$('scan-btn').addEventListener('click', async () => {
  if (scanStream) return stopScan()
  if (!('BarcodeDetector' in window)) {
    toast('Camera scanning is not supported in this browser: use a USB/Bluetooth scanner or type the code', true)
    return $('search').focus()
  }
  try {
    scanStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } })
  } catch {
    return toast('Allow camera access to scan', true)
  }
  const video = $('scan-video')
  video.srcObject = scanStream
  video.hidden = false
  await video.play().catch(() => {})
  const detector = new window.BarcodeDetector({ formats: ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39', 'qr_code'] })
  let last = ''
  const loop = async () => {
    if (!scanStream) return
    try {
      const [code] = await detector.detect(video)
      if (code?.rawValue && code.rawValue !== last) {
        last = code.rawValue
        $('search').value = code.rawValue
        await search(code.rawValue, { scan: true })
        setTimeout(() => (last = ''), 1500)
      }
    } catch {}
    setTimeout(loop, 250)
  }
  loop()
})
function stopScan() {
  scanStream?.getTracks().forEach((track) => track.stop())
  scanStream = null
  $('scan-video').hidden = true
}
function beep() {
  try {
    const ctx = new AudioContext()
    const o = ctx.createOscillator()
    o.frequency.value = 1200
    o.connect(ctx.destination)
    o.start()
    o.stop(ctx.currentTime + 0.07)
  } catch {}
}

// --- cart ---
function addToCart(p) {
  if (!p) return
  const line = state.cart.lines.find((l) => l.variantId === p.variantId)
  if (line) line.quantity += 1
  else
    state.cart.lines.push({
      variantId: p.variantId,
      title: p.title,
      variantTitle: p.variantTitle,
      sku: p.sku,
      unitPriceCents: p.priceCents,
      quantity: 1,
      discountCents: 0,
    })
  renderCart()
}
function renderCart() {
  saveCart()
  const lines = state.cart.lines
  const tot = totals()
  $('lines').innerHTML = lines.length
    ? lines
        .map(
          (l, i) => `<li class="line" data-i="${i}">
      <div><div class="t">${esc(l.title)}</div>${l.variantTitle ? `<div class="v">${esc(l.variantTitle)}</div>` : ''}</div>
      <div class="amt">${money(l.unitPriceCents * l.quantity - Math.min(l.discountCents, l.unitPriceCents * l.quantity))}${l.discountCents ? `<small>−${money(l.discountCents)}</small>` : ''}</div>
      <div class="qty"><button type="button" data-act="dec" aria-label="−">−</button>
        <input type="number" inputmode="numeric" min="0" value="${l.quantity}" data-act="qty" aria-label="${esc(t.qty)}">
        <button type="button" data-act="inc" aria-label="+">+</button>
        <button type="button" class="ghost disc" data-act="disc">${esc(t.lineDiscount)}</button></div></li>`,
        )
        .join('')
    : `<li class="empty">${esc(t.empty)}</li>`
  const rows = [
    [t.subtotal, money(tot.subtotalCents)],
    tot.lineDiscountTotalCents ? [t.lineDiscount, `−${money(tot.lineDiscountTotalCents)}`] : null,
    [`<button type="button" id="order-disc">${esc(t.orderDiscount)}</button>`, tot.orderDiscountCents ? `−${money(tot.orderDiscountCents)}` : '—'],
    tot.taxCents ? [tot.taxesIncluded ? t.vatIncluded : t.vat, money(tot.taxCents)] : null,
    tot.roundingCents ? [t.rounding, `−${money(tot.roundingCents)}`] : null,
  ].filter(Boolean)
  $('totals').innerHTML =
    rows.map(([k, v]) => `<div><span>${k.startsWith('<button') ? k : esc(k)}</span><span>${esc(v)}</span></div>`).join('') +
    `<div class="grand"><span>${esc(t.total)}</span><span>${money(tot.totalCents)}</span></div>`
  $('order-disc').onclick = () => askDiscount(null)
  $('pay-btn').disabled = !lines.length
  $('pay-btn').textContent = `${t.pay} ${lines.length ? money(tot.totalCents) : ''}`
  const count = lines.reduce((s, l) => s + l.quantity, 0)
  $('cart-toggle').innerHTML = `<span>${esc(t.cart)} · ${count}</span><span>${money(tot.totalCents)}</span>`
  renderCustomer()
}
$('lines').addEventListener('click', (e) => {
  const act = e.target.dataset.act
  const i = Number(e.target.closest('[data-i]')?.dataset.i)
  const line = state.cart.lines[i]
  if (!line) return
  if (act === 'inc') line.quantity++
  else if (act === 'dec') line.quantity--
  else if (act === 'disc') return askDiscount(i)
  else return
  if (line.quantity <= 0) state.cart.lines.splice(i, 1)
  renderCart()
})
$('lines').addEventListener('change', (e) => {
  if (e.target.dataset.act !== 'qty') return
  const i = Number(e.target.closest('[data-i]').dataset.i)
  const q = Math.max(0, Math.min(9999, Math.trunc(Number(e.target.value)) || 0))
  if (q === 0) state.cart.lines.splice(i, 1)
  else state.cart.lines[i].quantity = q
  renderCart()
})
function askDiscount(index) {
  const line = index == null ? null : state.cart.lines[index]
  const base = line ? line.unitPriceCents * line.quantity : totals().subtotalCents - totals().lineDiscountTotalCents
  openSheet(`<h2>${esc(line ? `${t.lineDiscount}: ${line.title}` : t.orderDiscount)}</h2>
    <div class="row"><label>৳ / ${esc(config.currency)}<input id="d-amount" inputmode="decimal" value="${((line ? line.discountCents : state.cart.orderDiscountCents) / 100) || ''}"></label>
    <label>%<input id="d-pct" inputmode="decimal" placeholder="10"></label></div>
    <div class="row"><button class="ghost" type="button" data-close>✕</button><button class="primary" id="d-ok" type="button">OK</button></div>`)
  $('d-pct').oninput = (e) => ($('d-amount').value = ((Math.round((base * Number(e.target.value || 0)) / 100) / 100) || '').toString())
  $('d-ok').onclick = () => {
    const cents = Math.min(toCents($('d-amount').value), base)
    if (line) line.discountCents = cents
    else state.cart.orderDiscountCents = cents
    closeSheet()
    renderCart()
  }
}
$('clear-btn').onclick = async () => {
  if (state.cart.lines.length && !(await askConfirm(`${t.clear}?`, t.clear))) return
  state.cart = emptyCart()
  renderCart()
}
$('cart-toggle').onclick = () => $('cart').classList.toggle('show')

// --- customer ---
let customerTimer
function renderCustomer() {
  const c = state.cart.customer
  const box = $('customer')
  if (c) {
    box.innerHTML = `<div class="who">${esc(c.name || c.phone)}<small>${esc(c.phone || '')}</small></div><button type="button" class="ghost" id="cust-x">✕</button>`
    $('cust-x').onclick = () => {
      state.cart.customer = null
      renderCart()
    }
    return
  }
  if (box.querySelector('#cust-q')) return
  box.innerHTML = `<input id="cust-q" type="tel" inputmode="tel" autocomplete="off" placeholder="${esc(t.customer)}: ${esc(t.phone)}"><div class="suggest" id="cust-s"></div>`
  $('cust-q').oninput = (e) => {
    clearTimeout(customerTimer)
    customerTimer = setTimeout(() => findCustomers(e.target.value.trim()), 300)
  }
}
async function findCustomers(q) {
  const box = $('cust-s')
  if (!box) return
  if (q.length < 3) return (box.innerHTML = '')
  let found = []
  try {
    found = await api(`/api/customers?q=${encodeURIComponent(q)}`)
  } catch {}
  const phone = /^(\+?880|0)?1[3-9]\d{8}$/.test(q.replace(/[\s-]/g, ''))
  box.innerHTML =
    found.map((c, i) => `<button type="button" data-c="${i}">${esc(c.name || '—')} · ${esc(c.phone || '')}</button>`).join('') +
    (phone && !found.some((c) => c.phone && c.phone.endsWith(q.slice(-10))) ? `<button type="button" data-new>+ ${esc(t.newCustomer)}</button>` : '')
  box.onclick = async (e) => {
    const pick = e.target.closest('[data-c]')
    if (pick) {
      const c = found[Number(pick.dataset.c)]
      state.cart.customer = { id: c.id, name: c.name, phone: c.phone }
      return renderCart()
    }
    if (e.target.closest('[data-new]')) {
      const name = await askPrompt(t.newCustomer, [{ name: 'name', label: t.name, value: '', maxlength: 200 }])
      if (name === null) return
      state.cart.customer = { phone: q.replace(/[\s-]/g, ''), name: name.trim() || null }
      renderCart()
    }
  }
}

// --- payment ---
function openPay() {
  if (!state.cart.lines.length) return
  if (!session() && state.online) return openRegisterSheet(t.noRegister)
  const total = totals().totalCents
  const tenders = []
  let method = 'cash'
  const named = !!state.cart.customer
  const draw = () => {
    const p = previewPayment(total, tenders, named)
    const remaining = Math.max(0, total - p.tenderedCents)
    const err = p.error === 'OVERPAID_NON_CASH' ? t.overpaidNonCash : p.error === 'UNDERPAID' ? (named ? t.notCovered : t.needCustomer) : ''
    const quick = [...new Set([remaining, Math.ceil(remaining / 10000) * 10000, Math.ceil(remaining / 50000) * 50000, Math.ceil(remaining / 100000) * 100000])].filter((v) => v > 0)
    openSheet(`<h2>${esc(t.pay)}</h2><div class="big">${money(total)}</div>
      <div class="methods">${['cash', 'card', 'bkash', 'due']
        .map((m) => `<button type="button" data-m="${m}" class="${m === method ? 'on' : ''}" ${m === 'due' && !named ? 'disabled title="' + esc(t.needCustomer) + '"' : ''}>${esc(t[m])}</button>`)
        .join('')}</div>
      ${method === 'due' ? '' : `<div class="row"><label>${esc(t[method])}<input id="p-amount" inputmode="decimal" value="${remaining ? remaining / 100 : ''}"></label>
      ${method !== 'cash' ? `<label>${esc(t.reference)}<input id="p-ref" autocomplete="off" maxlength="100"></label>` : ''}</div>
      ${method === 'cash' ? `<div class="quick">${quick.map((v) => `<button type="button" data-q="${v}">${money(v)}</button>`).join('')}</div>` : ''}
      <button class="ghost" type="button" id="p-add">+ ${esc(t[method])}</button>`}
      <div class="tenders">${tenders.map((x, i) => `<div class="tender"><span>${esc(t[x.method])}${x.reference ? ` · ${esc(x.reference)}` : ''}</span><span>${money(x.amountCents)} <button type="button" data-rm="${i}" aria-label="remove">✕</button></span></div>`).join('')}</div>
      <div class="summary"><div><span>${esc(t.tendered)}</span><span>${money(p.tenderedCents)}</span></div>
        ${p.changeCents ? `<div class="change"><span>${esc(t.change)}</span><span>${money(p.changeCents)}</span></div>` : ''}
        ${p.dueCents ? `<div class="due"><span>${esc(named ? t.due : t.remaining)}</span><span>${money(p.dueCents)}</span></div>` : ''}</div>
      ${err && tenders.length ? `<div class="err">${esc(err)}</div>` : ''}
      <div class="row"><button class="ghost" type="button" data-close>✕</button>
      <button class="primary" style="flex:1" id="p-done" type="button">${esc(t.complete)}</button></div>`)
    const body = $('sheet-body')
    body.querySelectorAll('[data-m]').forEach((b) => (b.onclick = () => ((method = b.dataset.m), draw())))
    body.querySelectorAll('[data-q]').forEach((b) => (b.onclick = () => (($('p-amount').value = Number(b.dataset.q) / 100), add())))
    body.querySelectorAll('[data-rm]').forEach((b) => (b.onclick = () => (tenders.splice(Number(b.dataset.rm), 1), draw())))
    const add = () => {
      const amountCents = toCents($('p-amount')?.value)
      if (amountCents > 0) tenders.push({ method, amountCents, reference: $('p-ref')?.value.trim() || null })
      draw()
    }
    if ($('p-add')) $('p-add').onclick = add
    $('p-amount')?.addEventListener('keydown', (e) => e.key === 'Enter' && add())
    $('p-done').onclick = () => {
      // An amount typed but not added counts: the common case is one tender, typed and completed
      const typed = toCents($('p-amount')?.value)
      const all = [...tenders]
      if (!tenders.length && method !== 'due' && typed > 0) all.push({ method, amountCents: typed, reference: $('p-ref')?.value.trim() || null })
      if (method === 'due' && named) all.push({ method: 'due', amountCents: Math.max(0, total - previewPayment(total, all, true).tenderedCents) })
      const check = previewPayment(total, all, named)
      if (check.error) return toast(check.error === 'OVERPAID_NON_CASH' ? t.overpaidNonCash : named ? t.notCovered : t.needCustomer, true)
      completeSale(all, check)
    }
    $('p-amount')?.focus()
  }
  draw()
}
$('pay-btn').onclick = openPay

async function completeSale(tenders, preview) {
  const c = state.cart.customer
  const tot = totals()
  const item = {
    key: newSaleKey(),
    shop: config.shopKey,
    createdAt: Date.now(),
    payload: {
      registerId: state.registerId,
      sessionId: session()?.id ?? null,
      customerId: c?.id,
      phone: c && !c.id ? c.phone : undefined,
      name: c && !c.id ? c.name || undefined : undefined,
      items: state.cart.lines.map((l) => ({ variantId: l.variantId, quantity: l.quantity, discountCents: l.discountCents || undefined })),
      orderDiscountCents: state.cart.orderDiscountCents || undefined,
      tenders,
      soldAt: new Date().toISOString(),
    },
    // For a receipt printed before ShopNex has the sale
    local: { lines: state.cart.lines, totals: tot, tenders, changeCents: preview.changeCents, dueCents: preview.dueCents, customer: c },
  }
  item.payload.key = item.key
  // Into the queue first: if the answer is lost on the way, the replay of this key is the same sale
  await queue.put(item)
  $('p-done').disabled = true
  try {
    const res = await api('/api/sales', { method: 'POST', body: item.payload })
    await queue.remove(item.key)
    setOnline(true)
    finishSale({ ...res, key: item.key })
  } catch (error) {
    if (error instanceof NetworkError) {
      setOnline(false)
      finishSale({ queued: true, key: item.key, changeCents: preview.changeCents, dueCents: preview.dueCents, local: item.local })
    } else {
      // ShopNex refused it (out of stock, a price changed…): nothing was sold, the cart stays
      await queue.remove(item.key)
      toast(error.message, true)
      $('p-done').disabled = false
    }
  }
  renderBar()
}

function finishSale(result) {
  state.cart = emptyCart()
  renderCart()
  $('cart').classList.remove('show')
  const orderId = result.order?.id
  openSheet(`<h2>${esc(t.saleDone)}${result.order?.orderNumber ? ` · #${result.order.orderNumber}` : ''}</h2>
    ${result.changeCents ? `<div class="summary"><div class="change"><span>${esc(t.change)}</span><span>${money(result.changeCents)}</span></div></div>` : ''}
    ${result.dueCents ? `<div class="summary"><div class="due"><span>${esc(t.due)}</span><span>${money(result.dueCents)}</span></div></div>` : ''}
    ${result.queued ? `<div class="err">${esc(t.offline)}</div>` : ''}
    ${result.stockConflict ? `<div class="err">${esc(t.stockConflict)}</div>` : ''}
    <div class="row"><button class="ghost" type="button" id="r-print">${esc(t.print)}</button>
    ${orderId ? `<button class="ghost" type="button" id="r-email">${esc(t.emailReceipt)}</button>` : ''}
    ${orderId && state.settings.smsEnabled ? `<button class="ghost" type="button" id="r-sms">${esc(t.smsReceipt)}</button>` : ''}</div>
    <button class="primary" type="button" data-close>${esc(t.newSale)}</button>`)
  $('r-print').onclick = () => (orderId ? printReceipt(orderId) : printLocal(result.local))
  if ($('r-email')) $('r-email').onclick = () => sendReceipt(orderId, 'email')
  if ($('r-sms')) $('r-sms').onclick = () => sendReceipt(orderId, 'sms')
  if (window.self === window.top) $('search').focus()
}

function openPrintPopup() {
  // Inside a sandboxed iframe without allow-modals, frame.contentWindow.print() is ignored;
  // opening a popup synchronously on user click escapes the sandbox via allow-popups-to-escape-sandbox.
  if (window.self === window.top) return null
  try {
    return window.open('', '_blank', 'width=420,height=680')
  } catch {
    return null
  }
}
function writeAndPrintPopup(popup, html) {
  const doc = popup.document
  doc.open()
  doc.write(html)
  doc.close()
  popup.opener = null
  popup.focus()
  setTimeout(() => {
    try {
      popup.print()
    } catch {}
  }, 100)
}
async function printReceipt(orderId, reprint) {
  const popup = openPrintPopup()
  try {
    const html = await api(`/api/receipt/${orderId}${reprint ? '?reprint=1' : ''}`)
    printHtml(html, popup)
  } catch (error) {
    if (popup && !popup.closed) popup.close()
    toast(error.message, true)
  }
}
function printHtml(html, popup = openPrintPopup()) {
  if (popup && !popup.closed) {
    try {
      return writeAndPrintPopup(popup, html)
    } catch {}
  }
  const frame = $('print-frame')
  frame.onload = () => {
    try {
      frame.contentWindow.focus()
      frame.contentWindow.print()
    } catch {
      toast(t.print, true)
    }
  }
  frame.srcdoc = html
}
// Offline: the receipt from what the counter knows (no order number yet)
function printLocal(local) {
  if (!local) return
  const rows = local.lines
    .map((l) => `<tr><td>${l.quantity} × ${esc(l.title)}${l.variantTitle ? ` – ${esc(l.variantTitle)}` : ''}</td><td style="text-align:right">${money(l.unitPriceCents * l.quantity - (l.discountCents || 0))}</td></tr>`)
    .join('')
  printHtml(`<!doctype html><html><head><meta charset="utf-8"><style>@page{size:80mm auto;margin:0}body{font:12px system-ui,"Noto Sans Bengali",sans-serif;width:72mm;margin:0 auto;padding:3mm 0}table{width:100%}h1{font-size:15px;text-align:center;margin:0}hr{border:0;border-top:1px dashed #000}</style></head><body>
    <h1>${esc(config.shopName)}</h1><div style="text-align:center">${new Date().toLocaleString()}</div><hr><table>${rows}</table><hr>
    <table><tr><td><b>${esc(t.total)}</b></td><td style="text-align:right"><b>${money(local.totals.totalCents)}</b></td></tr>
    ${local.tenders.filter((x) => x.method !== 'due').map((x) => `<tr><td>${esc(t[x.method])}</td><td style="text-align:right">${money(x.amountCents)}</td></tr>`).join('')}
    ${local.changeCents ? `<tr><td>${esc(t.change)}</td><td style="text-align:right">${money(local.changeCents)}</td></tr>` : ''}
    ${local.dueCents ? `<tr><td>${esc(t.due)}</td><td style="text-align:right">${money(local.dueCents)}</td></tr>` : ''}</table><hr>
    <div style="text-align:center">${esc(state.settings.receiptFooter || '')}</div></body></html>`)
}
async function sendReceipt(orderId, channel) {
  const to = await askPrompt(channel === 'email' ? t.emailReceipt : t.smsReceipt, [
    {
      name: 'to',
      label: channel === 'email' ? 'Email' : t.phone,
      type: channel === 'email' ? 'email' : 'tel',
      value: '',
      maxlength: 200,
    },
  ])
  if (to === null) return
  try {
    const res = await api(`/api/receipt/${orderId}/${channel}`, { method: 'POST', body: to.trim() ? { to: to.trim() } : {} })
    toast(res.message)
  } catch (error) {
    toast(error.message, true)
  }
}

// --- the offline queue: sent in order until ShopNex has each sale ---
let syncing = false
async function sync() {
  if (syncing) return
  syncing = true
  try {
    for (const item of (await queue.all()).sort((a, b) => a.createdAt - b.createdAt)) {
      if (item.failed) continue
      try {
        await api('/api/sales', { method: 'POST', body: { ...item.payload, offline: true } })
        await queue.remove(item.key)
        setOnline(true)
      } catch (error) {
        if (error instanceof NetworkError) {
          setOnline(false)
          break
        }
        if (error.status === 401) break
        // Refused for good (e.g. a product deleted): kept on the device, marked, for a manager to look at
        await queue.put({ ...item, failed: error.message })
        toast(`${t.queued}: ${error.message}`, true)
      }
    }
  } finally {
    syncing = false
    renderBar()
  }
}
window.addEventListener('online', () => {
  setOnline(true)
  sync()
})
window.addEventListener('offline', () => setOnline(false))
setInterval(sync, 30_000)
$('sync-chip').onclick = async () => {
  const items = await queue.all()
  openSheet(`<h2>${esc(t.queued)}</h2><div class="list">${items
    .map((i) => `<div><span>${new Date(i.createdAt).toLocaleString()} · ${money(i.local?.totals?.totalCents)}</span><span class="${i.failed ? 'err' : ''}">${esc(i.failed || '')}</span></div>`)
    .join('')}</div><div class="row"><button class="ghost" data-close type="button">✕</button><button class="primary" id="q-sync" type="button">${esc(t.syncNow)}</button></div>`)
  $('q-sync').onclick = async () => {
    for (const i of items.filter((x) => x.failed)) await queue.put({ ...i, failed: undefined })
    closeSheet()
    sync()
  }
}

// --- sheets ---
function openSheet(html) {
  $('sheet-body').innerHTML = html
  const sheet = $('sheet')
  if (!sheet.open) sheet.showModal()
}
function closeSheet() {
  $('sheet').close()
}
$('sheet').addEventListener('click', (e) => {
  if (e.target.closest('[data-close]') || e.target === $('sheet')) closeSheet()
})
// Secondary modal stacked above #sheet so confirm/prompt work inside sandboxed iframes without allow-modals
// and cancelling never discards the underlying sheet.
let activePromptFinish = null
function askDialog(html, onReady) {
  const dlg = $('prompt-sheet')
  const body = $('prompt-body')
  if (!dlg || !body) return Promise.resolve(null)
  if (activePromptFinish) activePromptFinish(null)
  return new Promise((resolve) => {
    let settled = false
    const finish = (value) => {
      if (settled) return
      settled = true
      if (activePromptFinish === finish) activePromptFinish = null
      dlg.removeEventListener('cancel', onCancel)
      dlg.removeEventListener('click', onClick)
      dlg.removeEventListener('close', onClose)
      if (dlg.open) dlg.close()
      resolve(value)
    }
    const onCancel = (e) => {
      e.preventDefault()
      finish(null)
    }
    const onClose = () => finish(null)
    const onClick = (e) => {
      if (e.target === dlg || e.target.closest('[data-cancel]')) finish(null)
    }
    activePromptFinish = finish
    body.innerHTML = html
    dlg.addEventListener('cancel', onCancel)
    dlg.addEventListener('click', onClick)
    dlg.addEventListener('close', onClose)
    onReady(body, finish)
    if (!dlg.open) dlg.showModal()
    body.querySelector('input, button[data-ok]')?.focus()
  })
}
function askConfirm(message, okLabel = 'OK') {
  return askDialog(
    `<h2>${esc(message)}</h2>
    <div class="row">
      <button class="ghost" type="button" data-cancel>✕</button>
      <button class="primary" type="button" data-ok>${esc(okLabel)}</button>
    </div>`,
    (body, finish) => {
      body.querySelector('[data-ok]').onclick = () => finish(true)
    },
  ).then((v) => v === true)
}
function askPrompt(title, fields) {
  const single = !Array.isArray(fields)
  const items = single ? [{ name: 'value', label: '', value: fields ?? '' }] : fields
  const inputs = items
    .map(
      (f, i) =>
        `<label>${esc(f.label || '')}<input name="${esc(f.name)}" type="${esc(f.type || 'text')}" value="${esc(f.value ?? '')}" maxlength="${f.maxlength || 200}" ${i === 0 ? 'autocomplete="off"' : ''}></label>`,
    )
    .join('')
  return askDialog(
    `<form method="dialog" class="prompt-form">
      <h2>${esc(title)}</h2>
      ${inputs}
      <div class="row">
        <button class="ghost" type="button" data-cancel>✕</button>
        <button class="primary" type="submit" data-ok>OK</button>
      </div>
    </form>`,
    (body, finish) => {
      const form = body.querySelector('form')
      form.onsubmit = (e) => {
        e.preventDefault()
        const out = {}
        for (const f of items) out[f.name] = form.elements[f.name]?.value ?? ''
        finish(items.length === 1 && single ? out.value : items.length === 1 ? out[items[0].name] : out)
      }
    },
  )
}

// --- registers: open with a float, X report, close with counted cash (Z) ---
function openRegisterSheet(note) {
  const s = session()
  const choices = state.registers
    .filter((r) => r.active)
    .map((r) => `<option value="${esc(r.id)}" ${r.id === state.registerId ? 'selected' : ''}>${esc(r.name)}${r.location ? ` · ${esc(r.location)}` : ''}</option>`)
    .join('')
  openSheet(`<h2>${esc(t.register)}</h2>${note ? `<div class="err">${esc(note)}</div>` : ''}
    <label>${esc(t.register)}<select id="reg-pick">${choices}</select></label>
    ${s
      ? `<div class="row"><button class="ghost" type="button" id="reg-x">${esc(t.xReport)}</button></div>
         <label>${esc(t.counted)}<input id="reg-counted" inputmode="decimal"></label>
         <button class="primary danger" type="button" id="reg-close">${esc(t.closeRegister)}</button>`
      : `${state.settings.askFloat ? `<label>${esc(t.float)}<input id="reg-float" inputmode="decimal" value="0"></label>` : ''}
         <button class="primary" type="button" id="reg-open">${esc(t.openRegister)}</button>`}
    <div id="reg-report"></div>`)
  $('reg-pick').onchange = (e) => {
    state.registerId = e.target.value
    writeStore(`pos-register:${config.shopKey}`, state.registerId)
    renderBar()
    openRegisterSheet()
  }
  if ($('reg-open'))
    $('reg-open').onclick = async () => {
      try {
        const opened = await api('/api/sessions', { method: 'POST', body: { registerId: $('reg-pick').value, openingFloatCents: toCents($('reg-float')?.value) } })
        state.registerId = opened.registerId
        writeStore(`pos-register:${config.shopKey}`, state.registerId)
        await loadState()
        closeSheet()
      } catch (error) {
        toast(error.message, true)
      }
    }
  if ($('reg-x')) $('reg-x').onclick = async () => ($('reg-report').innerHTML = reportTable(await api(`/api/sessions/${s.id}/x`)))
  if ($('reg-close'))
    $('reg-close').onclick = async () => {
      if (!$('reg-counted').value.trim()) return toast(t.counted, true)
      try {
        const { session: closed, report } = await api(`/api/sessions/${s.id}/close`, { method: 'POST', body: { countedCashCents: toCents($('reg-counted').value) } })
        await loadState()
        openSheet(`<h2>Z #${closed.zNumber}</h2>${reportTable(report)}<button class="ghost" type="button" id="z-print">${esc(t.print)}</button><button class="primary" data-close type="button">OK</button>`)
        $('z-print').onclick = () => printHtml(`<!doctype html><html><head><meta charset="utf-8"><style>@page{size:80mm auto;margin:0}body{font:12px system-ui,sans-serif;width:72mm;margin:0 auto}table{width:100%;border-collapse:collapse}td{padding:2px 0}td+td{text-align:right}</style></head><body><h3>${esc(config.shopName)} · Z #${closed.zNumber}</h3>${reportTable(report)}</body></html>`)
      } catch (error) {
        toast(error.message, true)
      }
    }
}
function reportTable(r) {
  const row = (k, v) => `<tr><td>${esc(k)}</td><td>${esc(v)}</td></tr>`
  return `<table class="report">
    ${row(t.float, money(r.openingFloatCents))}${row(`${t.sales} (${r.sales})`, money(r.grossSalesCents))}
    ${row(t.discount, money(r.discountCents))}${row(t.vat, money(r.taxCents))}${row(`${t.refunds} (${r.returns})`, `−${money(r.refundsCents)}`)}
    ${Object.entries(r.byMethod).map(([m, v]) => row(t[m] || m, money(v))).join('')}
    ${row(t.due, money(r.dueCents))}${row(t.expected, money(r.expectedCashCents))}
    ${r.countedCashCents != null ? row(t.counted, money(r.countedCashCents)) + row(t.overShort, money(r.overShortCents)) : ''}</table>`
}
$('register-chip').onclick = () => openRegisterSheet()

// --- held carts ---
$('hold-btn').onclick = async () => {
  if (!state.cart.lines.length) return
  const label = await askPrompt(t.hold, [
    { name: 'label', label: t.hold, value: state.cart.customer?.name || '', maxlength: 60 },
  ])
  if (label === null) return
  try {
    await api('/api/hold', { method: 'POST', body: { registerId: state.registerId, label, cart: state.cart } })
    state.cart = emptyCart()
    renderCart()
    await loadState()
  } catch (error) {
    toast(error.message, true)
  }
}
async function openHeld() {
  try {
    state.held = await api('/api/held')
  } catch {}
  openSheet(`<h2>${esc(t.held)}</h2><div class="list">${state.held
    .map((h) => `<button type="button" data-h="${esc(h.id)}"><span>${esc(h.label)} · ${h.cart.lines.length}</span><span>${esc(t.resume)}</span></button>`)
    .join('') || '—'}</div><button class="ghost" data-close type="button">✕</button>`)
  $('sheet-body').querySelectorAll('[data-h]').forEach(
    (b) =>
      (b.onclick = async () => {
        if (state.cart.lines.length && !(await askConfirm(`${t.clear}?`, t.resume))) return
        try {
          const held = await api(`/api/held/${b.dataset.h}/resume`, { method: 'POST', body: {} })
          state.cart = { ...emptyCart(), ...held.cart }
          renderCart()
          closeSheet()
          loadState()
        } catch (error) {
          toast(error.message, true)
        }
      }),
  )
}

// --- returns ---
async function openReturns() {
  let sales = []
  try {
    sales = (await api('/api/sales')).filter((s) => s.kind === 'sale')
  } catch (error) {
    return toast(error.message, true)
  }
  openSheet(`<h2>${esc(t.returns)}</h2><input id="ret-q" inputmode="numeric" placeholder="#"><div class="list" id="ret-list"></div><button class="ghost" data-close type="button">✕</button>`)
  const draw = (q) =>
    ($('ret-list').innerHTML = sales
      .filter((s) => !q || String(s.orderNumber).includes(q))
      .slice(0, 30)
      .map((s) => `<button type="button" data-o="${esc(s.orderId)}"><span>#${s.orderNumber} · ${new Date(s.createdAt).toLocaleString()}</span><span>${money(s.totalCents)}</span></button>`)
      .join(''))
  draw('')
  $('ret-q').oninput = (e) => draw(e.target.value.trim())
  $('ret-list').onclick = (e) => {
    const b = e.target.closest('[data-o]')
    if (b) openReturn(b.dataset.o)
  }
}
async function openReturn(orderId) {
  let order
  try {
    order = await api(`/api/orders/${orderId}`)
  } catch (error) {
    return toast(error.message, true)
  }
  const qty = {}
  openSheet(`<h2>${esc(t.returnItems)} · #${order.orderNumber}</h2>
    <div class="list">${order.items
      .map((i) => {
        const left = i.quantity - (i.refundedQuantity || 0)
        return `<div><span>${esc(i.title)}${i.variantTitle ? ` – ${esc(i.variantTitle)}` : ''} (${left})</span>
        <input type="number" min="0" max="${left}" value="0" data-item="${esc(i.id)}" style="width:80px" ${left ? '' : 'disabled'}></div>`
      })
      .join('')}</div>
    <label><span><input type="checkbox" id="ret-restock" checked style="min-height:auto"> ${esc(t.restock)}</span></label>
    <label>${esc(t.refundTo)}<select id="ret-method"><option value="cash">${esc(t.cash)}</option><option value="bkash">${esc(t.bkash)}</option><option value="card">${esc(t.card)}</option></select></label>
    <label>${esc(t.reference)}<input id="ret-ref" maxlength="100"></label>
    <div class="row"><button class="ghost" data-close type="button">✕</button><button class="primary" id="ret-go" type="button">${esc(t.returnItems)}</button></div>`)
  $('ret-go').onclick = async () => {
    $('sheet-body').querySelectorAll('[data-item]').forEach((el) => (qty[el.dataset.item] = Math.trunc(Number(el.value)) || 0))
    const restock = $('ret-restock').checked
    const lines = Object.entries(qty)
      .filter(([, q]) => q > 0)
      .map(([orderItemId, quantity]) => ({ orderItemId, quantity, restock }))
    if (!lines.length) return toast(t.returnItems, true)
    $('ret-go').disabled = true
    try {
      const res = await api('/api/returns', {
        method: 'POST',
        body: { key: newSaleKey(), orderId, registerId: state.registerId, sessionId: session()?.id ?? null, lines, method: $('ret-method').value, reference: $('ret-ref').value.trim() || undefined },
      })
      closeSheet()
      toast(`${t.refunds}: ${money(res.refundedCents ?? res.sale?.totalCents)}`)
    } catch (error) {
      toast(error.message, true)
      $('ret-go').disabled = false
    }
  }
}

// --- reports: daily POS sales and recent Z reports ---
async function openReports() {
  try {
    const [days, sessions] = await Promise.all([api(`/api/reports/daily?days=7&tz=${-new Date().getTimezoneOffset()}`), api('/api/sessions')])
    openSheet(`<h2>${esc(t.reports)}</h2>
      <table class="report"><tr><th></th><th>${esc(t.orders)}</th><th>${esc(t.sales)}</th><th>${esc(t.refunds)}</th></tr>
      ${days.map((d) => `<tr><td>${esc(d.day)}</td><td>${d.orders}</td><td>${money(d.totalCents)}</td><td>${money(d.refundedCents)}</td></tr>`).join('') || '<tr><td colspan="4">—</td></tr>'}</table>
      <div class="list">${sessions
        .filter((s) => s.zReport)
        .slice(0, 10)
        .map((s) => `<div><span>Z #${s.zNumber} · ${new Date(s.closedAt).toLocaleString()}</span><span>${money(s.zReport.netSalesCents)} · ${esc(t.overShort)} ${money(s.zReport.overShortCents)}</span></div>`)
        .join('')}</div><button class="ghost" data-close type="button">✕</button>`)
  } catch (error) {
    toast(error.message, true)
  }
}

// --- settings (owners and admins) ---
function openSettings() {
  const s = state.settings
  const rounding = [0, 100, 500, 1000].map((v) => `<option value="${v}" ${v === s.roundingStepCents ? 'selected' : ''}>${v ? money(v) : '—'}</option>`).join('')
  openSheet(`<h2>${esc(t.settings)}</h2>
    <label>Receipt header<textarea id="s-header" maxlength="500">${esc(s.receiptHeader)}</textarea></label>
    <label>Receipt footer<textarea id="s-footer" maxlength="500">${esc(s.receiptFooter)}</textarea></label>
    <div class="row"><label>VAT %<input id="s-rate" inputmode="decimal" value="${s.taxRatePercent}"></label>
    <label>VAT<select id="s-incl"><option value="true" ${s.taxIncluded ? 'selected' : ''}>Included in prices</option><option value="false" ${s.taxIncluded ? '' : 'selected'}>Added on top</option></select></label></div>
    <div class="row"><label>VAT/BIN no.<input id="s-taxno" maxlength="60" value="${esc(s.taxNumber)}"></label>
    <label>Cash rounding<select id="s-round">${rounding}</select></label></div>
    <div class="row"><label>Language<select id="s-lang"><option value="en" ${s.language === 'en' ? 'selected' : ''}>English</option><option value="bn" ${s.language === 'bn' ? 'selected' : ''}>বাংলা</option></select></label>
    <label>Cash float<select id="s-float"><option value="true" ${s.askFloat ? 'selected' : ''}>Ask when opening</option><option value="false" ${s.askFloat ? '' : 'selected'}>Don't ask</option></select></label></div>
    <label>SMS gateway (https, optional)<input id="s-sms" placeholder="${s.smsEnabled ? '•••• set — type to replace' : 'https://…'}"></label>
    <h2>${esc(t.register)}</h2><div class="list">${state.registers
      .map((r) => `<div><span>${esc(r.name)}${r.location ? ` · ${esc(r.location)}` : ''}${r.active ? '' : ' (off)'}</span><button type="button" class="ghost" data-r="${esc(r.id)}">✎</button></div>`)
      .join('')}</div><button class="ghost" type="button" id="s-addreg">+ ${esc(t.register)}</button>
    <div class="row"><button class="ghost" data-close type="button">✕</button><button class="primary" id="s-save" type="button">OK</button></div>`)
  $('s-save').onclick = async () => {
    const body = {
      receiptHeader: $('s-header').value,
      receiptFooter: $('s-footer').value,
      taxRatePercent: Number($('s-rate').value || 0),
      taxIncluded: $('s-incl').value === 'true',
      taxNumber: $('s-taxno').value,
      roundingStepCents: Number($('s-round').value),
      language: $('s-lang').value,
      askFloat: $('s-float').value === 'true',
    }
    if ($('s-sms').value.trim()) body.smsWebhookUrl = $('s-sms').value.trim()
    try {
      await api('/api/settings', { method: 'POST', body })
      if (body.language !== config.language) return location.reload()
      await loadState()
      closeSheet()
      toast('✓')
    } catch (error) {
      toast(error.message, true)
    }
  }
  const editRegister = async (r) => {
    const values = await askPrompt(t.register, [
      { name: 'name', label: t.register, value: r?.name || '', maxlength: 60 },
      { name: 'location', label: 'Location', value: r?.location || '', maxlength: 120 },
    ])
    if (!values) return
    const name = values.name.trim()
    if (!name) return
    const location_ = values.location.trim()
    try {
      await api('/api/registers', { method: 'POST', body: { id: r?.id, name, location: location_, active: true } })
      await loadState()
      openSettings()
    } catch (error) {
      toast(error.message, true)
    }
  }
  $('s-addreg').onclick = () => editRegister(null)
  $('sheet-body').querySelectorAll('[data-r]').forEach((b) => (b.onclick = () => editRegister(state.registers.find((r) => r.id === b.dataset.r))))
}

document.querySelectorAll('[data-open]').forEach((b) => {
  b.onclick = () => ({ held: openHeld, returns: openReturns, reports: openReports, settings: openSettings })[b.dataset.open]()
})

// --- start ---
try {
  const saved = JSON.parse(readStore(`pos-cart:${config.shopKey}`) || 'null')
  if (saved?.lines) state.cart = { ...emptyCart(), ...saved }
} catch {}
renderCart()
renderResults([])
loadState().then(() => {
  search('')
  sync()
})
if (window.self === window.top) $('search').focus()
