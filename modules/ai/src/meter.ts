// Metering every AI run, whoever answers (SoftoSites AI, a shop's own key, an app). generations.run calls the hook
// three times: `reserve` before the provider is called (a listener throws to refuse: a plan's daily limit), then
// `settle` with the tokens after an answer, or `release` when nothing came back (a failed call doesn't count).
// ShopNex itself has no limits: the listener is SoftoChain's (modules/softochain), which finds the hook by its name.
import { defineHook } from '@shopnex/kit'
import type { Conn } from '@shopnex/db'
import type { AiUsage } from '@shopnex/marketplace-sdk/ai'

/** build: a whole site written by the AI builder; edit: everything else (one change, one piece of copy) */
export type AiMeterKind = 'build' | 'edit'

export interface AiMeterPayload {
  shopId: string
  kind: AiMeterKind
  phase: 'reserve' | 'settle' | 'release'
  /** YYYY-MM-DD (UTC) of the reservation, so settling after midnight counts on the same day */
  day: string
  usage?: AiUsage | null
}

export const AI_METER_HOOK = 'ai.meter'
export const aiMeter = defineHook<AiMeterPayload, Conn>(AI_METER_HOOK)
