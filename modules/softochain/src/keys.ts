// Per-purpose keys derived from the shared secret, and the rotation path (L2).
//
//   key(purpose) = HKDF-SHA256(ikm = secret, salt = "softochain-key-derivation", info = "softochain/<purpose>/v1", 32 bytes)
//
// The FOSSBilling module derives the same keys (ShopnexClient::deriveKey) and marks signed requests with
// `X-SC-Key-Version: 2`. A request signature can therefore never be replayed as an SSO token or the other way round.
//
// Rotation without downtime: set SOFTOCHAIN_SHARED_SECRET_NEXT here (both secrets are accepted), switch the secret in
// FOSSBilling, then move the new value into SOFTOCHAIN_SHARED_SECRET and clear _NEXT.
//
// Older modules signed with the raw secret and no key version. That is still accepted while
// SOFTOCHAIN_LEGACY_SIGNATURES is not `off` (each use is logged); set it to `off` once the module is updated.
import { hkdfSync } from 'node:crypto'
import { legacySignatures, sharedSecrets } from './config'

export type KeyPurpose = 'api' | 'sso'
export const KEY_VERSION = '2'
const SALT = 'softochain-key-derivation'

export function deriveKey(secret: string, purpose: KeyPurpose): Buffer {
  return Buffer.from(hkdfSync('sha256', secret, SALT, `softochain/${purpose}/v1`, 32))
}

export type VerificationKey = { key: Buffer | string; legacy: boolean }

/**
 * The keys a signature for `purpose` may be made with, current secret first. `derivedOnly` leaves out the raw secrets
 * (a request that says it uses version 2 is never checked against them).
 */
export function verificationKeys(purpose: KeyPurpose, options: { derivedOnly?: boolean; secrets?: string[] } = {}): VerificationKey[] {
  const secrets = options.secrets ?? sharedSecrets()
  const keys: VerificationKey[] = secrets.map((s) => ({ key: deriveKey(s, purpose), legacy: false }))
  if (!options.derivedOnly && legacySignatures()) keys.push(...secrets.map((s) => ({ key: s, legacy: true })))
  return keys
}
