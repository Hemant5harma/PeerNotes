/**
 * `peernotes-server logout [--yes] [--force]`.
 *
 * Removes this server from its account and erases its data. A running service
 * does it through the control socket and then stops; otherwise the command opens
 * the engine on the data directory itself.
 *
 * Exit codes: 0 logged out, 1 cancelled or failed, 3 no other device received the
 * removal (nothing erased; rerun with --force), 4 this is the account's only
 * device (nothing erased; rerun with --force to erase it anyway).
 */
import readline from 'node:readline'
import { request, ControlError } from '../control.ts'
import { defaultDataDir, paths } from '../paths.ts'
import { acquireLock } from '../lock.ts'
import fs from 'node:fs'

export interface LogoutArgs {
  data?: string
  yes?: boolean
  force?: boolean
}

export interface LogoutContext {
  env?: NodeJS.ProcessEnv | Record<string, string | undefined>
  /** Ask the operator; resolves to what they typed. Tests replace it. */
  ask?: (question: string) => Promise<string>
  out?: (line: string) => void
  err?: (line: string) => void
  /** Opens the engine when no service is running (tests inject a testnet). */
  startServer?: (
    dataDir: string
  ) => Promise<{ logout(params: { force?: boolean }): Promise<object>; close(): Promise<void> }>
}

type LogoutResult = { erased?: boolean; lastDevice?: boolean; removalDelivered?: boolean }

function defaultAsk(question: string): Promise<string> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
  return new Promise((resolve) =>
    rl.question(question, (answer) => {
      rl.close()
      resolve(answer)
    })
  )
}

export async function run(args: LogoutArgs = {}, ctx: LogoutContext = {}): Promise<number> {
  const env = ctx.env ?? process.env
  const out = ctx.out ?? ((line: string) => console.log(line))
  const err = ctx.err ?? ((line: string) => console.error(line))
  const dataDir =
    args.data ?? (env.PEERNOTES_DATA !== undefined && env.PEERNOTES_DATA !== '' ? env.PEERNOTES_DATA : defaultDataDir())
  const p = paths(dataDir)

  if (!args.yes) {
    const answer = await (ctx.ask ?? defaultAsk)(
      'This removes the server from your account and erases its notes and keys. Type "logout" to continue: '
    )
    if (answer.trim().toLowerCase() !== 'logout') {
      err('Cancelled.')
      return 1
    }
  }

  let result: LogoutResult
  try {
    result = (await request(p.controlSock, 'logout', 120000, { force: args.force === true })) as LogoutResult
  } catch (e) {
    if (!(e instanceof ControlError && e.code === 'NOT_RUNNING')) {
      err(`logout failed: ${e instanceof Error ? e.message : String(e)}`)
      return 1
    }
    // No service: open the engine here, under the same single-instance lock as `run`.
    const lock = acquireLock(p.lock, process.pid)
    if (!lock.ok) {
      err(`logout failed: ${lock.reason}`)
      return 1
    }
    try {
      const start =
        ctx.startServer ??
        (async (dir: string) => {
          const { startServer } = await import('../runtime.ts')
          return startServer({ dataDir: dir, env })
        })
      const runtime = await start(dataDir)
      try {
        result = (await runtime.logout({ force: args.force === true })) as LogoutResult
      } finally {
        await runtime.close()
      }
    } catch (e) {
      err(`logout failed: ${e instanceof Error ? e.message : String(e)}`)
      return 1
    } finally {
      try {
        fs.rmSync(p.lock, { force: true })
      } catch {
        /* a stale lock is taken over by the next run */
      }
    }
  }

  if (result.erased) {
    out('Logged out. This server is no longer part of your account and its data is erased.')
    out('If it runs as a service, disable it so it does not restart: sudo systemctl disable --now peernotes-server')
    return 0
  }
  if (result.lastDevice) {
    err(
      'This server is the only device on the account. Logging out erases the account for good unless the recovery phrase was saved. Rerun with --force to erase it anyway.'
    )
    return 4
  }
  err(
    'None of your other devices received the removal, so nothing was erased. Bring one online and retry, or rerun with --force.'
  )
  return 3
}
