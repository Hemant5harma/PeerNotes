const { z } = require('zod')

function loadAiLibrary() {
  return require('./ai-lib.cjs')
}

const requestId = z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/)
const empty = z.strictObject({})
const ok = (result) => ({ ok: true, result })
const fail = (code, message) => ({ ok: false, error: { code, message } })

function createAiWriting({
  getSettings,
  saveSettings,
  safeStorage,
  platform = process.platform,
  fetch = globalThis.fetch
}) {
  const memoryKeys = new Map()
  const requests = new Map()

  function abortRequests() {
    for (const controller of requests.values()) controller.abort()
    requests.clear()
  }

  function clear() {
    abortRequests()
    memoryKeys.clear()
  }

  function hasSecureStorage() {
    try {
      return (
        safeStorage.isEncryptionAvailable() &&
        (platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text')
      )
    } catch {
      return false
    }
  }

  function configuration(ai, settings = getSettings().aiWriting) {
    const provider =
      typeof settings?.provider === 'string' && Object.hasOwn(ai.aiProviders, settings.provider)
        ? settings.provider
        : 'openai'
    const customAddress = provider === 'custom' || provider === 'ollama'
    let baseUrl = ai.aiProviders[provider].baseUrl
    if (customAddress && typeof settings?.baseUrl === 'string' && settings.baseUrl) {
      try {
        baseUrl = ai.checkBaseUrl(settings.baseUrl, { allowLocalHttp: true })
      } catch {
        // Fall back to the provider default if saved settings cannot be read.
      }
    }
    return {
      enabled: settings?.enabled === true,
      provider,
      model: typeof settings?.model === 'string' ? settings.model.slice(0, 256) : '',
      baseUrl
    }
  }

  function keySlot({ provider, baseUrl }) {
    if (provider === 'ollama') return null
    return provider === 'custom' ? (baseUrl ? 'custom:' + new URL(baseUrl).origin : null) : provider
  }

  function readKey(config) {
    const slot = keySlot(config)
    if (!slot) return undefined
    if (memoryKeys.has(slot)) return memoryKeys.get(slot)
    const stored = getSettings().aiWriting?.keys?.[slot]
    if (typeof stored === 'string' && hasSecureStorage()) {
      try {
        return safeStorage.decryptString(Buffer.from(stored, 'base64'))
      } catch {
        return undefined
      }
    }
  }

  function info(config) {
    const slot = keySlot(config)
    return {
      ...config,
      hasKey: !!readKey(config),
      keyTemporary: memoryKeys.has(slot),
      secureStorage: hasSecureStorage()
    }
  }

  function save(ai, params) {
    const current = configuration(ai)
    const provider = params.provider ?? current.provider
    const changedProvider = provider !== current.provider
    const config = {
      enabled: params.enabled ?? current.enabled,
      provider,
      model: params.model?.trim() ?? (changedProvider ? '' : current.model),
      baseUrl: ai.aiProviders[provider].baseUrl
    }
    if (provider === 'custom' || provider === 'ollama') {
      const address = params.baseUrl?.trim() ?? (changedProvider ? '' : current.baseUrl)
      if (address) config.baseUrl = ai.checkBaseUrl(address, { allowLocalHttp: true })
    }

    const slot = keySlot(config)
    const key = params.key?.trim()
    if (params.key !== undefined && (!slot || (params.key && !key))) {
      return fail('INVALID_INPUT', 'Enter a valid address and key.')
    }
    const settings = getSettings()
    const previous = settings.aiWriting
    const keys = { ...previous?.keys }
    let temporaryKey
    if (slot && key !== undefined) {
      delete keys[slot]
      if (key) {
        try {
          if (hasSecureStorage()) keys[slot] = safeStorage.encryptString(key).toString('base64')
          else temporaryKey = key
        } catch {
          temporaryKey = key
        }
      }
    }

    settings.aiWriting = { ...config, keys }
    try {
      saveSettings(true)
    } catch {
      settings.aiWriting = previous
      return fail('INTERNAL', 'Could not save AI writing settings.')
    }
    if (slot && key !== undefined) {
      if (temporaryKey) memoryKeys.set(slot, temporaryKey)
      else memoryKeys.delete(slot)
    }
    abortRequests()
    return ok(info(config))
  }

  let schemas
  async function invoke(method, params) {
    let ai
    try {
      ai = loadAiLibrary()
      schemas ??= {
        'ai.info': empty,
        'ai.save': z.strictObject({
          enabled: z.boolean().optional(),
          provider: z.enum(Object.keys(ai.aiProviders)).optional(),
          model: z.string().max(256).optional(),
          baseUrl: z.string().max(2048).optional(),
          key: z.string().max(8192).optional()
        }),
        'ai.models': empty,
        'ai.test': empty,
        'ai.run': z.strictObject({
          requestId,
          action: z.enum(Object.keys(ai.aiActions)),
          text: z.string(),
          folders: z
            .array(z.strictObject({ id: z.string().max(128), name: z.string().max(4096) }))
            .max(10000)
            .optional(),
          language: z.string().trim().min(1).max(100).optional()
        }),
        'ai.cancel': z.strictObject({ requestId })
      }
      if (!Object.hasOwn(schemas, method) || !schemas[method].safeParse(params).success) {
        return fail('INVALID_INPUT', 'Invalid AI writing request.')
      }
      if (method === 'ai.save') return save(ai, params)
      if (method === 'ai.cancel') {
        requests.get(params.requestId)?.abort()
        return ok({})
      }

      const config = configuration(ai)
      if (method === 'ai.info') return ok(info(config))
      if (!config.enabled) return fail('AI_DISABLED', 'Turn on AI writing in Settings.')
      const key = readKey(config)
      const provider = { ...config, key, allowLocalHttp: true }
      const id = method === 'ai.run' ? params.requestId : Symbol()
      if (requests.has(id)) return fail('INVALID_INPUT', 'This request is already running.')
      const controller = new AbortController()
      requests.set(id, controller)
      const options = { fetch, signal: controller.signal }
      try {
        const visibleModels = (models) => models.filter((model) => !key || !model.includes(key))
        if (method === 'ai.models') return ok(visibleModels(await ai.listModels(provider, options)))
        if (method === 'ai.test') {
          const { models, suggestedModel } = await ai.testConnection(provider, options)
          const visible = visibleModels(models)
          return ok({ models: visible, ...(visible.includes(suggestedModel) && { suggestedModel }) })
        }
        const response = await ai.runAi(provider, ai.buildPrompt(params.action, params), options)
        if (key && response.includes(key)) return fail('SERVER', 'The provider returned an unsafe response.')
        if (response.length > 100000) return fail('TOO_LONG', 'The response is too long. Try a smaller part.')
        return ok(response)
      } finally {
        if (requests.get(id) === controller) requests.delete(id)
      }
    } catch (error) {
      if (ai && error instanceof ai.AiError) return fail(error.code, error.message)
      return fail('INTERNAL', 'AI writing is unavailable.')
    }
  }

  return { invoke, abortRequests, clear }
}

module.exports = { createAiWriting }
