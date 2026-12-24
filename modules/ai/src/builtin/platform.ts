// Built-in AI through SoftoSites AI (the platform's own key pool, see ../platform/gateway) for a shop that has no key
// of its own. Same prompts as the other built-in providers; the answer is asked for as JSON and checked by
// generations.run against the capability's schema.
import type { AiRunRequest, AiRunResponse } from '@shopnex/marketplace-sdk/ai'
import { PlatformAiError, parseJson, platformAi, schemaText, type PlatformResult } from '../platform/gateway'
import { PLATFORM_NAME } from './index'
import { GenerationError, SYSTEM, prompt } from './prompts'

const MAX_JSON_ATTEMPTS = 2

function invalidAnswerMeta(answer: PlatformResult, error: unknown) {
  return {
    model: answer.model,
    provider: answer.provider,
    keyLabel: answer.keyLabel,
    finishReason: answer.finishReason ?? null,
    textLen: answer.text.length,
    usage: {
      inputTokens: answer.inputTokens ?? null,
      outputTokens: answer.outputTokens ?? null,
    },
    head: answer.text.slice(0, 100),
    tail: answer.text.length > 100 ? answer.text.slice(-100) : '',
    error: error instanceof Error ? error.message.slice(0, 120) : String(error).slice(0, 120),
  }
}

export async function run(request: AiRunRequest): Promise<AiRunResponse> {
  const { schema, text, maxTokens, images } = prompt(request, { provider: 'platform', model: '', brandVoice: '' })
  // The platform models are called text-only: alt text written without seeing the image would be invented
  if (images.length) throw new GenerationError(`${PLATFORM_NAME} can't look at images yet. Add your own AI key in Settings → AI.`)
  const system = `${SYSTEM}\n\nAnswer with one JSON object and nothing else, matching this JSON Schema:\n${schemaText(schema)}`
  for (let attempt = 1; attempt <= MAX_JSON_ATTEMPTS; attempt++) {
    let answer: PlatformResult
    try {
      answer = await platformAi().complete({ system, text, maxTokens, json: true })
    } catch (error) {
      if (error instanceof PlatformAiError) throw new GenerationError(error.message)
      throw error
    }
    try {
      const output = parseJson(answer.text)
      return {
        output,
        // The key's label (never the key) goes with the model, so cost can be traced to shop, model and key
        usage: {
          model: `${answer.model} (${answer.keyLabel})`.slice(0, 200),
          inputTokens: answer.inputTokens,
          outputTokens: answer.outputTokens,
        },
      } as AiRunResponse
    } catch (error) {
      console.warn(
        '[softosites-ai] invalid JSON response',
        JSON.stringify({ capability: request.capability, attempt, ...invalidAnswerMeta(answer, error) }),
      )
    }
  }
  throw new GenerationError("The model's answer was cut off or incomplete. Try again.")
}
