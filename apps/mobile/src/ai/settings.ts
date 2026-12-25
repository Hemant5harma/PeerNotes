import { requireOptionalNativeModule } from 'expo'
import { fetch } from 'expo/fetch'
import {
  AiError,
  aiProviders,
  checkBaseUrl,
  createChatGPT,
  runAi,
  testConnection,
  type AiConfig,
  type AiFetch,
  type AiPrompt,
  type AiProvider
} from '@peernotes/shared/ai'
import { getSetting, setSetting, useSetting } from '../settings'

export const AI_SETTINGS = 'ai.writing'
const AI_CONSENT = 'ai.spaceConsent'
export type WritingSettings = { enabled: boolean; provider: AiProvider; address: string; model: string }
const defaults: WritingSettings = { enabled: false, provider: 'openai', address: '', model: '' }

function readSettings(value: Partial<WritingSettings> | null): WritingSettings {
  return {
    enabled: value?.enabled === true,
    provider:
      typeof value?.provider === 'string' && Object.hasOwn(aiProviders, value.provider)
        ? value.provider
        : defaults.provider,
    address: typeof value?.address === 'string' ? value.address : '',
    model: typeof value?.model === 'string' ? value.model : ''
  }
}

export function useWritingSettings() {
  const [value, setValue] = useSetting(AI_SETTINGS, defaults)
  return [readSettings(value), setValue] as const
}

export function usesAddress(provider: AiProvider) {
  return provider === 'custom' || provider === 'ollama'
}

export function providerAddress(settings: WritingSettings) {
  const address = (usesAddress(settings.provider) && settings.address.trim()) || aiProviders[settings.provider].baseUrl
  if (/^http:/i.test(address)) {
    throw new AiError(
      'BAD_ADDRESS',
      settings.provider === 'ollama'
        ? 'Ollama over HTTP is not supported on Android. Use an HTTPS address.'
        : 'Use an HTTPS address on Android.'
    )
  }
  return checkBaseUrl(address, { allowLocalHttp: false })
}

type KeyModule = {
  get(): Promise<string | null>
  set(value: string): Promise<boolean>
  delete(): Promise<boolean>
  getChatGPT(): Promise<string | null>
  setChatGPT(value: string): Promise<boolean>
  deleteChatGPT(): Promise<boolean>
  random(): Promise<string>
  sha256(value: string): Promise<string>
  verify(data: string, signature: string, n: string, e: string): Promise<boolean>
  listen(state: string): Promise<string>
  authorize(redirectUri: string, url: string): Promise<string | null>
  close(redirectUri: string): Promise<void>
}
type Credential = { endpoint: string; key: string }
const secure = requireOptionalNativeModule<KeyModule>('PeerNotesAiKey')
let credential: Credential | null = null
let storageAvailable = !!secure
let loaded = false
let stored = false
let pending: Promise<unknown> = Promise.resolve()
const active = new Set<AbortController>()

function serialize<T>(operation: () => Promise<T>): Promise<T> {
  const next = pending.then(operation)
  pending = next.catch(() => {})
  return next
}

async function loadKey() {
  if (loaded || !secure) return
  loaded = true
  try {
    const value = await secure.get()
    if (value === null) throw new Error()
    if (!value) return
    const parsed = JSON.parse(value) as Credential
    if (typeof parsed.endpoint !== 'string' || typeof parsed.key !== 'string') throw new Error()
    credential = parsed
    stored = true
  } catch {
    storageAvailable = false
  }
}

function endpoint(settings: WritingSettings) {
  if (settings.provider === 'ollama' || settings.provider === 'chatgpt') return null
  try {
    return JSON.stringify([settings.provider, providerAddress(settings)])
  } catch {
    return null
  }
}

export function keyStatus(settings: WritingSettings) {
  return serialize(async () => {
    await loadKey()
    const present = credential !== null && credential.endpoint === endpoint(settings)
    return { present, saved: present && stored, available: storageAvailable }
  })
}

export function saveKey(settings: WritingSettings, input: string) {
  const target = endpoint(settings)
  const key = input.trim()
  if (!target || !key) return Promise.resolve(false)
  return serialize(async () => {
    loaded = true
    credential = { endpoint: target, key }
    try {
      stored = (await secure?.set(JSON.stringify(credential))) === true
    } catch {
      stored = false
    }
    if (!stored) {
      storageAvailable = false
      // A failed replacement must not bring the old credential back next launch.
      await secure?.delete().catch(() => false)
    } else {
      storageAvailable = true
    }
    return stored
  })
}

export function removeKey() {
  for (const request of active) request.abort()
  return serialize(async () => {
    loaded = true
    credential = null
    stored = false
    return secure ? secure.delete().catch(() => false) : true
  })
}

export async function eraseWritingSettings() {
  const [removed, forgotten] = await Promise.all([
    removeKey(),
    forgetChatGPT(),
    setSetting(AI_SETTINGS, defaults),
    setSetting(AI_CONSENT, [])
  ])
  return removed && forgotten
}

function consentId(spaceId: string, settings: WritingSettings) {
  return JSON.stringify([spaceId, settings.provider, providerAddress(settings)])
}

export function hasAiConsent(spaceId: string, settings: WritingSettings) {
  const consent = getSetting<unknown>(AI_CONSENT, [])
  return Array.isArray(consent) && consent.includes(consentId(spaceId, settings))
}

export function recordAiConsent(spaceId: string, settings: WritingSettings) {
  const consent = getSetting<unknown>(AI_CONSENT, [])
  return setSetting(AI_CONSENT, [...(Array.isArray(consent) ? consent : []), consentId(spaceId, settings)])
}

export async function writingReady(settings: WritingSettings) {
  if (!settings.enabled || !settings.model.trim()) return false
  try {
    providerAddress(settings)
    if (settings.provider === 'chatgpt') return (await chatGPT.status()).signedIn
    return !aiProviders[settings.provider].keyRequired || (await keyStatus(settings)).present
  } catch {
    return false
  }
}

async function request<T>(
  settings: WritingSettings,
  signal: AbortSignal,
  run: (config: AiConfig, signal: AbortSignal) => Promise<T>
) {
  const baseUrl = providerAddress(settings)
  const controller = new AbortController()
  const abort = () => controller.abort()
  signal.addEventListener('abort', abort, { once: true })
  active.add(controller)
  try {
    if (settings.provider !== 'chatgpt') await serialize(loadKey)
    const current = readSettings(getSetting(AI_SETTINGS, defaults))
    if (
      signal.aborted ||
      controller.signal.aborted ||
      !settings.enabled ||
      !current.enabled ||
      current.provider !== settings.provider ||
      current.address !== settings.address ||
      current.model !== settings.model
    ) {
      throw new AiError('CANCELLED')
    }
    const target = endpoint(settings)
    const key = credential?.endpoint === target ? credential.key : undefined
    return await run(
      { provider: settings.provider, baseUrl, model: settings.model, key, allowLocalHttp: false },
      controller.signal
    )
  } finally {
    active.delete(controller)
    signal.removeEventListener('abort', abort)
  }
}

// React Native's legacy fetch follows redirects. Expo's Android fetch disables
// both OkHttp redirect modes before sending any headers or request body.
const fetchForAi: AiFetch = (url, init) => fetch(url, { ...init, redirect: 'error', credentials: 'omit' })

function native() {
  if (!secure?.getChatGPT) throw new AiError('CHATGPT_STORAGE')
  return secure
}

// Account tokens stay in a separate keystore slot. Never fall back to the API
// key, general app settings or insecure storage for a ChatGPT session.
export const chatGPT = createChatGPT({
  fetch: fetchForAi,
  async read() {
    const value = await native().getChatGPT()
    if (value === null) throw new AiError('CHATGPT_STORAGE')
    return value || null
  },
  async write(value) {
    if (!(await native().setChatGPT(value))) throw new AiError('CHATGPT_STORAGE')
  },
  random: () => native().random(),
  sha256: (value) => native().sha256(value),
  verify: (data, signature, n, e) => native().verify(data, signature, n, e),
  async listen(state, signal) {
    const listener = native()
    const redirectUri = await listener.listen(state)
    const close = () => {
      signal.removeEventListener('abort', close)
      void listener.close(redirectUri).catch(() => {})
    }
    if (signal.aborted) {
      close()
      throw new AiError('CANCELLED')
    }
    signal.addEventListener('abort', close, { once: true })
    return {
      redirectUri,
      close,
      async open(url) {
        if (signal.aborted) throw new AiError('CANCELLED')
        const result = await listener.authorize(redirectUri, url)
        if (signal.aborted) throw new AiError('CANCELLED')
        if (!result) throw new AiError('CHATGPT_VERIFY')
        return result
      }
    }
  }
})

async function forgetChatGPT() {
  if (!secure?.deleteChatGPT) return true
  await chatGPT.signOut(true).catch(() => {})
  return secure.deleteChatGPT().catch(() => false)
}

// A shared space's consent is tied to the destination account. Keep account
// identifiers out of general settings and ask again after every account switch.
export async function resetChatGPTConsent() {
  for (const controller of active) controller.abort()
  const consent = getSetting<unknown>(AI_CONSENT, [])
  if (Array.isArray(consent)) {
    await setSetting(
      AI_CONSENT,
      consent.filter((entry) => typeof entry === 'string' && !entry.includes('"chatgpt"'))
    )
  }
}

export function testWriting(settings: WritingSettings, signal: AbortSignal) {
  return request(settings, signal, async (config, signal) => {
    const { models, suggestedModel } = await testConnection(config, { fetch: fetchForAi, signal, chatgpt: chatGPT })
    const key = config.key
    const safeModels = key ? models.filter((model) => !model.includes(key)) : models
    return {
      models: safeModels,
      suggestedModel: suggestedModel && safeModels.includes(suggestedModel) ? suggestedModel : undefined
    }
  })
}

export function runWriting(
  settings: WritingSettings,
  prompt: AiPrompt,
  signal: AbortSignal,
  checkAccess?: () => Promise<void>
) {
  return request(settings, signal, async (config, signal) => {
    const guarded: AiFetch = async (url, init) => {
      await checkAccess?.()
      if (signal.aborted || init.signal.aborted) throw new AiError('CANCELLED')
      return fetchForAi(url, init)
    }
    const text = await runAi(config, prompt, { fetch: guarded, signal, chatgpt: chatGPT })
    if (config.key && text.includes(config.key)) throw new AiError('SERVER')
    return text
  })
}

export function writingError(error: unknown): string {
  return error instanceof AiError ? error.message : 'Could not finish. Try again.'
}
