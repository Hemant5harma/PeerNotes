import fs from 'node:fs'
import { loadConfig, isLoopbackHost, type ServerConfig } from '../config.ts'
import { defaultDataDir, paths } from '../paths.ts'

export interface ConnectArgs {
  data?: string
  json?: boolean
}

export interface ConnectContext {
  env?: Record<string, string | undefined>
  socketPath?: string
}

export interface ConnectInfo {
  url: string
  tunnel?: string
  claudeCode: string
  mcpServers: {
    mcpServers: {
      'peernotes-server': {
        type: 'http'
        url: string
        headers: {
          Authorization: string
        }
      }
    }
  }
}

function resolveDataDir(args: ConnectArgs, ctx: ConnectContext): string {
  const env = ctx.env ?? process.env
  return (
    args.data ?? (env.PEERNOTES_DATA !== undefined && env.PEERNOTES_DATA !== '' ? env.PEERNOTES_DATA : defaultDataDir())
  )
}

export function buildConnectInfo(cfg: ServerConfig, token?: string, opts?: { json?: boolean }): ConnectInfo {
  void opts // Retain the options argument for existing callers.
  const publicHost = cfg.mcp.allowedHosts.find((h) => !isLoopbackHost(h))

  let url: string
  let tunnel: string | undefined
  if (publicHost !== undefined) {
    url = `https://${publicHost}/mcp`
  } else {
    url = `http://127.0.0.1:${cfg.mcp.port}/mcp`
    tunnel = `ssh -N -L ${cfg.mcp.port}:127.0.0.1:${cfg.mcp.port} <user>@<server>`
  }

  const authHeader = `Authorization: Bearer ${token ?? ''}`

  return {
    url,
    tunnel,
    claudeCode: `claude mcp add --transport http peernotes ${url} --header "${authHeader}"`,
    mcpServers: {
      mcpServers: {
        'peernotes-server': {
          type: 'http',
          url,
          headers: {
            Authorization: `Bearer ${token ?? ''}`
          }
        }
      }
    }
  }
}

export async function run(args: ConnectArgs = {}, ctx: ConnectContext = {}): Promise<number> {
  const p = paths(resolveDataDir(args, ctx))
  const env = ctx.env ?? process.env
  const cfg = loadConfig({ dataDir: p.dataDir, env })

  let token: string
  try {
    token = fs.readFileSync(p.mcpToken, 'utf8').trim()
    if (token === '') {
      throw new Error('token file is empty')
    }
  } catch {
    console.error(`No MCP token found at ${p.mcpToken}. Run \`peernotes-server token rotate\` to create one.`)
    return 1
  }

  console.warn('Warning: this token is a secret — keep it safe.')

  const info = buildConnectInfo(cfg, token, { json: args.json })

  if (args.json) {
    console.log(JSON.stringify(info, null, 2))
  } else {
    if (info.tunnel !== undefined) {
      console.log(info.tunnel)
    }
    console.log(info.claudeCode)
    console.log()
    console.log(JSON.stringify(info.mcpServers, null, 2))
  }

  return 0
}
