// `peernotes-server status [--json]`
// Connects to the local control socket and prints the runtime status.

import { request, ControlError } from '../control.ts'
import { defaultDataDir, paths } from '../paths.ts'

export interface StatusArgs {
  data?: string
  json?: boolean
}

export interface StatusContext {
  env?: NodeJS.ProcessEnv | Record<string, string | undefined>
  socketPath?: string
}

function resolveSocketPath(args: StatusArgs, ctx: StatusContext): string {
  if (ctx.socketPath) return ctx.socketPath
  const env = ctx.env ?? process.env
  const dataDir =
    args.data ?? (env.PEERNOTES_DATA !== undefined && env.PEERNOTES_DATA !== '' ? env.PEERNOTES_DATA : defaultDataDir())
  return paths(dataDir).controlSock
}

function formatStatus(status: Record<string, unknown>): string {
  const linked = typeof status.linked === 'boolean' ? (status.linked ? 'yes' : 'no') : '?'
  const deviceName = String(status.deviceName ?? 'unknown')
  const spaces = Array.isArray(status.spaces) ? status.spaces : []
  const peerCount = typeof status.peers === 'number' ? status.peers : '?'

  const attachments =
    status.attachments && typeof status.attachments === 'object' ? (status.attachments as Record<string, unknown>) : {}
  const have = typeof attachments.have === 'number' ? attachments.have : '?'
  const total = typeof attachments.total === 'number' ? attachments.total : '?'

  const mcp = status.mcp && typeof status.mcp === 'object' ? (status.mcp as Record<string, unknown>) : {}
  const mcpEnabled = typeof mcp.enabled === 'boolean' ? (mcp.enabled ? 'yes' : 'no') : '?'
  const url = mcp.url === undefined ? '—' : String(mcp.url)

  const lines: string[] = [`Server: ${deviceName}`, `Linked: ${linked}`, `Spaces (${spaces.length}):`]
  for (const raw of spaces) {
    const sp =
      raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : ({ name: '?' } as Record<string, unknown>)
    const name = String(sp.name ?? '?')
    const writable = typeof sp.writable === 'boolean' ? (sp.writable ? 'yes' : 'no') : '?'
    const sync = String(sp.sync ?? '?')
    lines.push(`  ${name}  writable=${writable} sync=${sync}`)
  }
  lines.push(`Peers: ${peerCount}`)
  lines.push(`Attachments: ${have}/${total}`)
  lines.push(`MCP: enabled=${mcpEnabled} url=${url}`)
  const updates =
    status.updates && typeof status.updates === 'object' ? (status.updates as Record<string, unknown>) : {}
  const last = updates.last && typeof updates.last === 'object' ? (updates.last as Record<string, unknown>) : null
  lines.push(`Version: ${String(status.version ?? '?')}`)
  lines.push(
    `Updates: channel=${String(updates.channel ?? '?')} auto=${String(updates.auto ?? '?')} checks=${String(updates.checks ?? '?')} window=${String(updates.window ?? '?')}`
  )
  lines.push(`Available update: ${String(updates.available ?? 'none')}`)
  lines.push(`Last update: ${last ? `${String(last.version)} ${String(last.result)} ${String(last.at)}` : 'none'}`)
  return lines.join('\n')
}

export async function run(args: StatusArgs = {}, ctx: StatusContext = {}): Promise<number> {
  const socketPath = resolveSocketPath(args, ctx)

  try {
    const status = (await request(socketPath, 'status')) as Record<string, unknown>
    if (args.json) {
      console.log(JSON.stringify(status, null, 2))
    } else {
      console.log(formatStatus(status))
    }
    return 0
  } catch (err) {
    if (err instanceof ControlError && err.code === 'NOT_RUNNING') {
      console.log('not running')
      return 3
    }
    const message = err instanceof Error ? err.message : String(err)
    console.error(`status failed: ${message}`)
    return 1
  }
}
