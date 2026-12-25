const { z } = require('zod')
const { chatGPTPlatform } = require('./chatgpt')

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
  openExternal,
  readWritingPage,
  platform = process.platform,
  fetch = globalThis.fetch
}) {
  const memoryKeys = new Map()
  const requests = new Map()
  let client
  let closed = false
  let signing = false

  function abortRequests() {
    for (const controller of requests.values()) controller.abort()
    requests.clear()
  }

  function clear() {
    abortRequests()
    memoryKeys.clear()
    closed = true
  }

  async function erase() {
    abortRequests()
    if (getSettings().aiWriting?.chatgpt && hasSecureStorage()) {
      try {
        // Erasure must complete even when the revocation endpoint is offline.
        await getClient(loadAiLibrary()).signOut(true)
      } catch {
        // The settings file containing all encrypted credentials is discarded next.
      }
    }
    clear()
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

  function getClient(ai) {
    if (!hasSecureStorage() || closed) throw new ai.AiError('SERVER', 'ChatGPT requires secure storage on this device.')
    return (client ??= ai.createChatGPT(
      chatGPTPlatform({
        fetch,
        openExternal,
        async read() {
          if (closed || !hasSecureStorage()) throw new Error('Storage unavailable.')
          const encrypted = getSettings().aiWriting?.chatgpt
          return encrypted ? safeStorage.decryptString(Buffer.from(encrypted, 'base64')) : null
        },
        async write(value) {
          if (closed || !hasSecureStorage()) throw new Error('Storage unavailable.')
          const settings = getSettings()
          const previous = settings.aiWriting
          const encrypted = safeStorage.encryptString(value).toString('base64')
          settings.aiWriting = { ...previous, chatgpt: encrypted }
          try {
            saveSettings(true)
          } catch (error) {
            settings.aiWriting = previous
            throw error
          }
        }
      })
    ))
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
    if (provider === 'ollama' || provider === 'chatgpt') return null
    return provider === 'custom' ? (baseUrl ? 'custom:' + baseUrl : null) : provider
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

  async function info(ai, config) {
    const slot = keySlot(config)
    let chatgpt
    if (getSettings().aiWriting?.chatgpt && hasSecureStorage()) {
      try {
        chatgpt = await getClient(ai).status()
      } catch {
        // Unreadable credentials should never block access to other providers.
      }
    }
    return {
      ...config,
      ...(chatgpt && { chatgpt }),
      hasKey: !!readKey(config),
      keyTemporary: memoryKeys.has(slot),
      secureStorage: hasSecureStorage()
    }
  }

  async function save(ai, params) {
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

    settings.aiWriting = { ...config, keys, ...(previous?.chatgpt && { chatgpt: previous.chatgpt }) }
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
    return ok(await info(ai, config))
  }

  let schemas
  async function invoke(method, params, checkAccess) {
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
        'ai.signIn': z.strictObject({
          requestId,
          account: z.union([z.literal(true), z.string().min(1).max(512)]).optional()
        }),
        'ai.signOut': empty,
        'ai.transcribe': z.strictObject({
          requestId,
          spaceId: z.string().regex(/^[a-f0-9]{64}$/),
          noteId: z.string().regex(/^[a-f0-9]{32}$/),
          pageNumber: z.number().int().min(1).max(1024),
          confirmed: z.literal(true),
          account: z.string().min(1).max(512),
          model: z.string().trim().min(1).max(256)
        }),
        'ai.run': z.strictObject({
          requestId,
          account: z.string().min(1).max(512).optional(),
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
      if (method === 'ai.info') return ok(await info(ai, config))
      const auth = method === 'ai.signIn' || method === 'ai.signOut'
      const page = method === 'ai.transcribe'
      if ((auth || page) && config.provider !== 'chatgpt') {
        return fail('AI_DISABLED', 'Select ChatGPT under Settings → AI writing.')
      }
      if (signing) return fail('INVALID_INPUT', 'Finish signing in or out first.')
      if (method === 'ai.signOut') {
        abortRequests()
        signing = true
        try {
          await getClient(ai).signOut()
          return ok(await info(ai, config))
        } finally {
          signing = false
        }
      }
      if (!config.enabled) return fail('AI_DISABLED', 'Turn on AI writing in Settings.')
      if (page && config.model !== params.model) return fail('INVALID_INPUT', 'The model changed. Try again.')
      const key = readKey(config)
      const provider = { ...config, key, allowLocalHttp: true }
      const id = params.requestId ?? Symbol()
      if (requests.has(id)) return fail('INVALID_INPUT', 'This request is already running.')
      const chatgpt = config.provider === 'chatgpt' ? getClient(ai) : undefined
      if (auth) abortRequests()
      const controller = new AbortController()
      requests.set(id, controller)
      const options = { fetch, signal: controller.signal, chatgpt }
      try {
        if (auth) {
          signing = true
          const status = await chatgpt.signIn(controller.signal, params.account)
          return ok({ ...(await info(ai, config)), chatgpt: status })
        }
        const visibleModels = (models) => models.filter((model) => !key || !model.includes(key))
        if (method === 'ai.models') return ok(visibleModels(await ai.listModels(provider, options)))
        if (method === 'ai.test') {
          const { models, suggestedModel } = await ai.testConnection(provider, options)
          const visible = visibleModels(models)
          if (chatgpt) return ok({ models: visible, labels: visible.map((id) => chatgpt.modelName(id)) })
          return ok({ models: visible, ...(visible.includes(suggestedModel) && { suggestedModel }) })
        }
        if (params.account !== undefined && !chatgpt) return fail('INVALID_INPUT', 'The provider changed. Try again.')
        if (chatgpt) {
          const status = await chatgpt.status()
          if (!status.signedIn || status.activeId !== params.account)
            return fail('CHATGPT_SIGN_IN', 'Sign in to ChatGPT in Settings.')
        }
        let prompt
        if (page) {
          const { spaceId, noteId, pageNumber } = params
          const read = () => readWritingPage({ spaceId, noteId, pageNumber })
          const unavailable = () => fail('ACCESS_DENIED', 'This page is unavailable, private or still saving.')
          const snapshot = await read().catch(() => null)
          if (!snapshot?.data) return unavailable()
          // Token refresh may have taken time. Check both visibility and saved pixels
          // again immediately before transmission, even for a retry.
          options.fetch = async (url, init) => {
            const current = await read().catch(() => null)
            if (!current || current.data !== snapshot.data || controller.signal.aborted || init.signal?.aborted) {
              controller.abort()
              throw new Error('Page unavailable.')
            }
            return fetch(url, init)
          }
          prompt = ai.handwritingPrompt('data:image/png;base64,' + snapshot.data)
        } else {
          prompt = ai.buildPrompt(params.action, params)
          if (chatgpt && checkAccess) {
            // Sync can deliver a new exclusion while OAuth credentials refresh.
            options.fetch = async (url, init) => {
              if (!(await checkAccess()) || controller.signal.aborted || init.signal?.aborted) {
                controller.abort()
                throw new Error('Note unavailable.')
              }
              return fetch(url, init)
            }
          }
        }
        if (controller.signal.aborted) return fail('CANCELLED', 'Request cancelled.')
        const response = await ai.runAi(provider, prompt, options)
        if (controller.signal.aborted) return fail('CANCELLED', 'Request cancelled.')
        if (key && response.includes(key)) return fail('SERVER', 'The provider returned an unsafe response.')
        if (response.length > 100000) return fail('TOO_LONG', 'The response is too long. Try a smaller part.')
        return ok(response)
      } finally {
        if (auth) signing = false
        if (requests.get(id) === controller) requests.delete(id)
      }
    } catch (error) {
      if (ai && error instanceof ai.AiError) return fail(error.code, error.message)
      return fail('INTERNAL', 'AI writing is unavailable.')
    }
  }

  return { invoke, abortRequests, clear, erase }
}

module.exports = { createAiWriting }
