import fs from 'node:fs'
import path from 'node:path'
import { isIP } from 'node:net'
import type { LogLevel } from './log.ts'

export interface ServerConfig {
  version: number
  deviceName: string
  mcp: {
    enabled: boolean
    host: string
    port: number
    allowedHosts: string[]
    rateLimitPerMinute: number
  }
  attachments: 'all' | 'none'
  /** Largest attachment (MB) the server downloads; bigger blobs still sync between devices. */
  maxBlobMb: number
  /** The logger's allowed levels (src/log.ts), validated on load. */
  logLevel: LogLevel
}

const DEFAULTS: ServerConfig = {
  version: 1,
  deviceName: 'Home server',
  mcp: {
    enabled: true,
    host: '127.0.0.1',
    port: 9876,
    allowedHosts: [],
    rateLimitPerMinute: 120
  },
  attachments: 'all',
  maxBlobMb: 100,
  logLevel: 'info'
}

const LOG_LEVELS: Array<ServerConfig['logLevel']> = ['debug', 'info', 'warn', 'error']
const ATTACHMENT_MODES: Array<ServerConfig['attachments']> = ['all', 'none']

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function requiredString(value: unknown, field: string): string {
  if (typeof value !== 'string') throw new TypeError(`Config field "${field}" must be a string`)
  return value
}

function requiredBoolean(value: unknown, field: string): boolean {
  if (typeof value !== 'boolean') throw new TypeError(`Config field "${field}" must be a boolean`)
  return value
}

function requiredNumber(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new TypeError(`Config field "${field}" must be a number`)
  }
  return value
}

function requiredInteger(value: unknown, field: string, min: number, max: number, hint: string): number {
  const n = requiredNumber(value, field)
  if (!Number.isInteger(n) || n < min || n > max) {
    const range = max === Number.MAX_SAFE_INTEGER ? `a positive integer` : `an integer between ${min} and ${max}${hint}`
    throw new Error(`Config field "${field}" must be ${range}, got ${n}`)
  }
  return n
}

function requiredStringArray(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || value.some((v) => typeof v !== 'string')) {
    throw new TypeError(`Config field "${field}" must be an array of strings`)
  }
  return value
}

/** Env override value: blank (empty or whitespace-only) counts as unset. */
function envValue(env: NodeJS.ProcessEnv | Record<string, string | undefined>, name: string): string | undefined {
  const raw = env[name]
  if (raw === undefined || raw.trim() === '') return undefined
  return raw
}

function validate(raw: unknown): ServerConfig {
  if (!isPlainObject(raw)) {
    throw new TypeError('Config must be a JSON object')
  }

  const knownTop = new Set(['version', 'deviceName', 'mcp', 'attachments', 'maxBlobMb', 'logLevel'])
  for (const key of Object.keys(raw)) {
    if (!knownTop.has(key)) {
      throw new Error(`Config contains unknown field "${key}"`)
    }
  }

  const version = raw.version === undefined ? DEFAULTS.version : requiredNumber(raw.version, 'version')
  const deviceName = raw.deviceName === undefined ? DEFAULTS.deviceName : requiredString(raw.deviceName, 'deviceName')

  let mcp = DEFAULTS.mcp
  if (raw.mcp !== undefined) {
    if (!isPlainObject(raw.mcp)) throw new TypeError('Config field "mcp" must be an object')
    const mcpKnown = new Set(['enabled', 'host', 'port', 'allowedHosts', 'rateLimitPerMinute'])
    for (const key of Object.keys(raw.mcp)) {
      if (!mcpKnown.has(key)) {
        throw new Error(`Config field "mcp" contains unknown field "${key}"`)
      }
    }
    mcp = {
      enabled: raw.mcp.enabled === undefined ? DEFAULTS.mcp.enabled : requiredBoolean(raw.mcp.enabled, 'mcp.enabled'),
      host: raw.mcp.host === undefined ? DEFAULTS.mcp.host : requiredString(raw.mcp.host, 'mcp.host'),
      port:
        raw.mcp.port === undefined
          ? DEFAULTS.mcp.port
          : requiredInteger(raw.mcp.port, 'mcp.port', 0, 65535, ' (0 picks a random free port)'),
      allowedHosts:
        raw.mcp.allowedHosts === undefined
          ? DEFAULTS.mcp.allowedHosts
          : requiredStringArray(raw.mcp.allowedHosts, 'mcp.allowedHosts'),
      rateLimitPerMinute:
        raw.mcp.rateLimitPerMinute === undefined
          ? DEFAULTS.mcp.rateLimitPerMinute
          : requiredInteger(raw.mcp.rateLimitPerMinute, 'mcp.rateLimitPerMinute', 1, Number.MAX_SAFE_INTEGER, '')
    }
  }

  let attachments = DEFAULTS.attachments
  if (raw.attachments !== undefined) {
    const val = requiredString(raw.attachments, 'attachments')
    if (!ATTACHMENT_MODES.includes(val as ServerConfig['attachments'])) {
      throw new Error(`Config field "attachments" must be "all" or "none", got "${val}"`)
    }
    attachments = val as ServerConfig['attachments']
  }

  let maxBlobMb = DEFAULTS.maxBlobMb
  if (raw.maxBlobMb !== undefined) {
    maxBlobMb = requiredNumber(raw.maxBlobMb, 'maxBlobMb')
    if (maxBlobMb <= 0) throw new Error(`Config field "maxBlobMb" must be greater than 0, got ${maxBlobMb}`)
  }

  let logLevel = DEFAULTS.logLevel
  if (raw.logLevel !== undefined) {
    const val = requiredString(raw.logLevel, 'logLevel')
    if (!LOG_LEVELS.includes(val as ServerConfig['logLevel'])) {
      throw new Error(`Config field "logLevel" must be one of debug|info|warn|error, got "${val}"`)
    }
    logLevel = val as ServerConfig['logLevel']
  }

  return { version, deviceName, mcp, attachments, maxBlobMb, logLevel }
}

function applyEnv(config: ServerConfig, env: NodeJS.ProcessEnv | Record<string, string | undefined>): ServerConfig {
  const out: ServerConfig = JSON.parse(JSON.stringify(config))
  const host = envValue(env, 'PEERNOTES_MCP_HOST')
  if (host !== undefined) {
    out.mcp.host = host.trim()
  }
  const portRaw = envValue(env, 'PEERNOTES_MCP_PORT')
  if (portRaw !== undefined) {
    const port = Number(portRaw)
    if (!Number.isInteger(port) || port < 0 || port > 65535) {
      throw new Error(
        `Environment variable PEERNOTES_MCP_PORT must be an integer between 0 and 65535 (0 picks a random free port), got "${portRaw}"`
      )
    }
    out.mcp.port = port
  }
  const allowedHosts = envValue(env, 'PEERNOTES_MCP_ALLOWED_HOSTS')
  if (allowedHosts !== undefined) {
    out.mcp.allowedHosts = allowedHosts
      .split(',')
      .map((h) => h.trim())
      .filter(Boolean)
  }
  const maxBlobRaw = envValue(env, 'PEERNOTES_MAX_BLOB_MB')
  if (maxBlobRaw !== undefined) {
    const mb = Number(maxBlobRaw)
    if (!Number.isFinite(mb) || mb <= 0) {
      throw new Error(`Environment variable PEERNOTES_MAX_BLOB_MB must be a number greater than 0, got "${maxBlobRaw}"`)
    }
    out.maxBlobMb = mb
  }
  const logLevel = envValue(env, 'PEERNOTES_LOG_LEVEL')
  if (logLevel !== undefined) {
    const val = logLevel as ServerConfig['logLevel']
    if (!LOG_LEVELS.includes(val)) {
      throw new Error(
        `Environment variable PEERNOTES_LOG_LEVEL must be one of debug|info|warn|error, got "${logLevel}"`
      )
    }
    out.logLevel = val
  }
  return out
}

export interface LoadConfigOptions {
  dataDir: string
  env?: NodeJS.ProcessEnv | Record<string, string | undefined>
}

export function loadConfig({ dataDir, env = process.env }: LoadConfigOptions): ServerConfig {
  const file = path.join(dataDir, 'server.json')
  let raw: unknown = {}
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw new Error(`Failed to read ${file}: ${(err as Error).message}`)
    }
  }
  return applyEnv(validate(raw), env)
}

export interface ResolveLogLevelOptions {
  dataDir: string
  env?: NodeJS.ProcessEnv | Record<string, string | undefined>
}

/**
 * Log level for createLogger from the resolved config (docs/self-hosting/server.md:
 * server.json "logLevel" / env PEERNOTES_LOG_LEVEL, default 'info').
 * Tolerant by design: an unreadable or invalid config falls back to the
 * default level, so callers can still log the config error itself (e.g. `run`
 * logging the fatal before exiting 1).
 */
export function resolveLogLevel({ dataDir, env = process.env }: ResolveLogLevelOptions): LogLevel {
  try {
    return loadConfig({ dataDir, env }).logLevel
  } catch {
    return DEFAULTS.logLevel
  }
}

/** The core's blob-size cap in bytes, from the resolved config. */
export function maxBlobBytes(config: ServerConfig): number {
  return Math.floor(config.maxBlobMb * 1024 * 1024)
}

export function isLoopbackHost(host: string): boolean {
  if (host === 'localhost' || host === '::1' || host === '[::1]') return true
  if (isIP(host) === 4 && host.startsWith('127.')) return true
  return false
}

export function assertSafeBind(config: ServerConfig): void {
  if (!config.mcp.enabled) return
  if (!isLoopbackHost(config.mcp.host) && config.mcp.allowedHosts.length === 0) {
    throw new Error(
      `mcp.host "${config.mcp.host}" is not a loopback address. Set mcp.allowedHosts to restrict which hosts may connect (e.g. ["notes.example.com"]).`
    )
  }
}
