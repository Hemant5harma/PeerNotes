// `peernotes-server mcp list`
// Requests the effective MCP permissions from the running server and prints
// them as a JSON object.

import { request, ControlError } from '../control.ts'
import { defaultDataDir, paths } from '../paths.ts'

export interface McpArgs {
  data?: string
}

export interface McpContext {
  env?: NodeJS.ProcessEnv | Record<string, string | undefined>
  socketPath?: string
}

function resolveSocketPath(args: McpArgs, ctx: McpContext): string {
  if (ctx.socketPath) return ctx.socketPath
  const env = ctx.env ?? process.env
  const dataDir =
    args.data ?? (env.PEERNOTES_DATA !== undefined && env.PEERNOTES_DATA !== '' ? env.PEERNOTES_DATA : defaultDataDir())
  return paths(dataDir).controlSock
}

export async function run(args: McpArgs = {}, ctx: McpContext = {}): Promise<number> {
  const socketPath = resolveSocketPath(args, ctx)

  try {
    const perms = await request(socketPath, 'mcp.effective')
    console.log(JSON.stringify(perms, null, 2))
    return 0
  } catch (err) {
    if (err instanceof ControlError && err.code === 'NOT_RUNNING') {
      console.error('not running')
      return 3
    }
    console.error(`mcp list failed: ${err instanceof Error ? err.message : String(err)}`)
    return 1
  }
}
