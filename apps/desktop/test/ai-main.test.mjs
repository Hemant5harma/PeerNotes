import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createRequire } from 'node:module'
import { generateKeyPairSync, sign, createHash } from 'node:crypto'

const require = createRequire(import.meta.url)
const { createAiWriting } = require('../main/ai-writing.js')

const fixtureKey = 'test-provider-credential'
const response = (data, status = 200) => ({
  status,
  headers: { get: () => null },
  json: async () => data
})

function setup({ fetch, available = true, backend = 'libsecret', settings = {}, openExternal, readWritingPage } = {}) {
  const calls = []
  const safeStorage = {
    isEncryptionAvailable: () => available,
    getSelectedStorageBackend: () => backend,
    encryptString: (text) => Buffer.from('ciphertext:' + Buffer.from(text).toString('base64')),
    decryptString: (cipher) => Buffer.from(cipher.toString().slice('ciphertext:'.length), 'base64').toString()
  }
  const host = createAiWriting({
    openExternal,
    readWritingPage,
    getSettings: () => settings,
    saveSettings: () => {},
    platform: 'linux',
    safeStorage,
    fetch: async (url, init) => {
      calls.push({ url, init })
      return fetch?.(url, init) ?? response({ data: [{ id: 'a-model' }] })
    }
  })
  return { ...host, calls, settings }
}

const input = { requestId: 'test-request', action: 'tidy', text: 'Test note' }

test('disabled by default and invalid parameters are rejected before contacting a provider', async () => {
  const { invoke, calls } = setup()
  assert.equal((await invoke('ai.info', {})).result.enabled, false)
  assert.equal((await invoke('ai.run', input)).error.code, 'AI_DISABLED')
  assert.equal((await invoke('ai.save', { provider: 'toString' })).error.code, 'INVALID_INPUT')
  assert.equal((await invoke('ai.run', { ...input, action: 'bad' })).error.code, 'INVALID_INPUT')
  assert.equal((await invoke('ai.cancel', { requestId: '\n' })).error.code, 'INVALID_INPUT')
  assert.equal(calls.length, 0)
})

test('keys are encrypted, write-only, scoped by provider and scoped by Custom endpoint', async () => {
  const { invoke, calls, settings } = setup()
  const custom = 'https://first.example/v1'
  const saved = await invoke('ai.save', { enabled: true, provider: 'custom', baseUrl: custom, key: fixtureKey })
  assert.deepEqual(saved, {
    ok: true,
    result: {
      enabled: true,
      provider: 'custom',
      baseUrl: custom,
      model: '',
      hasKey: true,
      keyTemporary: false,
      secureStorage: true
    }
  })
  assert.doesNotMatch(JSON.stringify(settings), new RegExp(fixtureKey))
  assert.equal(Object.keys(settings.aiWriting.keys).length, 1)

  // Read back through a fresh handler to exercise decryption from the settings file.
  const reloaded = setup({ settings })
  assert.equal((await reloaded.invoke('ai.info', {})).result.hasKey, true)
  assert.deepEqual((await reloaded.invoke('ai.models', {})).result, ['a-model'])
  assert.equal(reloaded.calls[0].init.headers.Authorization, 'Bearer ' + fixtureKey)
  assert.equal(reloaded.calls[0].init.redirect, 'error')

  await invoke('ai.save', { baseUrl: 'https://first.example:1234/v1' })
  assert.equal((await invoke('ai.info', {})).result.hasKey, false)
  await invoke('ai.models', {})
  assert.equal(calls.at(-1).init.headers.Authorization, undefined)
  await invoke('ai.save', { provider: 'openai' })
  assert.equal((await invoke('ai.models', {})).error.code, 'BAD_KEY')
  assert.equal(calls.length, 1)
  await invoke('ai.save', { provider: 'custom', baseUrl: 'https://first.example/v2' })
  assert.equal((await invoke('ai.info', {})).result.hasKey, false)
  await invoke('ai.models', {})
  assert.equal(calls.at(-1).init.headers.Authorization, undefined)
  await invoke('ai.save', { baseUrl: custom + '/' })
  assert.equal((await invoke('ai.info', {})).result.hasKey, true)
  await invoke('ai.save', { key: '' })
  assert.equal((await invoke('ai.info', {})).result.hasKey, false)
  assert.deepEqual(settings.aiWriting.keys, {})
})

test('connection testing and provider failures never expose a key or note text in errors or logs', async (t) => {
  const log = t.mock.method(console, 'log', () => {})
  const warn = t.mock.method(console, 'warn', () => {})
  const error = t.mock.method(console, 'error', () => {})
  const { invoke } = setup({
    fetch: (url, init) => {
      if (init.method === 'GET') return response({ data: [{ id: fixtureKey }, { id: 'a-model' }] })
      if (url.includes('reject.example')) return response({ error: { message: fixtureKey + input.text } }, 401)
      return response({ choices: [{ message: { content: fixtureKey } }] })
    }
  })
  await invoke('ai.save', {
    enabled: true,
    provider: 'custom',
    baseUrl: 'https://echo.example/v1',
    model: 'a-model',
    key: fixtureKey
  })
  assert.deepEqual(await invoke('ai.test', {}), { ok: true, result: { models: ['a-model'] } })
  const echoed = await invoke('ai.run', input)
  assert.equal(echoed.error.code, 'SERVER')
  await invoke('ai.save', { baseUrl: 'https://reject.example/v1', key: fixtureKey })
  const rejected = await invoke('ai.run', input)
  assert.equal(rejected.error.code, 'BAD_KEY')
  assert.equal(rejected.error.message, 'Check your API key.')
  for (const result of [echoed, rejected]) {
    assert.ok(!JSON.stringify(result).includes(fixtureKey))
    assert.ok(!JSON.stringify(result).includes(input.text))
  }
  for (const method of [log, warn, error]) assert.equal(method.mock.callCount(), 0)
})

test('cancelling a request aborts fetch even when the transport never resolves', async () => {
  const { invoke, calls } = setup({ fetch: () => new Promise(() => {}) })
  await invoke('ai.save', { enabled: true, provider: 'ollama', model: 'a-model' })
  const result = invoke('ai.run', input)
  assert.equal(calls.at(-1).init.signal.aborted, false)
  assert.equal((await invoke('ai.cancel', { requestId: input.requestId })).ok, true)
  assert.equal((await result).error.code, 'CANCELLED')
  assert.equal(calls.at(-1).init.signal.aborted, true)
})

test('unavailable storage and the Linux basic_text backend only keep keys in memory', async () => {
  for (const storage of [{ available: false }, { backend: 'basic_text' }]) {
    const { invoke, calls, settings, clear } = setup(storage)
    await invoke('ai.save', { enabled: true, key: fixtureKey })
    const info = (await invoke('ai.info', {})).result
    assert.equal(info.hasKey, true)
    assert.equal(info.secureStorage, false)
    assert.equal(info.keyTemporary, true)
    assert.deepEqual(settings.aiWriting.keys, {})
    await invoke('ai.models', {})
    assert.equal(calls[0].init.headers.Authorization, 'Bearer ' + fixtureKey)
    clear()
    assert.equal((await invoke('ai.info', {})).result.hasKey, false)
  }
})

const plan = { enabled: true, provider: 'chatgpt', model: 'vision-1' }
const page = {
  requestId: 'test-page',
  spaceId: 'a'.repeat(64),
  noteId: 'b'.repeat(32),
  pageNumber: 2,
  confirmed: true,
  model: plan.model,
  account: '0'
}
const auth = 'https://auth.openai.com'
const png = 'iVBORw0KGgoAAA=='

test('ChatGPT is a separate, secure-storage-only provider and never accepts passed API keys or redirects', async () => {
  const { invoke, calls } = setup({ backend: 'basic_text' })
  assert.equal((await invoke('ai.save', { ...plan, key: fixtureKey })).error.code, 'INVALID_INPUT')
  assert.equal(
    (await invoke('ai.save', { ...plan, baseUrl: 'https://not-openai.example' })).result.baseUrl,
    'https://api.openai.com/v1'
  )
  assert.equal((await invoke('ai.signIn', { requestId: 'login' })).ok, false)
  assert.equal((await invoke('ai.run', input)).ok, false)
  assert.equal(calls.length, 0)
})

test('ChatGPT signs in over a one-shot loopback, protects the session and checks the saved page again before sending', async () => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url')
  let params, callback
  let pagesRead = 0
  let denyOn = -1
  const delivered = []
  const options = {
    openExternal: async (url) => {
      params = new URL(url).searchParams
      assert.equal(new URL(url).origin, auth)
      assert.equal(params.get('code_challenge_method'), 'S256')
      const uri = params.get('redirect_uri')
      assert.match(uri, /^http:\/\/127\.0\.0\.1:\d+\/auth\/callback$/)
      const state = params.get('state')
      callback = uri + '?code=fixture&state=' + state + '&client_id=testing'
      for (const bad of [
        callback + '&state=' + state,
        callback.replace(state, 'other'),
        callback.replace('/auth/', '/other/')
      ]) {
        assert.equal((await fetch(bad)).status, 400)
      }
      assert.equal((await fetch(callback, { headers: { Origin: 'https://example.com' } })).status, 400)
      const response = await fetch(callback)
      assert.equal(response.headers.get('cache-control'), 'no-store')
      assert.doesNotMatch(await response.text(), /fixture|testing/)
    },
    readWritingPage: async (target) => {
      assert.deepEqual(target, { spaceId: page.spaceId, noteId: page.noteId, pageNumber: 2 })
      if (++pagesRead === denyOn) throw new Error('private')
      return { pageNumber: 2, pageCount: 2, data: png }
    },
    fetch: async (url, init) => {
      assert.equal(init.redirect, 'error')
      if (url === auth + '/api/accounts/oauth/token') {
        const form = new URLSearchParams(init.body)
        assert.equal(form.get('redirect_uri'), params.get('redirect_uri'))
        assert.equal(
          createHash('sha256').update(form.get('code_verifier')).digest('base64url'),
          params.get('code_challenge')
        )
        const data =
          encode({ alg: 'RS256', kid: 'qa' }) +
          '.' +
          encode({
            iss: auth,
            aud: 'testing',
            sub: 'local-subject',
            exp: Date.now() / 1000 + 3600,
            nonce: params.get('nonce'),
            email: 'qa@example.org'
          })
        return response({
          token_type: 'Bearer',
          expires_in: 3600,
          scope: params.get('scope'),
          access_token: 'synthetic-token',
          refresh_token: 'synthetic-refresh',
          id_token: data + '.' + sign('RSA-SHA256', Buffer.from(data), privateKey).toString('base64url')
        })
      }
      if (url === auth + '/.well-known/jwks.json')
        return response({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'qa' }] })
      if (url === auth + '/api/accounts/oauth/revoke') return response({})
      assert.equal(init.headers.Authorization, 'Bearer synthetic-token')
      if (url === 'https://api.openai.com/v1/models')
        return response({ models: [{ slug: 'vision-1', visibility: 'list', display_name: 'Vision' }] })
      assert.equal(url, 'https://api.openai.com/v1/responses')
      delivered.push(JSON.parse(init.body))
      return new Response(
        'data: {"type":"response.output_text.delta","delta":"42"}\n\ndata: {"type":"response.completed"}\n\n'
      )
    }
  }
  const { invoke, settings } = setup(options)
  await invoke('ai.save', plan)
  assert.equal((await invoke('ai.transcribe', page)).ok, false)
  assert.equal(pagesRead, 0)
  const login = await invoke('ai.signIn', { requestId: 'start' })
  assert.equal(login.result?.chatgpt?.signedIn, true, JSON.stringify(login.error))
  assert.equal(login.result.chatgpt.firstSignIn, true)
  await assert.rejects(fetch(callback))
  assert.doesNotMatch(JSON.stringify(settings), /qa@example|synthetic-|local-subject/)
  assert.doesNotMatch(JSON.stringify(login), /synthetic-|local-subject/)
  assert.deepEqual((await invoke('ai.test', {})).result, { models: ['vision-1'], labels: ['Vision'] })
  await invoke('ai.save', { provider: 'openai' })
  assert.equal((await invoke('ai.transcribe', page)).ok, false)
  await invoke('ai.save', plan)
  const fresh = setup({ ...options, settings })
  const writing = { ...input, account: '0' }
  assert.equal((await fresh.invoke('ai.run', { ...input, account: '1' })).ok, false)
  assert.equal((await fresh.invoke('ai.run', writing, async () => false)).ok, false)
  assert.equal(delivered.length, 0)
  assert.equal((await fresh.invoke('ai.run', writing, async () => true)).result, '42')
  for (const patch of [
    { account: '1' },
    { confirmed: false },
    { model: 'other' },
    { image: 'file:///test' },
    { pageNumber: 0 }
  ]) {
    assert.equal((await fresh.invoke('ai.transcribe', { ...page, ...patch })).ok, false)
  }
  assert.equal(pagesRead, 0)
  denyOn = 1
  assert.equal((await fresh.invoke('ai.transcribe', page)).error.code, 'ACCESS_DENIED')
  denyOn = 3
  assert.equal((await fresh.invoke('ai.transcribe', page)).ok, false)
  assert.equal(delivered.length, 1)
  assert.equal((await fresh.invoke('ai.transcribe', page)).result, '42')
  assert.equal(delivered.length, 2)
  assert.equal(delivered[1].input[0].content[1].image_url, 'data:image/png;base64,' + png)
  assert.ok(!JSON.stringify(delivered).includes(page.noteId))
  // Device erasure aborts a delayed request, revokes the local credential
  // even when a different writing provider is active, then drops the settings.
  const started = Promise.withResolvers()
  const copy = structuredClone(settings)
  const eraseHost = setup({
    ...options,
    settings: copy,
    fetch: (url, init) => {
      if (!url.endsWith('/responses')) return options.fetch(url, init)
      started.resolve(init.signal)
      return new Promise(() => {})
    }
  })
  const pending = eraseHost.invoke('ai.run', writing)
  const signal = await started.promise
  await eraseHost.invoke('ai.save', { provider: 'openai' })
  assert.ok(signal.aborted)
  assert.equal((await pending).error.code, 'CANCELLED')
  await eraseHost.erase()
  assert.ok(eraseHost.calls.some(({ url }) => url.endsWith('/oauth/revoke')))
  assert.equal((await setup({ settings: copy }).invoke('ai.info', {})).result.chatgpt.signedIn, false)
  assert.equal(require('../main/erase.js').settingsAfterErase(copy).aiWriting, undefined)
  assert.equal((await fresh.invoke('ai.signOut', {})).result.chatgpt.signedIn, false)
  assert.equal((await fresh.invoke('ai.transcribe', page)).ok, false)
  assert.equal(delivered.length, 2)
})

test('ChatGPT browser cancellation closes the listener and never exchanges a code', async () => {
  const ready = Promise.withResolvers()
  const { invoke, calls } = setup({
    openExternal: async (url) => ready.resolve(new URL(url).searchParams.get('redirect_uri'))
  })
  await invoke('ai.save', plan)
  const login = invoke('ai.signIn', { requestId: 'start' })
  const uri = await ready.promise
  await invoke('ai.cancel', { requestId: 'start' })
  assert.equal((await login).ok, false)
  await assert.rejects(fetch(uri))
  assert.equal(calls.length, 0)
})
