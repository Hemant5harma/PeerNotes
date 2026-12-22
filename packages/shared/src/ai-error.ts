const messages = {
  BAD_KEY: 'Check your API key.',
  NO_CREDIT: 'Check your balance or billing with the provider.',
  MODEL_NOT_FOUND: 'Choose a model available from this provider.',
  RATE_LIMITED: 'Too many requests. Try again in a moment.',
  TOO_LONG: 'This text is too long. Select a smaller part and try again.',
  REFUSED: 'The model declined this request.',
  CUT_OFF: 'The model stopped before finishing. Try a smaller part.',
  OFFLINE: 'Could not reach the provider. Check your connection and address.',
  TIMEOUT: 'The provider took too long to respond. Try again.',
  CANCELLED: 'Request cancelled.',
  BAD_ADDRESS: 'Use a valid HTTPS address. HTTP is only available for local connections.',
  SERVER: 'The provider could not complete the request. Try again.',
  EMPTY: 'The model returned no text.'
} as const

export type AiErrorCode = keyof typeof messages

export class AiError extends Error {
  readonly code: AiErrorCode

  constructor(code: AiErrorCode, message: string = messages[code]) {
    super(message)
    this.name = 'AiError'
    this.code = code
  }
}
