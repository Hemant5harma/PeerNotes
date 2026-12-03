// `peernotes-server token show|rotate`
//
// `show` reads the current MCP token from disk and prints it.
// `rotate` generates a new token, writes it to disk (0600), tells the running
// server to reload it, and prints the new token.

import crypto from 'node:crypto'
import fs from 'node:fs'
import { request, ControlError } from '../control.ts'
import { defaultDataDir, paths } from '../paths.ts'

export interface TokenArgs {
  subcommand?: 'show' | 'rotate' | string
  data?: string
}

export interface TokenContext {
  env?: NodeJS.ProcessEnv | Record<string, string | undefined>
  socketPath?: string
}

const IS_WINDOWS = process.platform === 'win32'

function resolveDataDir(args: TokenArgs, ctx: TokenContext): string {
  const env = ctx.env ?? process.env
  return (
    args.data ?? (env.PEERNOTES_DATA !== undefined && env.PEERNOTES_DATA !== '' ? env.PEERNOTES_DATA : defaultDataDir())
  )
}

function writeFileRestricted(file: string, text: string): void {
  fs.writeFileSync(file, text, { mode: 0o600 })
  if (!IS_WINDOWS) fs.chmodSync(file, 0o600)
}

export async function run(args: TokenArgs = {}, ctx: TokenContext = {}): Promise<number> {
  const subcommand = args.subcommand?.trim()

  if (subcommand !== 'show' && subcommand !== 'rotate') {
    console.error('Usage: peernotes-server token <show|rotate>')
    return 2
  }

  const p = paths(resolveDataDir(args, ctx))

  if (subcommand === 'show') {
    console.warn('Warning: this token is a secret — keep it safe.')
    const token = fs.readFileSync(p.mcpToken, 'utf8').trim()
    console.log(token)
    return 0
  }

  // rotate
  const newToken = crypto.randomBytes(32).toString('hex')
  writeFileRestricted(p.mcpToken, newToken)

  const socketPath = ctx.socketPath ?? p.controlSock
  try {
    await request(socketPath, 'token.reload')
  } catch (err) {
    if (!(err instanceof ControlError && err.code === 'NOT_RUNNING')) {
      console.error(`rotate failed: ${err instanceof Error ? err.message : String(err)}`)
      return 1
    }
  }

  console.log(newToken)
  return 0
}
