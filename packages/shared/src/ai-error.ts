const messages = {
  CHATGPT_SIGN_IN: 'Sign in with ChatGPT in AI writing settings to continue.',
  CHATGPT_PLAN: 'ChatGPT plan access is unavailable. Check your account and workspace permissions.',
  CHATGPT_LIMIT: 'ChatGPT usage limit reached. Manage your usage in ChatGPT settings.',
  CHATGPT_VERIFY: 'Could not verify the ChatGPT sign-in. Start a new sign-in and try again.',
  CHATGPT_SIGN_OUT: 'Signed out locally. To confirm disconnection, review access in ChatGPT settings.',
  CHATGPT_STORAGE: 'Secure storage is unavailable. Check device security and try again.',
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
