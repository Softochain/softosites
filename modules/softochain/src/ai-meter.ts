// SoftoChain's listener on the ai.meter hook that @shopnex/ai runs around every AI run (see modules/ai/src/meter.ts).
// Hooks are found by name, so this module declares the same hook without depending on the ai package. A shop with no
// softochain row is not ours: no limits, nothing recorded.
import { eq } from 'drizzle-orm'
import { defineHook } from '@shopnex/kit'
import type { Conn } from '@shopnex/db'
import { recordAiTokens, releaseAi, reserveAi } from './lifecycle'
import { softochainShops } from './softochain.schema'

export type AiMeterPayload = {
  shopId: string
  kind: 'build' | 'edit'
  phase: 'reserve' | 'settle' | 'release'
  day: string
  usage?: { inputTokens?: number; outputTokens?: number } | null
}

export const aiMeter = defineHook<AiMeterPayload, Conn>('ai.meter')

export async function meterAi(conn: Conn, payload: AiMeterPayload) {
  const [row] = await conn
    .select({ shopId: softochainShops.shopId })
    .from(softochainShops)
    .where(eq(softochainShops.shopId, payload.shopId))
  if (!row) return
  if (payload.phase === 'reserve') await reserveAi(payload.shopId, payload.kind, payload.day, conn)
  else if (payload.phase === 'release') await releaseAi(payload.shopId, payload.kind, payload.day, conn)
  else if (payload.usage) await recordAiTokens(payload.shopId, payload.day, payload.usage, conn)
}
