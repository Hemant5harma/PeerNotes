import http from 'node:http'
import crypto from 'node:crypto'
import { isIP } from 'node:net'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { createMcpServer } from './server.ts'
import { ActivityLog, FileActivityLog, RateLimiter } from './activity.ts'
import type { LogEntry } from './activity.ts'
import { defaultPermissions } from './permissions.ts'
import type { McpPermissions } from './permissions.ts'
import type { Dispatcher } from './types.ts'
import type { ApproveWrite, CreateMcpServerOptions, ServerState } from './server.ts'

const MAX_BODY_BYTES = 4 * 1024 * 1024
const REQUEST_TIMEOUT_MS = 60_000

export interface Logger {
  info(message: string): void
  warn(message: string): void
  error(message: string): void
}

export interface StartMcpHttpOptions {
  dispatcher: Dispatcher
  settingsPlatform?: CreateMcpServerOptions['settingsPlatform']
  getPermissions?: () => McpPermissions
  getToken?: () => string
  /** One independent, revocable grant per desktop client. */
  connections?: () => { token: string; permissions: McpPermissions }[]
  connected?: (client: string) => void
  host?: string
  port?: number
  allowedHosts?: string[]
  rateLimitPerMinute?: number
  /** Caller-supplied shared activity log (wins over activityLogPath). Lets the desktop read its in-memory log back. */
  activity?: ActivityLog
  activityLogPath?: string
  logger?: Logger
  getServerState?: () => ServerState
  /** Asked before each write tool when the permissions set askBeforeEachWrite (see createMcpServer). */
  approveWrite?: ApproveWrite
  /** Awaited before each authenticated /mcp request is handled (desktop refreshes the space list here). */
  onRequest?: () => Promise<void> | void
}

export interface McpHttpServer {
  url: string
  close(): Promise<void>
  stats(): { requests: number; mcpRequests: number; errors: number; startTime: string }
}

class NullLogger implements Logger {
  info() {}
  warn() {}
  error() {}
}

function tokensEqual(a: string, b: string): boolean {
  const x = Buffer.from(String(a))
  const y = Buffer.from(String(b))
  // This matches the desktop's implementation exactly: the length check is
  // short-circuiting but the timingSafeEqual itself is constant-time once
  // lengths match. The token value is never logged or surfaced.
  return x.length === y.length && crypto.timingSafeEqual(x, y)
}

function isLoopbackAddress(host: string): boolean {
  if (host === 'localhost') return true
  if (host === '127.0.0.1') return true
  if (host === '::1' || host === '[::1]') return true
  if (isIP(host) === 4 && host.startsWith('127.')) return true
  if (isIP(host.replace(/^\[(.+)]$/, '$1')) === 6 && host.startsWith('[::1]')) return true
  return false
}

function buildAllowedHosts(host: string, port: number, allowedHosts: string[]): Set<string> {
  const set = new Set<string>()
  if (isLoopbackAddress(host)) {
    set.add(`127.0.0.1:${port}`)
    set.add(`localhost:${port}`)
    set.add(`[::1]:${port}`)
    set.add(`${host}:${port}`)
  } else {
    for (const h of allowedHosts) {
      const lower = String(h).toLowerCase()
      set.add(lower)
      if (!lower.includes(':')) {
        set.add(`${lower}:${port}`)
      }
    }
  }
  return set
}

interface PendingEntry {
  time: string
  tool: string
  spaceId?: string
  description?: string
  start: number
}

/**
 * Per-request activity buffer. The shared activity log (which may be a
 * FileActivityLog) is written once per tool call, after the tool has finished,
 * with a duration and an ok/error outcome. Buffering per request prevents
 * interleaved lines from concurrent requests and lets the HTTP layer supply the
 * outcome without changing server.ts.
 */
class RequestActivityLog extends ActivityLog {
  private readonly _shared: ActivityLog
  private readonly _client?: string
  private readonly _pending: PendingEntry[] = []

  constructor(shared: ActivityLog, client?: string) {
    super()
    this._shared = shared
    this._client = client
  }

  override log(entry: LogEntry): void {
    // Entries that already carry an outcome (denied / rate-limited calls) never
    // reach the dispatcher, so nothing would finish them: forward immediately.
    if (entry.ok === false) {
      this._shared.log({ ...entry, client: this._client, duration: entry.duration ?? 0 })
      return
    }
    this._pending.push({
      time: new Date().toISOString(),
      tool: entry.tool,
      spaceId: entry.spaceId,
      description: entry.description,
      start: Date.now()
    })
  }

  override finish(outcome?: { ok?: boolean; errorCode?: string }): void {
    const last = this._pending.pop()
    if (!last) return
    this._shared.log({
      tool: last.tool,
      client: this._client,
      spaceId: last.spaceId,
      ok: outcome?.ok ?? true,
      errorCode: outcome?.errorCode,
      duration: Date.now() - last.start,
      description: last.description ?? ''
    })
  }

  override async runInContext<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn()
    } finally {
      for (const p of this._pending) {
        this._shared.log({
          tool: p.tool,
          spaceId: p.spaceId,
          ok: true,
          duration: Date.now() - p.start,
          description: p.description ?? ''
        })
      }
      this._pending.length = 0
    }
  }

  override flush(): Promise<void> {
    return this._shared.flush()
  }
}

function wrapDispatcher(dispatcher: Dispatcher, activity: RequestActivityLog): Dispatcher {
  return {
    scoped: dispatcher.scoped,
    async handle(method, params, connection) {
      try {
        const result = await dispatcher.handle(method, params, connection)
        activity.finish({ ok: result.ok, errorCode: result.ok ? undefined : result.error.code })
        return result
      } catch (err) {
        const code = err instanceof Error && 'code' in err && typeof err.code === 'string' ? err.code : 'INTERNAL_ERROR'
        activity.finish({ ok: false, errorCode: code })
        throw err
      }
    }
  }
}

export async function startMcpHttp(options: StartMcpHttpOptions): Promise<McpHttpServer> {
  const dispatcher = options.dispatcher
  const host = options.host ?? '127.0.0.1'
  const port = options.port ?? 9876
  const allowedHosts = options.allowedHosts ?? []
  const rateLimitPerMinute = options.rateLimitPerMinute ?? 120
  const getPermissions = options.getPermissions ?? (() => defaultPermissions())
  const getToken = options.getToken ?? (() => '')
  const getServerState = options.getServerState ?? (() => ({ spaces: [] }))
  const logger = options.logger ?? new NullLogger()

  const sharedActivity: ActivityLog = options.activity
    ? options.activity
    : options.activityLogPath
      ? new FileActivityLog(options.activityLogPath)
      : new ActivityLog()
  const limiter = new RateLimiter({ maxPerMinute: rateLimitPerMinute })

  let actualHost = host
  let actualPort = port
  const startTime = new Date().toISOString()

  let requests = 0
  let mcpRequests = 0
  let errors = 0

  function allowedHostSet(): Set<string> {
    return buildAllowedHosts(actualHost, actualPort, allowedHosts)
  }

  const httpServer = http.createServer(async (req, res) => {
    const requestTimeout = setTimeout(() => {
      if (!res.headersSent) {
        res.writeHead(408).end('Request timeout')
      }
      req.destroy()
    }, REQUEST_TIMEOUT_MS)

    res.on('close', () => clearTimeout(requestTimeout))

    requests++
    try {
      // Liveness probe: constant body, touches nothing, so it is served before
      // the Host/Origin checks (the Docker HEALTHCHECK sends Host 127.0.0.1).
      if (req.method === 'GET' && req.url === '/healthz') {
        res.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}')
        return
      }

      const reqHost = String(req.headers.host ?? '').toLowerCase()
      if (!allowedHostSet().has(reqHost)) {
        logger.warn(`MCP request rejected: disallowed Host ${reqHost || '<missing>'}`)
        res.writeHead(403).end('Forbidden')
        return
      }

      if (req.headers.origin !== undefined) {
        logger.warn('MCP request rejected: Origin header present')
        res.writeHead(403).end('Forbidden')
        return
      }

      const auth = typeof req.headers.authorization === 'string' ? req.headers.authorization : ''
      const resolveAccess = () => {
        if (res.destroyed || req.aborted) return null
        if (options.connections) {
          const match = options.connections().find((entry) => entry.token && tokensEqual(auth, 'Bearer ' + entry.token))
          return match?.permissions ?? null
        }
        const token = getToken()
        // The self-hosted endpoint uses a single server token. It cannot opt in
        // to desktop-only image access, even with a matching display name.
        return token && tokensEqual(auth, 'Bearer ' + token) ? { ...getPermissions(), allowHandwriting: false } : null
      }
      const authenticated = resolveAccess()
      if (!authenticated) {
        res.writeHead(401).end('Unauthorized')
        return
      }

      if (req.url !== '/mcp' && req.url !== '/mcp/') {
        res.writeHead(404).end('Not found')
        return
      }

      if (req.method !== 'POST') {
        res.writeHead(404).end('Not found')
        return
      }

      const contentLengthHeader = req.headers['content-length']
      if (contentLengthHeader === undefined) {
        res.writeHead(411).end('Content-Length required')
        return
      }
      const contentLength = Number(contentLengthHeader)
      if (!Number.isFinite(contentLength) || contentLength > MAX_BODY_BYTES) {
        res.writeHead(413).end('Payload too large')
        return
      }

      mcpRequests++
      if (authenticated.client && !req.headers['x-peernotes-check']) options.connected?.(authenticated.client)
      if (options.onRequest) {
        await options.onRequest()
      }
      const requestActivity = new RequestActivityLog(sharedActivity, authenticated.client)
      const wrappedDispatcher = wrapDispatcher(dispatcher, requestActivity)
      const mcp = createMcpServer({
        dispatcher: wrappedDispatcher,
        settingsPlatform: options.settingsPlatform,
        permissions: authenticated,
        currentPermissions: resolveAccess,
        activity: requestActivity,
        limiter,
        getServerState,
        approveWrite: options.approveWrite
      })

      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined })
      res.on('close', () => {
        try {
          transport.close()
        } catch {
          // The response has closed and server cleanup still runs.
        }
        try {
          mcp.server.close()
        } catch {
          // The response has closed, but server cleanup may be incomplete.
        }
      })

      await mcp.server.connect(transport)
      await requestActivity.runInContext(() => transport.handleRequest(req, res))
    } catch (err) {
      errors++
      logger.error(`MCP HTTP error: ${err instanceof Error ? err.message : String(err)}`)
      if (!res.headersSent) {
        res.writeHead(500).end('Internal error')
      } else {
        res.end()
      }
    }
  })

  httpServer.on('error', (err) => {
    logger.error(`MCP HTTP server error: ${err instanceof Error ? err.message : String(err)}`)
  })

  await new Promise<void>((resolve, reject) => {
    httpServer.listen(port, host, () => {
      const address = httpServer.address()
      if (address && typeof address === 'object') {
        actualPort = address.port
        if (host === '0.0.0.0') {
          // Keep the configured bind address for the check; use loopback for URL
          // when the caller did not request a specific public interface.
        }
      }
      resolve()
    })
    httpServer.once('error', reject)
  })

  actualHost = host
  const wildcardBind = actualHost === '0.0.0.0' || actualHost === '::' || actualHost === '[::]'
  const urlHost = isLoopbackAddress(actualHost) ? '127.0.0.1' : actualHost
  // Bound to every interface with a public name configured: report the URL a
  // client behind the reverse proxy would use rather than the wildcard address.
  const url =
    wildcardBind && allowedHosts.length > 0
      ? `https://${String(allowedHosts[0])}/mcp`
      : `http://${urlHost}:${actualPort}/mcp`

  return {
    url,
    close: async () => {
      await sharedActivity.flush()
      await new Promise<void>((resolve) => httpServer.close(() => resolve()))
    },
    stats: () => ({ requests, mcpRequests, errors, startTime })
  }
}
