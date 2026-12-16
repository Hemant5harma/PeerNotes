// `peernotes-server run`: single-instance lock, open
// the runtime, log `ready`, then wait for SIGTERM/SIGINT to shut down cleanly
// (ordered close with a 10 s timeout). A second signal forces exit 1. A fatal
// error logs and exits 1 so systemd/Docker restart it. An unlinked data dir
// (never linked, logged out, or erased remotely) exits EXIT_UNLINKED instead,
// which the systemd unit lists in RestartPreventExitStatus. SIGHUP re-runs
// discovery as a "kick".

import fs from 'node:fs'
import { resolveLogLevel } from './../config.ts'
import { createLogger } from './../log.ts'
import type { Logger } from './../log.ts'
import { assertDataDirSafe, defaultDataDir, paths } from './../paths.ts'
import { startServer } from './../runtime.ts'
import { acquireLock } from './../lock.ts'

export { acquireLock }

export interface RunArgs {
  data?: string
  secretKeyFile?: string
}

export interface RunContext {
  env?: NodeJS.ProcessEnv | Record<string, string | undefined>
  logger?: Logger
  /** Testnet bootstrap (tests only). */
  bootstrap?: string[]
  /** Runtime factory (injectable for tests). */
  startRuntime?: typeof startServer
  /** Signal handler abstraction for tests. */
  signals?: { on(name: 'SIGTERM' | 'SIGINT' | 'SIGHUP', fn: () => void): void }
  /** Process-level fatal error hooks (injectable for tests). */
  fatalEvents?: {
    on(name: 'uncaughtException' | 'unhandledRejection', fn: (err: unknown) => void): void
    off(name: 'uncaughtException' | 'unhandledRejection', fn: (err: unknown) => void): void
  }
}

export interface RunResult {
  code: number
}

const CLOSE_TIMEOUT_MS = 10_000

/** Exit code when there is no linked account to serve (EX_CONFIG); restarting cannot help. */
export const EXIT_UNLINKED = 78

/**
 * Acquire the single-instance lock. Refuses when a live, different pid holds
 * it; replaces a stale (dead-pid) or malformed lock.
 */

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('close timed out')), ms)
    promise.then(
      (v) => {
        clearTimeout(timer)
        resolve(v)
      },
      (e) => {
        clearTimeout(timer)
        reject(e)
      }
    )
  })
}

export async function run(args: RunArgs = {}, ctx: RunContext = {}): Promise<RunResult> {
  const env = ctx.env ?? process.env
  const dataDir =
    args.data ?? (env.PEERNOTES_DATA !== undefined && env.PEERNOTES_DATA !== '' ? env.PEERNOTES_DATA : defaultDataDir())
  const p = paths(dataDir)
  const signals = ctx.signals ?? process

  // Log level from the resolved config (docs/self-hosting/server.md: server.json "logLevel"
  // / env PEERNOTES_LOG_LEVEL, default 'info'), announced at debug so the
  // effective level is visible in the logs.
  const logLevel = resolveLogLevel({ dataDir, env })
  const log = ctx.logger ?? createLogger({ level: logLevel })
  log.log('debug', 'run-start', { dataDir, logLevel })

  // 0. Refuse a world-writable data directory before touching anything in it
  //    (spec "Server secrets encryption"); same fatal event/exit code as below.
  try {
    assertDataDirSafe(dataDir)
  } catch (err) {
    log.log('error', 'fatal', { message: err instanceof Error ? err.message : String(err) })
    return { code: 1 }
  }

  // 1. Single-instance lock (pid + start time).
  let acquired = false
  const lockResult = acquireLock(p.lock, process.pid)
  if (!lockResult.ok) {
    log.log('error', 'run-locked', { message: `${lockResult.reason} (${p.lock})` })
    return { code: 1 }
  }
  acquired = true

  let runtime: Awaited<ReturnType<typeof startServer>> | null = null

  // Fatal process errors (design section 4, point 5): log `fatal` through the redacting
  // logger, attempt the normal ordered close within the shutdown timeout, exit 1.
  const fatalEvents = ctx.fatalEvents ?? process
  let fatalHandled = false
  let resolveFatal: (r: RunResult) => void = () => {}
  const fatalPromise = new Promise<RunResult>((resolve) => {
    resolveFatal = resolve
  })
  const onFatal = (err: unknown) => {
    if (fatalHandled) return
    fatalHandled = true
    log.log('error', 'fatal', { message: err instanceof Error ? err.message : String(err) })
    const rt = runtime
    withTimeout(rt ? rt.close() : Promise.resolve(), CLOSE_TIMEOUT_MS)
      .catch(() => {})
      .then(() => resolveFatal({ code: 1 }))
  }
  const onUncaught = (err: unknown) => onFatal(err)
  const onRejection = (reason: unknown) => onFatal(reason)
  fatalEvents.on('uncaughtException', onUncaught)
  fatalEvents.on('unhandledRejection', onRejection)

  const main = async (): Promise<RunResult> => {
    try {
      runtime = await (ctx.startRuntime ?? startServer)({
        dataDir,
        env,
        bootstrap: ctx.bootstrap,
        logger: log,
        secretKeyFile: args.secretKeyFile
      })

      const status = await runtime.status()
      log.log('info', 'ready', { spaces: status.spaces.length, peers: status.peers })

      // 2. Block until a shutdown signal.
      return await new Promise<RunResult>((resolve) => {
        let shuttingDown = false

        const shutdown = (signal: string, code = 0) => {
          if (shuttingDown) {
            log.log('error', 'forced-exit', { signal })
            process.exit(1)
          }
          shuttingDown = true
          const rt = runtime
          log.log('info', 'shutdown', { signal })
          withTimeout(rt ? rt.close() : Promise.resolve(), CLOSE_TIMEOUT_MS)
            .then(() => {
              try {
                fs.rmSync(p.lock, { force: true })
              } catch {
                // The finalizer retries lock removal.
              }
              resolve({ code })
            })
            .catch(() => {
              resolve({ code: 1 })
            })
        }

        signals.on('SIGTERM', () => shutdown('SIGTERM'))
        signals.on('SIGINT', () => shutdown('SIGINT'))
        signals.on('SIGHUP', () => {
          if (runtime) runtime.resume().catch(() => {})
        })
        // Logged out (or erased remotely): the data is gone, so stop like on SIGTERM,
        // with the exit code that tells the supervisor not to restart.
        if (runtime) runtime.erased.then(() => shutdown('logout', EXIT_UNLINKED))
      })
    } catch (err) {
      log.log('error', 'fatal', { message: err instanceof Error ? err.message : String(err) })
      return { code: (err as { code?: unknown } | null)?.code === 'NOT_LINKED' ? EXIT_UNLINKED : 1 }
    }
  }

  try {
    return await Promise.race([main(), fatalPromise])
  } finally {
    fatalEvents.off('uncaughtException', onUncaught)
    fatalEvents.off('unhandledRejection', onRejection)
    if (acquired && fs.existsSync(p.lock)) {
      try {
        fs.rmSync(p.lock, { force: true })
      } catch {
        // A failed removal may leave the instance lock behind.
      }
    }
  }
}
