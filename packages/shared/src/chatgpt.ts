// ChatGPT plan access for local open-source clients. The privileged platform
// owns OS credentials, native crypto and a short-lived loopback listener.
// https://developers.openai.com/siwc/token-sharing-open-source
import { z } from 'zod'
import { AiError } from './ai-error'
import type { AiFetch, AiPrompt, AiRequestOptions } from './ai'
import { planError, readCompletion, responseBody } from './chatgpt-responses'

const issuer = 'https://auth.openai.com'
const api = 'https://api.openai.com/v1'
const accounts = issuer + '/api/accounts'
const registration = 'dynamic_agent_client'
const direct = 'chatgpt.tokens.use.direct'
const scopes = 'openid profile email offline_access resource.invoke ' + direct

export interface ChatGPTPlatform {
  fetch: AiFetch
  /** Atomic, protected device storage. Never use an ordinary preferences file. */
  read(): Promise<string | null>
  write(value: string): Promise<void>
  /** 32 random bytes and S256 digest respectively, base64url without padding. */
  random(): Promise<string>
  sha256(value: string): Promise<string>
  /** Verify RS256 with the given public RSA modulus and exponent. */
  verify(data: string, signature: string, n: string, e: string): Promise<boolean>
  listen(
    state: string,
    signal: AbortSignal
  ): Promise<{
    redirectUri: string
    open(url: string): Promise<string>
    close(): void
  }>
}

export interface ChatGPTStatus {
  signedIn: boolean
  canReconnect: boolean
  accounts: { id: string; label: string }[]
  activeId?: string
  email?: string
  firstSignIn?: boolean
}

export interface ChatGPTClient {
  signIn(signal?: AbortSignal, newAccount?: boolean | string): Promise<ChatGPTStatus>
  signOut(all?: boolean): Promise<void>
  status(): Promise<ChatGPTStatus>
  models(options: AiRequestOptions): Promise<string[]>
  modelName(id: string): string
  complete(model: string | undefined, prompt: AiPrompt, options: AiRequestOptions): Promise<string>
}

const clientId = z
  .string()
  .regex(/^[A-Za-z0-9_-]{1,256}$/)
  .refine((id) => id !== registration)
const token = z
  .string()
  .min(1)
  .max(65536)
  .regex(/^[\x21-\x7e]+$/)
const grant = z.object({
  token_type: z.string().regex(/^Bearer$/i),
  access_token: token,
  expires_in: z.number().positive().max(86400),
  scope: z.string(),
  refresh_token: token.optional(),
  id_token: token.optional()
})
const account = z.object({
  clientId,
  subject: z.string().min(1),
  email: z.string().optional(),
  credentials: grant.extend({ expires: z.number(), id_token: token }).optional()
})
const saved = z.object({
  host: z.string().regex(/^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/),
  active: z.number().int().nonnegative(),
  profiles: z.array(account),
  welcomed: z.boolean()
})
type Profile = z.infer<typeof account>
type State = z.infer<typeof saved>

function enabled(profile?: Profile) {
  return !!profile?.credentials?.scope.split(/\s+/).includes(direct)
}

function statusOf(state: State | null): ChatGPTStatus {
  const current = state?.profiles[state.active]
  return {
    signedIn:
      enabled(current) &&
      !!current?.credentials &&
      (current.credentials.expires > Date.now() || !!current.credentials.refresh_token),
    email: current?.email,
    canReconnect: !!current,
    activeId: state && current ? String(state.active) : undefined,
    accounts:
      state?.profiles.map(({ email }, i) => ({
        id: String(i),
        label: (email || 'ChatGPT account') + ' · ' + (i + 1)
      })) ?? []
  }
}

function check(signal: AbortSignal) {
  if (signal.aborted) throw new AiError('CANCELLED')
}

function form(params: Record<string, string>) {
  return Object.entries(params)
    .map(([key, value]) => key + '=' + encodeURIComponent(value))
    .join('&')
}

function callback(uri: string, raw: string, state: string, prior?: string) {
  if (!raw.startsWith(uri + '?') || raw.includes('#') || raw.length > 16384) throw new AiError('CHATGPT_VERIFY')
  const fields = new Map<string, string>()
  const decode = (text: string) => decodeURIComponent(text.replace(/\+/g, ' '))
  for (const pair of raw.slice(uri.length + 1).split('&')) {
    const at = pair.indexOf('=')
    if (at <= 0) throw new AiError('CHATGPT_VERIFY')
    const key = decode(pair.slice(0, at))
    if (fields.has(key)) throw new AiError('CHATGPT_VERIFY')
    fields.set(key, decode(pair.slice(at + 1)))
  }
  if (fields.get('state') !== state || (fields.has('iss') && fields.get('iss') !== issuer))
    throw new AiError('CHATGPT_VERIFY')
  if (fields.has('error')) throw new AiError(fields.get('error') === 'access_denied' ? 'CANCELLED' : 'CHATGPT_VERIFY')
  const id = clientId.parse(fields.get('client_id') ?? prior)
  if (prior && id !== prior) throw new AiError('CHATGPT_VERIFY')
  return { client_id: id, code: token.parse(fields.get('code')) }
}

// Hermes and Node both support Uint8Array. Do not require Buffer or atob.
function bytes(value: string) {
  if (!/^[\w-]+$/.test(value) || value.length % 4 === 1) throw new AiError('CHATGPT_VERIFY')
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
  const out = new Uint8Array(Math.floor((value.length * 6) / 8))
  let bits = 0,
    held = 0,
    at = 0
  for (const c of value) {
    held = (held << 6) | alphabet.indexOf(c)
    bits += 6
    if (bits >= 8) {
      bits -= 8
      out[at++] = held >> bits
    }
  }
  return out
}

function hostId(random: string) {
  const id = bytes(random).slice(0, 16)
  id[6] = (id[6] & 15) | 64
  id[8] = (id[8] & 63) | 128
  const hex = Array.from(id, (b) => b.toString(16).padStart(2, '0')).join('')
  return (
    'urn:uuid:' + [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-')
  )
}

async function request(fetch: AiFetch, url: string, signal: AbortSignal, body?: string, bearer?: string) {
  check(signal)
  const headers: Record<string, string> = {}
  if (bearer) headers.Authorization = 'Bearer ' + bearer
  if (body) headers['Content-Type'] = bearer ? 'application/json' : 'application/x-www-form-urlencoded'
  let result
  try {
    result = await fetch(url, {
      signal,
      redirect: 'error',
      headers,
      method: body ? 'POST' : 'GET',
      ...(body && { body })
    })
  } catch (error) {
    check(signal)
    throw error instanceof AiError ? error : new AiError('OFFLINE')
  }
  check(signal)
  if (result.redirected || (result.status >= 300 && result.status < 400)) throw new AiError('BAD_ADDRESS')
  return result
}

// Signature keys and issuer are bound to OpenAI's published metadata. Ignore
// URL hints in the callback, JWT and response, including jku and x5u.
async function identity(platform: ChatGPTPlatform, signal: AbortSignal, jwt: string, id: string, nonce?: string) {
  const decode = (part: string) => JSON.parse(new TextDecoder().decode(bytes(part)))
  const parts = jwt.split('.')
  if (parts.length !== 3 || !/^[\w-]+$/.test(parts[2])) throw new AiError('CHATGPT_VERIFY')
  const header = decode(parts[0])
  if (header.alg !== 'RS256' || typeof header.kid !== 'string' || !header.kid || header.crit !== undefined)
    throw new AiError('CHATGPT_VERIFY')
  const response = await request(platform.fetch, issuer + '/.well-known/jwks.json', signal)
  if (response.status !== 200) throw new AiError('CHATGPT_VERIFY')
  const jwks = z.object({ keys: z.array(z.looseObject({ kid: z.string().optional() })) }).parse(await response.json())
  const key = jwks.keys.find((k) => k.kid === header.kid)
  if (
    !key ||
    key.kty !== 'RSA' ||
    (key.use !== undefined && key.use !== 'sig') ||
    (key.alg !== undefined && key.alg !== 'RS256') ||
    typeof key.n !== 'string' ||
    typeof key.e !== 'string' ||
    !(await platform.verify(parts[0] + '.' + parts[1], parts[2], key.n, key.e))
  )
    throw new AiError('CHATGPT_VERIFY')
  const claims = decode(parts[1])
  const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud]
  const now = Date.now() / 1000
  if (
    claims.iss !== issuer ||
    !audiences.includes(id) ||
    ((audiences.length > 1 || claims.azp !== undefined) && claims.azp !== id) ||
    typeof claims.exp !== 'number' ||
    !Number.isFinite(claims.exp) ||
    claims.exp <= now ||
    (claims.nbf !== undefined && (typeof claims.nbf !== 'number' || claims.nbf > now)) ||
    (nonce && claims.nonce !== nonce) ||
    typeof claims.sub !== 'string' ||
    !claims.sub
  )
    throw new AiError('CHATGPT_VERIFY')
  const email = typeof claims.email === 'string' && /^[^\s@]+@[^\s@]+$/.test(claims.email) ? claims.email : undefined
  return { subject: claims.sub as string, email }
}

async function exchange(
  platform: ChatGPTPlatform,
  signal: AbortSignal,
  params: Record<string, string>,
  prior?: Profile,
  nonce?: string
): Promise<Profile> {
  const response = await request(platform.fetch, accounts + '/oauth/token', signal, form({ ...params, resource: api }))
  const json = await response.json().catch(() => null)
  if (response.status !== 200) {
    const failure = z.object({ error: z.string() }).safeParse(json)
    if (
      failure.success &&
      [
        'invalid_grant',
        'invalid_refresh_token',
        'token_expired',
        'refresh_token_expired',
        'refresh_token_invalidated',
        'refresh_token_reused'
      ].includes(failure.data.error)
    )
      throw new AiError('CHATGPT_SIGN_IN')
    throw new AiError('SERVER')
  }
  const fresh = grant.parse(json)
  const claims = fresh.id_token ? await identity(platform, signal, fresh.id_token, params.client_id, nonce) : undefined
  if (prior && claims && claims.subject !== prior.subject) throw new AiError('CHATGPT_VERIFY')
  if (nonce && !claims) throw new AiError('CHATGPT_VERIFY')
  const idToken = fresh.id_token ?? prior?.credentials?.id_token
  const subject = claims?.subject ?? prior?.subject
  if (!idToken || !subject) throw new AiError('CHATGPT_VERIFY')
  if (fresh.scope.split(/\s+/).includes('offline_access') && !fresh.refresh_token) throw new AiError('CHATGPT_VERIFY')
  return {
    clientId: params.client_id,
    subject,
    email: claims?.email ?? prior?.email,
    credentials: { ...fresh, id_token: idToken, expires: Date.now() + fresh.expires_in * 1000 }
  }
}

async function revoke(platform: ChatGPTPlatform, profile: Profile) {
  const refresh = profile.credentials?.refresh_token
  if (!refresh) return true
  const body = form({ client_id: profile.clientId, token_type_hint: 'refresh_token', token: refresh })
  // Fixed revocation_endpoint from OpenAI discovery. Never send a credential to
  // an endpoint chosen by a provider config, redirect or stored account.
  for (let attempt = 0; attempt < 2; attempt++) {
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 4000)
    try {
      const response = await request(platform.fetch, accounts + '/oauth/revoke', controller.signal, body)
      if (response.status < 500) return response.status === 200
    } catch {
      // Offline or timed out. One bounded retry before local-only sign out.
    } finally {
      clearTimeout(timeout)
    }
    if (!attempt) await new Promise((resolve) => setTimeout(resolve, 350))
  }
  return false
}

export function createChatGPT(platform: ChatGPTPlatform): ChatGPTClient {
  const names = new Map<string, string>()
  // One per device profile. Serialize read/modify/write, including refresh
  // token rotation. Do not hold the lock over a model request or inference.
  let tail = Promise.resolve()
  let accountChanges = 0
  const controllers = new Set<AbortController>()
  function serial<T>(fn: () => Promise<T>) {
    const task = tail.then(fn)
    tail = task.then(
      () => {},
      () => {}
    )
    return task
  }

  async function load() {
    try {
      const raw = await platform.read()
      return raw === null ? null : saved.parse(JSON.parse(raw))
    } catch {
      throw new AiError('CHATGPT_STORAGE')
    }
  }

  async function save(state: State) {
    try {
      await platform.write(JSON.stringify(saved.parse(state)))
    } catch {
      throw new AiError('CHATGPT_STORAGE')
    }
  }

  function stop() {
    for (const c of controllers) c.abort()
    names.clear()
  }

  // Do not queue an inference behind a browser prompt. Its recipient may
  // change before a user has had a chance to renew sharing consent.
  async function changeAccount<T>(change: () => Promise<T>) {
    accountChanges++
    stop()
    try {
      return await change()
    } finally {
      accountChanges--
    }
  }

  async function run<T>(
    signal: AbortSignal | undefined,
    ms: number,
    task: (current: AbortSignal) => Promise<T>
  ): Promise<T> {
    const c = new AbortController()
    const abort = () => c.abort()
    if (signal?.aborted) throw new AiError('CANCELLED')
    controllers.add(c)
    signal?.addEventListener('abort', abort, { once: true })
    let timedOut = false
    const timeout = setTimeout(() => {
      timedOut = true
      abort()
    }, ms)
    try {
      const cancelled = new Promise<never>((_, reject) =>
        c.signal.addEventListener('abort', () => reject(new AiError('CANCELLED')), { once: true })
      )
      return await Promise.race([task(c.signal), cancelled])
    } catch (error) {
      if (c.signal.aborted) throw new AiError(timedOut ? 'TIMEOUT' : 'CANCELLED')
      throw error instanceof AiError ? error : new AiError('SERVER')
    } finally {
      clearTimeout(timeout)
      signal?.removeEventListener('abort', abort)
      controllers.delete(c)
    }
  }

  async function authorize(signal: AbortSignal, selection: boolean | string) {
    check(signal)
    let state = await load()
    if (!state) {
      state = { host: hostId(await platform.random()), profiles: [], active: 0, welcomed: false }
      check(signal)
      await save(state)
    }
    const index =
      typeof selection === 'string' ? state.profiles.findIndex((_, i) => String(i) === selection) : state.active
    if (index < 0) throw new AiError('CHATGPT_VERIFY')
    const prior = selection === true ? undefined : state.profiles[index]
    const [csrf, nonce, verifier] = await Promise.all([platform.random(), platform.random(), platform.random()])
    const challenge = await platform.sha256(verifier)
    if ([csrf, nonce, verifier, challenge].some((v) => !/^[\w-]{43}$/.test(v))) throw new AiError('CHATGPT_VERIFY')
    check(signal)
    const listener = await platform.listen(csrf, signal)
    const uri = listener.redirectUri
    let result: ReturnType<typeof callback>
    try {
      check(signal)
      const port = /^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})\/auth\/callback$/.exec(uri)
      if (!port || Number(port[1]) > 65535) throw new AiError('CHATGPT_VERIFY')
      const params = form({
        response_type: 'code',
        scope: scopes,
        resource: api,
        redirect_uri: uri,
        state: csrf,
        nonce,
        code_challenge_method: 'S256',
        code_challenge: challenge,
        ext_agent_host_id: state.host,
        client_id: prior?.clientId ?? registration,
        ...(!prior && { agent_name_hint: 'PeerNotes' }),
        ...(prior?.credentials && { id_token_hint: prior.credentials.id_token }),
        ...(prior?.credentials && !enabled(prior) && { prompt: 'consent' })
      })
      const raw = await listener.open(accounts + '/authorize?' + params)
      check(signal)
      result = callback(uri, raw, csrf, prior?.clientId)
      if (!prior && state.profiles.some((p) => p.clientId === result.client_id)) throw new AiError('CHATGPT_VERIFY')
    } finally {
      listener.close()
    }
    const profile = await exchange(
      platform,
      signal,
      { ...result, grant_type: 'authorization_code', redirect_uri: uri, code_verifier: verifier },
      prior,
      nonce
    )
    check(signal)
    const firstSignIn = !state.welcomed && enabled(profile)
    state.active = prior ? index : state.profiles.length
    state.profiles[state.active] = profile
    state.welcomed ||= firstSignIn
    await save(state)
    if (!enabled(profile)) throw new AiError('CHATGPT_PLAN')
    return { ...statusOf(state), firstSignIn }
  }

  async function access(signal: AbortSignal) {
    const state = await load()
    const profile = state?.profiles[state.active]
    const credentials = profile?.credentials
    if (!state || !profile || !credentials) throw new AiError('CHATGPT_SIGN_IN')
    if (!enabled(profile)) throw new AiError('CHATGPT_PLAN')
    if (credentials.expires > Date.now() + 30000) return credentials.access_token
    if (!credentials.refresh_token) throw new AiError('CHATGPT_SIGN_IN')
    check(signal)
    try {
      const refreshed = await exchange(
        platform,
        signal,
        { client_id: profile.clientId, grant_type: 'refresh_token', refresh_token: credentials.refresh_token },
        profile
      )
      state.profiles[state.active] = refreshed
      await save(state)
      if (!enabled(refreshed)) throw new AiError('CHATGPT_PLAN')
      return refreshed.credentials!.access_token
    } catch (error) {
      if (error instanceof AiError && error.code === 'CHATGPT_SIGN_IN') {
        delete profile.credentials
        await save(state)
      }
      throw error
    }
  }

  function invoke<T>(
    options: AiRequestOptions,
    body: string | undefined,
    read: (response: Awaited<ReturnType<AiFetch>>, signal: AbortSignal, bearer: string) => Promise<T>
  ) {
    return run(options.signal, options.timeoutMs ?? 300000, async (signal) => {
      if (accountChanges) throw new AiError('CANCELLED')
      const bearer = await serial(() => access(signal))
      check(signal)
      const response = await request(options.fetch, api + (body ? '/responses' : '/models'), signal, body, bearer)
      if (response.status !== 200) {
        const error = z
          .object({ error: z.object({ code: z.string() }) })
          .safeParse(await response.json().catch(() => null))
        throw planError(response.status, error.success ? error.data.error.code : undefined)
      }
      return read(response, signal, bearer)
    })
  }

  return {
    status: () => serial(async () => statusOf(await load())),
    signIn(signal, selection = false) {
      return changeAccount(() =>
        run(signal, 300000, (current) =>
          serial(async () => {
            try {
              return await authorize(current, selection)
            } catch (error) {
              throw error instanceof AiError ? error : new AiError('CHATGPT_VERIFY')
            }
          })
        )
      )
    },
    signOut(all = false) {
      return changeAccount(() =>
        serial(async () => {
          const state = await load()
          if (!state) return
          const profiles = all ? state.profiles : state.profiles.slice(state.active, state.active + 1)
          const revoked = await Promise.all(profiles.map((profile) => revoke(platform, profile)))
          for (const profile of profiles) delete profile.credentials
          await save(state)
          if (!revoked.every(Boolean)) throw new AiError('CHATGPT_SIGN_OUT')
        })
      )
    },
    models: (options) =>
      invoke(options, undefined, async (response, signal, bearer) => {
        const catalog = z
          .object({
            models: z.array(
              z.object({
                visibility: z.string().optional(),
                slug: z.string().optional(),
                display_name: z.string().optional()
              })
            )
          })
          .parse(await response.json())
        check(signal)
        names.clear()
        for (const { slug, display_name, visibility } of catalog.models) {
          if (visibility === 'list' && slug?.trim() && !slug.includes(bearer) && !display_name?.includes(bearer))
            names.set(slug, display_name?.trim() || slug)
        }
        if (!names.size) throw new AiError('MODEL_NOT_FOUND')
        return [...names.keys()]
      }),
    modelName: (id) => names.get(id) ?? id,
    complete: (model, prompt, options) =>
      invoke(options, responseBody(model, prompt), async (response, signal, bearer) => {
        const text = await readCompletion(response, signal)
        if (text.includes(bearer)) throw new AiError('SERVER')
        return text
      })
  }
}
