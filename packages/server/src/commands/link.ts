// `peernotes-server link <8 digits | "1234 5678">`.
//
// Joins an account using the standard code + approval flow: the server opens
// its core, calls account.link.join, prints "Waiting for approval…", and waits
// until the Personal space is writable and the account's shared spaces have
// opened. Exit codes: 0 ok, 2 bad input, 3 denied, 4 timeout, 5 not fresh.
//
// The CLI layer (src/cli.ts) parses argv; this function does the work so tests
// can drive it without a child process.

import fs from 'node:fs'
import { createRequire } from 'node:module'
import { loadConfig } from '../config.ts'
import { createLogger } from '../log.ts'
import type { Logger } from '../log.ts'
import { defaultDataDir, paths } from '../paths.ts'
import { createSecretsCodec, requireSecretKey } from '../secrets-codec.ts'
import type { SecretsCodec } from '../secrets-codec.ts'

const nodeRequire = createRequire(import.meta.url)

interface SpacesCoreConstructor {
  new (opts: {
    storageDir: string
    platform?: string
    secretsCodec?: SecretsCodec | null
    bootstrap?: string[]
  }): SpacesCoreInstance
}

interface SpacesCoreInstance {
  open(): Promise<void>
  close(): Promise<void>
  spaces: Map<string, { id: string; writable: boolean; _isPersonal?: boolean }>
  accountLinkJoin(params: { code: string; deviceName: string }): Promise<unknown>
  syncStatus(): Promise<Array<{ spaceId: string; name: string }>>
}

const SpacesCore = (nodeRequire('@peernotes/core') as { SpacesCore: SpacesCoreConstructor }).SpacesCore

export interface LinkArgs {
  code: string
  data?: string
  name?: string
  secretKeyFile?: string
}

export interface LinkContext {
  env?: NodeJS.ProcessEnv | Record<string, string | undefined>
  logger?: Logger
  /** Testnet bootstrap nodes (tests only); omitted in production for the real DHT. */
  bootstrap?: string[]
  /** Aborting stops `link` at its current stage (the CLI wires Ctrl-C to this); exit code 130. */
  signal?: AbortSignal
}

export interface LinkResult {
  code: number
  spaces?: string[]
}

const DENIED = new Set(['JOIN_DENIED'])
const TIMEOUT = new Set(['JOIN_TIMEOUT', 'CODE_NOT_FOUND'])
const NOT_FRESH = new Set(['NOT_FRESH'])
const BAD_INPUT = new Set(['INVALID_CODE'])

function exitCodeFor(err: unknown): number {
  const code = (err as { code?: string })?.code
  if (code && BAD_INPUT.has(code)) return 2
  if (code && DENIED.has(code)) return 3
  if (code && TIMEOUT.has(code)) return 4
  if (code && NOT_FRESH.has(code)) return 5
  return 2 // unknown error: treat as bad input/state
}

/**
 * Exit code for a failure of `core.open()` (pure, exported for tests). Known
 * core error codes keep their documented link code; an unreadable keystore
 * (wrong or missing secret key) is bad input (2); anything else is a plain
 * failure (1) rather than being rethrown.
 */
export function exitCodeForOpenError(err: unknown): number {
  const code = (err as { code?: string })?.code
  if (code === 'KEYSTORE_UNAVAILABLE') return 2
  if (code && (BAD_INPUT.has(code) || DENIED.has(code) || TIMEOUT.has(code) || NOT_FRESH.has(code)))
    return exitCodeFor(err)
  return 1
}

/** Resolves after `ms`, or as soon as `signal` aborts. */
function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(done, ms)
    function done() {
      clearTimeout(timer)
      signal?.removeEventListener('abort', done)
      resolve()
    }
    signal?.addEventListener('abort', done, { once: true })
  })
}

export async function run(args: LinkArgs, ctx: LinkContext = {}): Promise<LinkResult> {
  const env = ctx.env ?? process.env
  const logger = ctx.logger ?? createLogger({ level: 'info' })
  const dataDir =
    args.data ?? (env.PEERNOTES_DATA !== undefined && env.PEERNOTES_DATA !== '' ? env.PEERNOTES_DATA : defaultDataDir())
  const p = paths(dataDir)

  // Require an initialised data dir.
  let key
  try {
    key = requireSecretKey({ env, secretKeyFile: args.secretKeyFile, dataDir })
  } catch (err) {
    logger.log('error', 'link-not-initialised', { message: (err as Error).message })
    return { code: 2 }
  }

  const config = loadConfig({ dataDir, env: {} })
  const deviceName = args.name?.trim() || config.deviceName

  const core = new SpacesCore({
    storageDir: p.core,
    platform: 'server',
    secretsCodec: createSecretsCodec(key),
    bootstrap: ctx.bootstrap
  })

  const abort = new AbortController()
  const cancelled = () => abort.signal.aborted
  const onAbort = () => {
    core.close().catch(() => {})
  }
  abort.signal.addEventListener('abort', onAbort, { once: true })
  const onSigint = () => abort.abort()
  if (process.listenerCount('SIGINT') === 0) process.once('SIGINT', onSigint)
  const onExternalAbort = () => abort.abort()
  if (ctx.signal) {
    if (ctx.signal.aborted) abort.abort()
    else ctx.signal.addEventListener('abort', onExternalAbort, { once: true })
  }

  try {
    if (cancelled()) return { code: 130 }
    try {
      await core.open()
    } catch (err) {
      if (cancelled()) return { code: 130 }
      const code = exitCodeForOpenError(err)
      const message = (err as Error).message
      logger.log('error', 'link-open-failed', { code: String(code), message })
      process.stderr.write(message + '\n')
      return { code }
    }
    if (cancelled()) return { code: 130 }
    if (!fs.existsSync(p.config)) {
      logger.log('error', 'link-not-initialised', { message: 'run "peernotes-server init" first' })
      return { code: 2 }
    }

    logger.log('info', 'link-start', { dataDir })
    process.stdout.write('Waiting for approval on your other device…\n')

    try {
      await core.accountLinkJoin({ code: args.code, deviceName })
    } catch (err) {
      if (cancelled()) return { code: 130 }
      const code = exitCodeFor(err)
      const message = (err as Error).message
      logger.log('error', 'link-failed', { code: String(code), message })
      process.stderr.write(message + '\n')
      return { code }
    }

    if (cancelled()) return { code: 130 }

    // Approved: wait until the Personal space is writable and the space set has
    // settled (poll until stable, up to 5 min).
    const deadline = Date.now() + 5 * 60 * 1000
    let stableSince = 0
    let prevIds: string[] = []
    let ok = false
    while (Date.now() < deadline) {
      if (cancelled()) return { code: 130 }
      const writable = [...core.spaces.values()].filter((s) => s.writable)
      const personalWritable = writable.some((s) => s._isPersonal)
      const ids = writable.map((s) => s.id).sort()
      if (personalWritable && ids.length > 0 && ids.join(',') === prevIds.join(',')) {
        stableSince++
        if (stableSince >= 10) {
          ok = true
          break
        } // stable for 10 s
      } else {
        stableSince = 0
        prevIds = ids
      }
      await sleep(1000, abort.signal)
    }
    if (cancelled()) return { code: 130 }
    if (!ok) {
      logger.log('error', 'link-timeout', { message: 'timed out waiting for the account spaces to open' })
      return { code: 4 }
    }

    const status = await core.syncStatus()
    const names = status.map((s) => s.name).filter(Boolean)
    logger.log('info', 'link-done', { spaces: names.length })
    process.stdout.write('Linked as ' + deviceName + '. Spaces:\n' + names.map((n) => '  - ' + n).join('\n') + '\n')
    return { code: 0, spaces: names }
  } finally {
    process.removeListener('SIGINT', onSigint)
    ctx.signal?.removeEventListener('abort', onExternalAbort)
    abort.signal.removeEventListener('abort', onAbort)
    await core.close()
  }
}
