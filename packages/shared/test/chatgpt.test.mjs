import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, randomBytes, sign, verify, createPublicKey } from 'node:crypto'
import { test } from 'node:test'
import { AiError, createChatGPT, handwritingPrompt, listModels, runAi, testConnection } from '../src/ai.ts'

// Real RS256 signatures on local, disposable test identities. No live accounts or network.
const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const key = { ...publicKey.export({ format: 'jwk' }), kid: 'local', use: 'sig', alg: 'RS256' }
const issuer = 'https://auth.openai.com'
const api = 'https://api.openai.com/v1'
const endpoint = issuer + '/api/accounts/oauth/'
const redirectUri = 'http://127.0.0.1:43210/auth/callback'
const chosen = { provider: 'chatgpt', model: 'model-b', key: 'ignored', baseUrl: 'https://invalid.example' }
const json = (data, status = 200) => Response.json(data, { status })
const check = (code) => (error) => {
  assert.ok(error instanceof AiError)
  assert.equal(error.code, code)
  assert.doesNotMatch(JSON.stringify(error) + error.message, /secret|private|sentinel/)
  return true
}
function signed(data, header = { alg: 'RS256', kid: key.kid }) {
  const body = [header, data].map((value) => Buffer.from(JSON.stringify(value)).toString('base64url')).join('.')
  return body + '.' + sign('sha256', Buffer.from(body), privateKey).toString('base64url')
}
const delta = { type: 'response.output_text.delta', delta: 'Sample 🖊' }
const done = { type: 'response.completed', response: { status: 'completed' } }
function stream(...events) {
  const bytes = Buffer.from(events.map((event) => 'data: ' + JSON.stringify(event) + '\r\n\r\n').join(''))
  return new Response(
    new ReadableStream({
      start(controller) {
        for (const byte of bytes) controller.enqueue(Uint8Array.of(byte))
        controller.close()
      }
    })
  )
}

function fixture() {
  const calls = []
  const logins = []
  const issuances = []
  const hash = (s) => createHash('sha256').update(s).digest('base64url')
  let record = null
  const fake = {
    closed: 0,
    calls,
    logins,
    issuances,
    state: () => JSON.parse(record),
    clientId: 'oaiapp_first',
    callback: (url) => url,
    claims: {},
    token: {},
    response: () => stream(delta, done)
  }
  const platform = {
    read: async () => record,
    write: async (value) => {
      record = value
    },
    random: async () => randomBytes(32).toString('base64url'),
    sha256: async (value) => hash(value),
    verify: async (data, sig, n, e) =>
      verify(
        'sha256',
        Buffer.from(data),
        createPublicKey({ key: { n, e, kty: 'RSA' }, format: 'jwk' }),
        Buffer.from(sig, 'base64url')
      ),
    listen: async (state) => ({
      redirectUri,
      open: async (url) => {
        const query = Object.fromEntries(new URL(url).searchParams)
        logins.push({ url, query, state, host: fake.state().host })
        return fake.callback(redirectUri + '?state=' + state + '&code=private-code&client_id=' + fake.clientId)
      },
      close: () => fake.closed++
    }),
    fetch: async (url, init) => {
      calls.push({ url, ...init })
      if (url === issuer + '/.well-known/jwks.json') return json({ keys: [key] })
      if (url === endpoint + 'revoke') return fake.revoke?.() ?? new Response(null, { status: 200 })
      if (url === endpoint + 'token') {
        const params = Object.fromEntries(new URLSearchParams(init.body))
        const login = logins.at(-1).query
        issuances.push(params)
        if (params.grant_type === 'refresh_token' && fake.refresh) return fake.refresh()
        return json({
          token_type: 'Bearer',
          access_token: 'private-access-' + issuances.length,
          refresh_token: 'private-refresh-' + issuances.length,
          scope: login.scope,
          expires_in: 3600,
          id_token: signed(
            {
              iss: issuer,
              aud: params.client_id,
              sub: 'private-user',
              exp: Date.now() / 1000 + 3600,
              nonce: login.nonce,
              email: 'test@example.com',
              ...fake.claims
            },
            fake.header
          ),
          ...fake.token
        })
      }
      if (url === api + '/models')
        return json({
          models: [
            { slug: 'model-b', display_name: 'B', visibility: 'list' },
            { slug: 'hidden', visibility: 'hide' },
            { slug: 'model-a', visibility: 'list' }
          ]
        })
      if (url === api + '/responses') return fake.response()
      throw new Error('external request')
    }
  }
  const chatgpt = createChatGPT(platform)
  return Object.assign(fake, { chatgpt, platform, options: { fetch: platform.fetch, chatgpt }, hash })
}

test('ChatGPT plan registration, model names, one-page transcription and text writing use only official origins', async () => {
  const f = fixture()
  await assert.rejects(listModels(chosen, { fetch: f.options.fetch }), check('CHATGPT_SIGN_IN'))
  await assert.rejects(listModels(chosen, f.options), check('CHATGPT_SIGN_IN'))
  const status = await f.chatgpt.signIn()
  assert.equal(status.signedIn, true)
  assert.equal(status.firstSignIn, true)
  assert.equal(status.email, 'test@example.com')
  assert.doesNotMatch(JSON.stringify(status), /private|oaiapp_|urn:uuid|token/)
  assert.equal(f.closed, 1)
  const { url, query, state, host } = f.logins[0]
  assert.equal(url.split('?')[0], issuer + '/api/accounts/authorize')
  assert.match(host, /^urn:uuid:[0-9a-f-]{36}$/)
  assert.equal(query.ext_agent_host_id, host)
  assert.equal(query.client_id, 'dynamic_agent_client')
  assert.equal(query.agent_name_hint, 'PeerNotes')
  assert.equal(query.redirect_uri, redirectUri)
  assert.equal(query.resource, api)
  assert.equal(query.state, state)
  assert.notEqual(query.nonce, state)
  assert.equal(query.code_challenge_method, 'S256')
  assert.equal(query.code_challenge, f.hash(f.issuances[0].code_verifier))
  assert.deepEqual(f.issuances[0], {
    client_id: f.clientId,
    code: 'private-code',
    grant_type: 'authorization_code',
    redirect_uri: redirectUri,
    resource: api,
    code_verifier: f.issuances[0].code_verifier
  })
  assert.deepEqual(await testConnection(chosen, f.options), { models: ['model-b', 'model-a'] })
  assert.equal(f.chatgpt.modelName('model-b'), 'B')
  const image = 'data:image/png;base64,iVBORw0KGgoAAA=='
  assert.equal(await runAi(chosen, handwritingPrompt(image), f.options), delta.delta)
  const body = JSON.parse(f.calls.at(-1).body)
  assert.equal(f.calls.at(-1).url, api + '/responses')
  assert.deepEqual(body.input, [
    {
      role: 'user',
      content: [
        { type: 'input_text', text: 'Transcribe this page.' },
        { type: 'input_image', image_url: image }
      ]
    }
  ])
  await runAi(chosen, { system: 'proofread', user: 'line' }, f.options)
  assert.deepEqual(JSON.parse(f.calls.at(-1).body), {
    model: chosen.model,
    instructions: 'proofread',
    input: [{ role: 'user', content: 'line' }],
    stream: true,
    store: false
  })
  assert.ok(
    f.calls.every(
      (call) => call.redirect === 'error' && !call.url.includes('private') && !call.body?.includes('ignored')
    )
  )
  assert.ok(
    f.calls.every(
      (call) => call.headers.Authorization === (call.url.startsWith(api + '/') ? 'Bearer private-access-1' : undefined)
    )
  )
  const count = f.calls.length
  await assert.rejects(runAi(chosen, handwritingPrompt('https://invalid.example'), f.options), check('TOO_LONG'))
  await assert.rejects(
    runAi({ ...chosen, provider: 'openai' }, handwritingPrompt(image), f.options),
    check('MODEL_NOT_FOUND')
  )
  assert.equal(f.calls.length, count)
})

test('ChatGPT rejects invalid callbacks before exchange, malformed identity and missing plan scope', async () => {
  for (const mutate of [
    (url) => url + '&state=duplicate',
    (url) => url.replace('state=', 'state=bad'),
    (url) => url.replace('127.0.0.1', 'localhost'),
    (url) => url + '&iss=https://bad.example',
    (url) => url.split('&client_id=')[0],
    (url) => url.replace('oaiapp_first', 'dynamic_agent_client')
  ]) {
    const f = fixture()
    f.callback = mutate
    await assert.rejects(f.chatgpt.signIn(), check('CHATGPT_VERIFY'))
    assert.equal(f.calls.length, 0)
    assert.equal(f.closed, 1)
  }
  for (const claims of [
    { iss: 'bad' },
    { aud: 'another' },
    { exp: 1 },
    { nonce: 'other' },
    { sub: '' },
    { azp: 'different' }
  ]) {
    const f = fixture()
    f.claims = claims
    await assert.rejects(f.chatgpt.signIn(), check('CHATGPT_VERIFY'))
    assert.equal(f.state().profiles.length, 0)
  }
  const invalid = fixture()
  invalid.platform.verify = async () => false
  await assert.rejects(invalid.chatgpt.signIn(), check('CHATGPT_VERIFY'))
  const f = fixture()
  f.token.scope = 'openid email'
  await assert.rejects(f.chatgpt.signIn(), check('CHATGPT_PLAN'))
  await assert.rejects(listModels(chosen, f.options), check('CHATGPT_PLAN'))
  assert.equal(f.calls.length, 2)
  delete f.token.scope
  await f.chatgpt.signIn()
  assert.equal(f.logins.at(-1).query.prompt, 'consent')
})

test('ChatGPT keeps separate account registrations, verifies returning identity, and clears secrets even on revocation failure', async () => {
  const f = fixture()
  const first = await f.chatgpt.signIn()
  const client = createChatGPT(f.platform)
  f.claims.sub = 'different'
  await assert.rejects(client.signIn(), check('CHATGPT_VERIFY'))
  assert.equal(f.state().profiles[0].credentials.access_token, 'private-access-1')
  f.clientId = 'oaiapp_second'
  const second = await client.signIn(undefined, true)
  assert.equal(second.accounts.length, 2)
  assert.notEqual(second.accounts[0].label, second.accounts[1].label)
  assert.notEqual(first.activeId, second.activeId)
  await client.signOut()
  assert.equal(f.calls.at(-1).url, endpoint + 'revoke')
  assert.deepEqual(Object.fromEntries(new URLSearchParams(f.calls.at(-1).body)), {
    client_id: f.clientId,
    token_type_hint: 'refresh_token',
    token: 'private-refresh-3'
  })
  assert.equal(f.state().profiles[1].credentials, undefined)
  f.clientId = 'oaiapp_first'
  delete f.claims.sub
  await client.signIn(undefined, first.activeId)
  assert.equal(f.logins.at(-1).query.client_id, f.clientId)
  assert.equal(f.logins.at(-1).query.agent_name_hint, undefined)
  assert.equal(f.logins.at(-1).host, f.logins[0].host)
  assert.equal(typeof f.logins.at(-1).query.id_token_hint, 'string')
  f.revoke = () => json({}, 403)
  await assert.rejects(client.signOut(), check('CHATGPT_SIGN_OUT'))
  assert.equal(f.state().profiles[0].credentials, undefined)
  await client.signIn()
  assert.equal(f.logins.at(-1).query.id_token_hint, undefined)
  assert.equal(f.logins.at(-1).query.client_id, f.clientId)
  assert.equal(new Set(f.logins.map((l) => l.state)).size, f.logins.length)
})

test('ChatGPT serializes token rotation, persists the new grant, and forgets a revoked refresh token', async () => {
  const f = fixture()
  f.token.expires_in = 1
  await f.chatgpt.signIn()
  f.token.expires_in = 3600
  await Promise.all([listModels(chosen, f.options), listModels(chosen, f.options)])
  assert.equal(f.issuances.length, 2)
  assert.deepEqual(f.issuances[1], {
    grant_type: 'refresh_token',
    client_id: f.clientId,
    refresh_token: 'private-refresh-1',
    resource: api
  })
  assert.equal(f.state().profiles[0].credentials.refresh_token, 'private-refresh-2')
  assert.equal(f.calls.at(-1).headers.Authorization, 'Bearer private-access-2')
  const expired = fixture()
  expired.token.expires_in = 1
  await expired.chatgpt.signIn()
  expired.refresh = () => json({ error: 'invalid_grant' }, 400)
  await assert.rejects(listModels(chosen, expired.options), check('CHATGPT_SIGN_IN'))
  assert.equal(expired.state().profiles[0].credentials, undefined)
})

test('ChatGPT discards partial output, enforces cancellation, and never exposes diagnostics', async () => {
  const f = fixture()
  await f.chatgpt.signIn()
  const prompt = { user: 'private', system: 'private' }
  for (const [response, code] of [
    [() => stream(delta), 'CUT_OFF'],
    [() => stream(delta, { type: 'response.refusal.done' }, done), 'REFUSED'],
    [() => stream(delta, { type: 'response.incomplete' }), 'CUT_OFF'],
    [() => stream({ ...delta, delta: 'private-access-1' }, done), 'SERVER'],
    [
      () =>
        stream(delta, {
          type: 'response.failed',
          response: { error: { code: 'subscription_sharing_usage_limit_exceeded' } }
        }),
      'CHATGPT_LIMIT'
    ],
    [() => json({ detail: 'private' }, 403), 'CHATGPT_PLAN'],
    [() => ({ ...json({}), redirected: true }), 'BAD_ADDRESS'],
    [
      () => {
        throw Error('private')
      },
      'OFFLINE'
    ]
  ]) {
    f.response = response
    await assert.rejects(runAi(chosen, prompt, f.options), check(code))
  }
  f.response = () => new Promise(() => {})
  await assert.rejects(runAi(chosen, prompt, { ...f.options, timeoutMs: 10 }), check('TIMEOUT'))
  const pending = runAi(chosen, prompt, f.options)
  await f.chatgpt.signOut()
  await assert.rejects(pending, check('CANCELLED'))
})

test('ChatGPT never sends a pending request to a newly selected account or after cancellation during renewal', async () => {
  const f = fixture()
  await f.chatgpt.signIn()
  const prompt = { system: 'proofread', user: 'private' }
  const switching = f.chatgpt.signIn()
  await assert.rejects(runAi(chosen, prompt, f.options), check('CANCELLED'))
  await switching
  assert.equal(
    f.calls.some((call) => call.url === api + '/responses'),
    false
  )

  const expiring = fixture()
  expiring.token.expires_in = 1
  await expiring.chatgpt.signIn()
  const renewal = Promise.withResolvers()
  const entered = Promise.withResolvers()
  expiring.refresh = () => {
    entered.resolve()
    return renewal.promise
  }
  const controller = new AbortController()
  const request = runAi(chosen, prompt, { ...expiring.options, signal: controller.signal })
  await entered.promise
  controller.abort()
  renewal.resolve(json({ error: 'invalid_grant' }, 400))
  await assert.rejects(request, check('CANCELLED'))
  await expiring.chatgpt.status()
  assert.equal(
    expiring.calls.some((call) => call.url === api + '/responses'),
    false
  )
})

test('ChatGPT requires protected storage before opening a browser and rejects redirected token replies', async () => {
  const f = fixture()
  f.platform.write = async () => {
    throw Error('private')
  }
  await assert.rejects(f.chatgpt.signIn(), check('CHATGPT_STORAGE'))
  assert.equal(f.logins.length, 0)
  const redirected = fixture()
  redirected.platform.fetch = async () => ({ status: 302 })
  await assert.rejects(redirected.chatgpt.signIn(), check('BAD_ADDRESS'))
  assert.equal(redirected.state().profiles.length, 0)
})
