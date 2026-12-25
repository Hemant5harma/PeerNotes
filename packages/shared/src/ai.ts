import { AiError } from './ai-error'
import type { ChatGPTClient } from './chatgpt'

export { AiError, type AiErrorCode } from './ai-error'
export { createChatGPT, type ChatGPTPlatform, type ChatGPTClient, type ChatGPTStatus } from './chatgpt'
export { handwritingPrompt } from './chatgpt-responses'
export { aiActions, buildPrompt, checkResult, parseResult, splitAiFrontMatter } from './ai-actions'
export type { AiAction, AiActionInput, AiFolder, AiResultCheck } from './ai-actions'

export const aiProviders = {
  chatgpt: { label: 'ChatGPT', baseUrl: 'https://api.openai.com/v1', format: 'responses', keyRequired: false },
  openai: { label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', format: 'openai', keyRequired: true },
  claude: {
    label: 'Claude',
    baseUrl: 'https://api.anthropic.com',
    format: 'claude',
    keyRequired: true,
    suggestedModel: 'claude-opus-5-5'
  },
  gemini: {
    label: 'Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    format: 'openai',
    keyRequired: true
  },
  deepseek: { label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', format: 'openai', keyRequired: true },
  opencode: {
    label: 'OpenCode',
    baseUrl: 'https://opencode.ai/inference/openai/v1',
    format: 'openai',
    keyRequired: true
  },
  openrouter: { label: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', format: 'openai', keyRequired: true },
  ollama: { label: 'Ollama', baseUrl: 'http://localhost:11434/v1', format: 'openai', keyRequired: false },
  custom: { label: 'Custom', baseUrl: '', format: 'openai', keyRequired: false }
} as const

export type AiProvider = keyof typeof aiProviders

export interface AiConfig {
  provider: AiProvider
  /** Only used for Custom and Ollama. Include the API path, such as /v1. */
  baseUrl?: string
  /** Pass the key only for this request. Ollama ignores it. */
  key?: string
  model?: string
  /** Opt-in for plain HTTP on loopback or private LAN addresses. */
  allowLocalHttp?: boolean
}

export interface AiPrompt {
  system: string
  user: string
  /** Single locally rendered page, only supported for ChatGPT plan requests. */
  image?: string
}

/**
 * The transport must honour redirect: 'error' before forwarding any request data.
 * On Android, inject Expo's native fetch, which implements redirect mode.
 */
export type AiFetch = (
  url: string,
  init: {
    method: 'GET' | 'POST'
    headers: Record<string, string>
    body?: string
    redirect: 'error'
    signal: AbortSignal
  }
) => Promise<{
  status: number
  redirected?: boolean
  body?: { getReader(): { read(): Promise<{ done: boolean; value?: Uint8Array }>; cancel(): Promise<void> } } | null
  headers: { get(name: string): string | null }
  json(): Promise<unknown>
}>

export interface AiRequestOptions {
  fetch: AiFetch
  chatgpt?: ChatGPTClient
  signal?: AbortSignal
  /** Deadline for the entire operation, including the retry and response body. */
  timeoutMs?: number
}

function isLocalHost(host: string): boolean {
  if (/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*localhost$/.test(host) || host === '[::1]') return true
  if (!/^(?:(?:0|[1-9]\d{0,2})\.){3}(?:0|[1-9]\d{0,2})$/.test(host)) return false
  const [first, second, ...rest] = host.split('.').map(Number)
  if ([first, second, ...rest].some((part) => part > 255)) return false
  return (
    first === 127 ||
    first === 10 ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168)
  )
}

/** Returns the base address without trailing slashes, or throws BAD_ADDRESS. */
export function checkBaseUrl(url: string, { allowLocalHttp }: { allowLocalHttp: boolean }): string {
  const address = url.trim()
  // Validate the authority separately: React Native's URL hostname getter
  // does not handle IPv6. A literal hostname also avoids ambiguous IPv4 spellings.
  const authority = /^(https?):\/\/(\[[0-9a-f:.]+\]|[\p{L}\p{N}_.-]+)(?::(\d+))?(?=\/|$)/iu.exec(address)
  if (!authority || /[?#\\\x00-\x20\x7f]/.test(address) || Number(authority[3] ?? 0) > 65535) {
    throw new AiError('BAD_ADDRESS')
  }
  const [, scheme, rawHost] = authority
  const host = rawHost.toLowerCase().replace(/\.$/, '')
  if (scheme.toLowerCase() === 'http' && !(allowLocalHttp && isLocalHost(host))) throw new AiError('BAD_ADDRESS')
  try {
    return new URL(address).toString().replace(/\/+$/, '')
  } catch {
    // URL constructor errors can contain the original address.
    throw new AiError('BAD_ADDRESS')
  }
}

type Request = (path: string, body?: object) => Promise<{ status: number; data: unknown }>

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
}

function statusError(status: number, data: unknown): AiError {
  // Gemini's OpenAI-compatible endpoint wraps errors in an array.
  const { code, type, message } = record(record(Array.isArray(data) ? data[0] : data).error)
  const says = (pattern: RegExp) => status === 400 && typeof message === 'string' && pattern.test(message)
  if (status >= 300 && status < 400)
    return new AiError('BAD_ADDRESS', 'The provider address redirects. Use the final address.')
  if (status === 401 || status === 403 || code === 'invalid_api_key' || says(/api key not valid/i))
    return new AiError('BAD_KEY')
  if (
    status === 402 ||
    code === 'insufficient_quota' ||
    code === 'billing_hard_limit_reached' ||
    type === 'insufficient_quota' ||
    says(/credit balance is too low/i)
  )
    return new AiError('NO_CREDIT')
  if (status === 404 || code === 'model_not_found') return new AiError('MODEL_NOT_FOUND')
  if (status === 408) return new AiError('TIMEOUT')
  if (status === 429) return new AiError('RATE_LIMITED')
  if (status === 413 || code === 'context_length_exceeded' || code === 'prompt_too_long' || says(/prompt is too long/i))
    return new AiError('TOO_LONG')
  if (code === 'content_filter' || code === 'content_policy_violation') return new AiError('REFUSED')
  return new AiError('SERVER')
}

function retryDelay(header: string | null): number {
  if (!header?.trim()) return 250
  const seconds = Number(header)
  const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(header) - Date.now()
  return Number.isFinite(ms) ? Math.min(2000, Math.max(0, ms)) : 250
}

async function withProvider<T>(
  config: AiConfig,
  { fetch, signal, timeoutMs = 300000 }: AiRequestOptions,
  run: (request: Request, claude: boolean) => Promise<T>
): Promise<T> {
  if (signal?.aborted) throw new AiError('CANCELLED')
  const provider = aiProviders[config.provider]
  const canSetAddress = config.provider === 'custom' || config.provider === 'ollama'
  const base = checkBaseUrl((canSetAddress && config.baseUrl) || provider.baseUrl, {
    allowLocalHttp: config.allowLocalHttp ?? (config.provider === 'ollama' && !config.baseUrl)
  })
  const key = config.provider === 'ollama' ? undefined : config.key?.trim()
  if (provider.keyRequired && !key) throw new AiError('BAD_KEY')
  const claude = provider.format === 'claude'
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (claude && key) {
    headers['x-api-key'] = key
    headers['anthropic-version'] = '2026-10-21'
  } else if (key) {
    headers.Authorization = 'Bearer ' + key
  }

  const controller = new AbortController()
  let stopped: AiError | undefined
  let rejectStopped: (error: AiError) => void = () => {}
  const stop = (code: 'CANCELLED' | 'TIMEOUT') => {
    stopped ??= new AiError(code)
    rejectStopped(stopped)
    controller.abort()
  }
  const onAbort = () => stop('CANCELLED')
  const interruption = new Promise<never>((_, reject) => {
    rejectStopped = reject
  })
  const deadline = setTimeout(() => stop('TIMEOUT'), timeoutMs)
  signal?.addEventListener('abort', onAbort, { once: true })

  let retried = false
  const request: Request = async (path, body) => {
    for (;;) {
      if (stopped) throw stopped
      let response: Awaited<ReturnType<AiFetch>>
      try {
        response = await fetch(base + path, {
          method: body ? 'POST' : 'GET',
          headers,
          ...(body && { body: JSON.stringify(body) }),
          redirect: 'error',
          signal: controller.signal
        })
      } catch {
        throw stopped ?? new AiError('OFFLINE')
      }
      if (stopped) throw stopped
      if (response.redirected)
        throw new AiError('BAD_ADDRESS', 'The provider address redirects. Use the final address.')
      const status = response.status
      if (status >= 300 && status < 400) throw statusError(status, null)
      if (!retried && (status === 429 || (status >= 500 && status <= 599))) {
        retried = true
        await new Promise<void>((resolve) => {
          const done = () => {
            clearTimeout(timer)
            controller.signal.removeEventListener('abort', done)
            resolve()
          }
          const timer = setTimeout(done, retryDelay(response.headers.get('retry-after')))
          controller.signal.addEventListener('abort', done, { once: true })
        })
        continue
      }
      const data = await response.json().catch(() => null)
      return { status, data }
    }
  }

  try {
    return await Promise.race([interruption, run(request, claude)])
  } catch (error) {
    throw error instanceof AiError ? error : new AiError('SERVER')
  } finally {
    clearTimeout(deadline)
    signal?.removeEventListener('abort', onAbort)
  }
}

const modelsPath = (claude: boolean) => (claude ? '/v1/models?limit=1000' : '/models')

function readModels({ status, data }: Awaited<ReturnType<Request>>, provider: AiProvider): string[] {
  if (status < 200 || status >= 300) throw statusError(status, data)
  const list = record(data).data
  if (!Array.isArray(list)) throw new AiError('SERVER')
  // OpenCode publishes image, audio and Responses-only models alongside chat models.
  const compatible = list.filter((entry: unknown) => {
    if (provider !== 'opencode') return true
    const model = record(entry)
    return (!model.type || model.type === 'chat') && (!model.api || !!record(model.api)['chat-completions'])
  })
  return [
    ...new Set(
      compatible
        .map((entry: unknown) => record(entry).id)
        .filter((id): id is string => typeof id === 'string' && !!id.trim())
    )
  ]
}

/** Model IDs in provider order. Use the Claude suggestion only when it is in the list. */
export async function listModels(config: AiConfig, options: AiRequestOptions): Promise<string[]> {
  if (config.provider === 'chatgpt') {
    if (!options.chatgpt) throw new AiError('CHATGPT_SIGN_IN')
    return options.chatgpt.models(options)
  }
  return withProvider(config, options, async (request, claude) =>
    readModels(await request(modelsPath(claude)), config.provider)
  )
}

async function complete(request: Request, claude: boolean, model: string | undefined, { system, user }: AiPrompt) {
  model = model?.trim()
  if (!model) throw new AiError('MODEL_NOT_FOUND')
  const message = { role: 'user', content: user }
  const { status, data } = claude
    ? await request('/v1/messages', { model, max_tokens: 32000, system, messages: [message] })
    : await request('/chat/completions', { model, messages: [{ role: 'system', content: system }, message] })
  if (status < 200 || status >= 300) throw statusError(status, data)

  const payload = record(data)
  let content: unknown
  if (claude) {
    if (payload.stop_reason === 'refusal') throw new AiError('REFUSED')
    if (payload.stop_reason === 'max_tokens') throw new AiError('CUT_OFF')
    content = payload.content
  } else {
    const choice = record(Array.isArray(payload.choices) ? payload.choices[0] : undefined)
    const reply = record(choice.message)
    content = reply.content
    if (
      choice.finish_reason === 'content_filter' ||
      reply.refusal ||
      (Array.isArray(content) && content.some((part: unknown) => record(part).type === 'refusal'))
    ) {
      throw new AiError('REFUSED')
    }
    if (choice.finish_reason === 'length') throw new AiError('CUT_OFF')
  }
  const text =
    !claude && typeof content === 'string'
      ? content
      : Array.isArray(content)
        ? content
            .map((value: unknown) => {
              const part = record(value)
              return part.type === 'text' && typeof part.text === 'string' ? part.text : ''
            })
            .join('')
        : ''
  if (!text.trim()) throw new AiError('EMPTY')
  return text
}

export function connectionStatus(provider: AiProvider): string {
  return provider === 'opencode'
    ? 'OpenCode is reachable. Its public model list cannot verify your API key or model access.'
    : 'Connection works.'
}

/** Tests the model list, or uses the configured model when the list endpoint is unavailable. */
export async function testConnection(
  config: AiConfig,
  options: AiRequestOptions
): Promise<{ models: string[]; suggestedModel?: string }> {
  if (config.provider === 'chatgpt') return { models: await listModels(config, options) }
  return withProvider(config, options, async (request, claude) => {
    const response = await request(modelsPath(claude))
    if (![404, 405, 501].includes(response.status)) {
      const models = readModels(response, config.provider)
      const suggestedModel = aiProviders.claude.suggestedModel
      return claude && models.includes(suggestedModel) ? { models, suggestedModel } : { models }
    }
    await complete(request, claude, config.model, { system: 'Reply with one word.', user: 'Say OK.' })
    return { models: [] }
  })
}

/** Sends a prepared prompt and returns the complete text from the selected model. */
export async function runAi(config: AiConfig, prompt: AiPrompt, options: AiRequestOptions): Promise<string> {
  if (config.provider === 'chatgpt') {
    if (!options.chatgpt) throw new AiError('CHATGPT_SIGN_IN')
    return options.chatgpt.complete(config.model, prompt, options)
  }
  if (prompt.image !== undefined) throw new AiError('MODEL_NOT_FOUND')
  return withProvider(config, options, (request, claude) => complete(request, claude, config.model, prompt))
}
