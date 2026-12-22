import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { createAiWriting } = require('../main/ai-writing.js')

const fixtureKey = 'test-provider-credential'
const response = (data, status = 200) => ({
  status,
  headers: { get: () => null },
  json: async () => data
})

function setup({ fetch, available = true, backend = 'libsecret', settings = {} } = {}) {
  const calls = []
  const safeStorage = {
    isEncryptionAvailable: () => available,
    getSelectedStorageBackend: () => backend,
    encryptString: (text) => Buffer.from('ciphertext:' + Buffer.from(text).toString('base64')),
    decryptString: (cipher) => Buffer.from(cipher.toString().slice('ciphertext:'.length), 'base64').toString()
  }
  const host = createAiWriting({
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
