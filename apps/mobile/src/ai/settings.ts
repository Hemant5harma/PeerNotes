import { requireOptionalNativeModule } from 'expo'
import { fetch } from 'expo/fetch'
import {
  AiError,
  aiProviders,
  checkBaseUrl,
  runAi,
  testConnection,
  type AiConfig,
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
  if (settings.provider === 'ollama') return null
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
  const [removed] = await Promise.all([removeKey(), setSetting(AI_SETTINGS, defaults), setSetting(AI_CONSENT, [])])
  return removed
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
    await serialize(loadKey)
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
const fetchForAi: typeof fetch = (url, init) => fetch(url, { ...init, redirect: 'error', credentials: 'omit' })

export function testWriting(settings: WritingSettings, signal: AbortSignal) {
  return request(settings, signal, async (config, signal) => {
    const { models, suggestedModel } = await testConnection(config, { fetch: fetchForAi, signal })
    const key = config.key
    const safeModels = key ? models.filter((model) => !model.includes(key)) : models
    return {
      models: safeModels,
      suggestedModel: suggestedModel && safeModels.includes(suggestedModel) ? suggestedModel : undefined
    }
  })
}

export function runWriting(settings: WritingSettings, prompt: AiPrompt, signal: AbortSignal) {
  return request(settings, signal, async (config, signal) => {
    const text = await runAi(config, prompt, { fetch: fetchForAi, signal })
    if (config.key && text.includes(config.key)) throw new AiError('SERVER')
    return text
  })
}

export function writingError(error: unknown): string {
  return error instanceof AiError ? error.message : 'Could not finish. Try again.'
}
