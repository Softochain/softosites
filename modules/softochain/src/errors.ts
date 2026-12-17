import { defineError } from '@shopnex/kit'

// Statuses follow docs/softochain/contracts/provisioning-api.md §2: 400 validation_failed, 404 not_found, 409 conflict,
// 422 limit_reached. In the admin the same errors answer with the status declared here.
export const SoftochainError = defineError('SoftochainError', {
  VALIDATION_FAILED: 'BAD_REQUEST',
  NOT_FOUND: 'NOT_FOUND',
  CONFLICT: 'CONFLICT',
  LIMIT_REACHED: 'UNPROCESSABLE_CONTENT',
})
export type SoftochainErrorCode = 'VALIDATION_FAILED' | 'NOT_FOUND' | 'CONFLICT' | 'LIMIT_REACHED'

export class FieldError extends SoftochainError {
  constructor(
    code: SoftochainErrorCode,
    message: string,
    readonly fields: Record<string, string> = {},
  ) {
    super(code, message)
  }
}

/** The contract's wire codes */
export const WIRE_CODE: Record<SoftochainErrorCode, string> = {
  VALIDATION_FAILED: 'validation_failed',
  NOT_FOUND: 'not_found',
  CONFLICT: 'conflict',
  LIMIT_REACHED: 'limit_reached',
}
