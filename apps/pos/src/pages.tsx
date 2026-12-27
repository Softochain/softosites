// The pages: the counter screen (a shell the browser script fills in, so it keeps working offline once loaded) and the
// page shown when the plan or the staff member's permissions do not include POS.
import { raw } from 'hono/html'
import type { Texts } from './i18n'

export type PosConfig = {
  language: 'en' | 'bn'
  texts: Texts
  currency: string
  shopName: string
  cashier: string
  manager: boolean
  /** Scopes the device's offline queue to this shop */
  shopKey: string
}

/** JSON safe to put inside a <script> element */
const scriptJson = (value: unknown) => JSON.stringify(value).replace(/</g, '\\u003c').replace(/\u2028|\u2029/g, '')

function Shell({ title, language, children, head }: { title: string; language: string; children: unknown; head?: unknown }) {
  return (
    <>
      {raw('<!doctype html>')}
      <html lang={language}>
        <head>
          <meta charset="utf-8" />
          <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
          <title>{title}</title>
          <link rel="stylesheet" href="/assets/pos.css" />
          <script type="module" src="/shopnex/app.js"></script>
          {head}
        </head>
        <body>{children}</body>
      </html>
    </>
  )
}

export function PosPage({ config }: { config: PosConfig }) {
  const t = config.texts
  return (
    <Shell
      title={t.title}
      language={config.language}
      head={
        <>
          <script id="pos-config" type="application/json">
            {raw(scriptJson(config))}
          </script>
          <script type="module" src="/assets/pos.js"></script>
        </>
      }
    >
      <div class="pos" id="pos">
        <header class="bar">
          <div class="bar-left">
            <button class="chip" id="register-chip" type="button">
              {t.register}
            </button>
            <span class="chip sync" id="sync-chip" hidden></span>
          </div>
          <nav class="bar-right">
            <button class="ghost" type="button" data-open="held">
              {t.held} <span id="held-count" class="count"></span>
            </button>
            <button class="ghost" type="button" data-open="returns">
              {t.returns}
            </button>
            <button class="ghost" type="button" data-open="reports">
              {t.reports}
            </button>
            {config.manager && (
              <button class="ghost" type="button" data-open="settings">
                {t.settings}
              </button>
            )}
          </nav>
        </header>
        <div class="offline-banner" id="offline-banner" hidden>
          {t.offline}
        </div>
        <section class="catalog">
          <div class="search">
            <input id="search" type="search" inputmode="search" autocomplete="off" placeholder={t.search} aria-label={t.search} />
            <button id="scan-btn" class="scan" type="button" aria-label={t.scan}>
              {t.scan}
            </button>
          </div>
          <video id="scan-video" class="scan-video" playsinline muted hidden></video>
          <div class="grid" id="results" aria-live="polite"></div>
        </section>
        <aside class="cart" id="cart">
          <div class="customer" id="customer"></div>
          <ul class="lines" id="lines"></ul>
          <div class="totals" id="totals"></div>
          <div class="cart-actions">
            <button class="ghost" id="hold-btn" type="button">
              {t.hold}
            </button>
            <button class="ghost" id="clear-btn" type="button">
              {t.clear}
            </button>
            <button class="primary pay" id="pay-btn" type="button">
              {t.pay}
            </button>
          </div>
        </aside>
        <button class="cart-toggle" id="cart-toggle" type="button"></button>
      </div>
      <dialog id="sheet" class="sheet">
        <div class="sheet-body" id="sheet-body"></div>
      </dialog>
      <dialog id="prompt-sheet" class="sheet">
        <div class="sheet-body" id="prompt-body"></div>
      </dialog>
      <iframe id="print-frame" class="print-frame" title="receipt" aria-hidden="true" tabindex={-1}></iframe>
    </Shell>
  )
}

export function NoAccessPage({ reason, texts }: { reason: 'plan' | 'permission'; texts: Texts }) {
  return (
    <Shell title={texts.title} language="en">
      <main class="no-access">
        <h1>{texts.title}</h1>
        {reason === 'plan' ? (
          <p>Point of Sale is not part of your plan. Upgrade your plan in Settings → Billing to sell at the counter.</p>
        ) : (
          <p>You do not have the Point of sale permission. Ask the shop owner to turn it on in Settings → Staff.</p>
        )}
      </main>
    </Shell>
  )
}
