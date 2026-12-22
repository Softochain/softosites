// Settings read from the environment. Nothing here has a real default for a secret: without SOFTOCHAIN_SHARED_SECRET
// the signed routes answer 503 instead of accepting anything.
export const sharedSecret = () => process.env.SOFTOCHAIN_SHARED_SECRET?.trim() || null
/** Rotation (L2): the secret that replaces SOFTOCHAIN_SHARED_SECRET. Signatures made with either are accepted. */
export const nextSharedSecret = () => process.env.SOFTOCHAIN_SHARED_SECRET_NEXT?.trim() || null
/** The secrets a signature may be made with, current first. Empty when none is set (the signed routes answer 503). */
export const sharedSecrets = () => [...new Set([sharedSecret(), nextSharedSecret()].filter((s): s is string => !!s))]
/** Whether a signature made with the raw secret (modules from before L2) is still accepted. Off with `off`. */
export const legacySignatures = () => process.env.SOFTOCHAIN_LEGACY_SIGNATURES?.trim().toLowerCase() !== 'off'

/** Seconds a signed request's timestamp may differ from ours */
export const TIMESTAMP_WINDOW_SECONDS = 300
/** Nonces and SSO tokens are remembered this long (seconds) */
export const NONCE_TTL_SECONDS = 600
export const IDEMPOTENCY_TTL_SECONDS = 24 * 60 * 60
/** A claimed key with no response after this long is from a request that died; a retry may take it over */
export const IDEMPOTENCY_LEASE_SECONDS = 60
export const SSO_LIFETIME_SECONDS = 60
/** Days a terminated shop's data is kept before ShopNex may purge it */
export const PURGE_AFTER_DAYS = 30
/** M7: days after its trial ended that an unpaid (expired) preview is purged; SOFTOCHAIN_PREVIEW_PURGE_DAYS overrides */
export const previewPurgeDays = () => {
  const n = Number(process.env.SOFTOCHAIN_PREVIEW_PURGE_DAYS)
  return Number.isInteger(n) && n >= 1 ? n : 14
}
/** M7: days of per-shop AI usage history kept */
export const USAGE_KEEP_DAYS = 400

/** The public IP the customer's A record points to (the ShopNex VPS), shown in the domain instructions */
export const serverIp = () => process.env.SOFTOCHAIN_SERVER_IP?.trim() || null
/** Optional: Caddy sends ?token= with its on-demand TLS check */
export const tlsAskToken = () => process.env.TLS_ASK_TOKEN?.trim() || null

/** Where a customer pays or renews (FOSSBilling client area), named in the read-only and suspended messages */
export const billingUrl = () => process.env.SOFTOCHAIN_BILLING_URL?.trim() || 'https://billing.softochain.com'
