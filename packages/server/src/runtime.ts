// Headless server runtime: open the core, start the
// attachment seeder (via the core's seedAttachments option), the MCP host, and
// the control socket, and expose an ordered close. The CLI command (run.ts)
// owns the single-instance lock and signal handling.
//
// Refuses to run on an unlinked data directory and never creates a Personal
// space (the server uses the one it received at link time).

import fs from 'node:fs'
import { createRequire } from 'node:module'
import { loadConfig, assertSafeBind, maxBlobBytes } from './config.ts'
import type { ServerConfig } from './config.ts'
import { createLogger } from './log.ts'
import type { Logger } from './log.ts'
import { assertDataDirSafe, paths } from './paths.ts'
import { requireSecretKey, createSecretsCodec } from './secrets-codec.ts'
import { createMcpConfig } from './mcp-config.ts'
import type { McpEffective } from './mcp-config.ts'
import { startControlServer } from './control.ts'
import { startMcpHttp } from '../../mcp/src/http.ts'
import { createCoreToolDispatcher } from '../../mcp/src/core-tools.ts'
import { createUpdater, loadUpdateConfig, INSTALLED_VERSION, startUpdateChecks } from './update/index.ts'
import type { UpdateState } from './update/index.ts'

const nodeRequire = createRequire(import.meta.url)
// @peernotes/core is CommonJS without type declarations; the used surface is
// exercised end-to-end by the tests below.
const { SpacesCore, createDispatcher } = nodeRequire('@peernotes/core') as {
  SpacesCore: new (opts: {
    storageDir: string
    platform: 'server'
    appVersion: string
    secretsCodec: ReturnType<typeof createSecretsCodec>
    seedAttachments: ServerConfig['attachments']
    maxBlobBytes: number
    bootstrap?: string[]
  }) => ServerCore
  createDispatcher: (getCore: () => ServerCore) => Parameters<typeof createCoreToolDispatcher>[0]
}

type McpCore = Parameters<typeof createMcpConfig>[0]
type RuntimeSpace = { id: string; localId: string; _isPersonal?: boolean; writable?: boolean }
type ServerCore = Omit<McpCore, 'spaces' | 'account'> & {
  spaces: Map<string, RuntimeSpace>
  _removing: Map<string, RuntimeSpace>
  conns: { size: number }
  registry: { entries(): Iterable<{ localId: string }> }
  opened: boolean
  account: McpCore['account'] & {
    status(): Promise<{ account: { state: string } }>
    logout(params: { force?: boolean; confirm?: string }): Promise<object>
  }
  open(): Promise<void>
  close(): Promise<void>
  resume(): Promise<void>
  syncStatus(): Promise<
    Array<{ spaceId: string; name: string; state: string; attachments?: { have: number; total: number } }>
  >
}

export interface StartServerOptions {
  dataDir: string
  env?: NodeJS.ProcessEnv | Record<string, string | undefined>
  bootstrap?: string[]
  logger?: Logger
  /** --secret-key-file: key file override (hex or raw 32 bytes), as init/link take it. */
  secretKeyFile?: string
}

export interface ServerStatus {
  version: string
  coreOpen: boolean
  allSpacesLoaded: boolean
  updates: {
    channel: string
    auto: boolean
    checks: boolean
    window: string
    available: string | null
    last: UpdateState['last'] | null
  }
  linked: boolean
  deviceName: string
  spaces: Array<{ name: string; writable: boolean; sync: string }>
  peers: number
  attachments: { have: number; total: number }
  mcp: { enabled: boolean; url: string | null }
}

export interface ServerRuntime {
  status(): Promise<ServerStatus>
  reloadToken(): Promise<void>
  resume(): Promise<void>
  mcpEffective(): McpEffective
  /** Log out of the account and erase this server's data. */
  logout(params: { force?: boolean }): Promise<object>
  /** Resolves once the engine erased its data (logout or remote erase); `run` then exits. */
  erased: Promise<void>
  close(): Promise<void>
}

function readToken(file: string): string {
  try {
    return fs.readFileSync(file, 'utf8').trim()
  } catch {
    return ''
  }
}

function personalOf(core: McpCore) {
  for (const s of core.spaces.values()) if (s._isPersonal) return s
  return null
}

export function registeredSpacesLoaded(
  entries: Iterable<{ localId: string }>,
  spaces: Iterable<{ localId: string }>
): boolean {
  const loaded = new Set([...spaces].map((space) => space.localId))
  return [...entries].every((entry) => loaded.has(entry.localId))
}

export async function startServer(opts: StartServerOptions): Promise<ServerRuntime> {
  assertDataDirSafe(opts.dataDir)
  const env = opts.env ?? process.env
  const log = opts.logger ?? createLogger({ level: 'info' })
  const config: ServerConfig = loadConfig({ dataDir: opts.dataDir, env })
  assertSafeBind(config)
  const p = paths(opts.dataDir)
  const updateConfig = loadUpdateConfig(env, opts.dataDir)
  const updater = createUpdater(updateConfig, {
    persistChecks: false,
    ops: { log: (message) => log.log('info', 'update', { message }) }
  })

  const key = requireSecretKey({ env, dataDir: opts.dataDir, secretKeyFile: opts.secretKeyFile })
  const core = new SpacesCore({
    storageDir: p.core,
    platform: 'server',
    appVersion: INSTALLED_VERSION,
    secretsCodec: createSecretsCodec(key),
    seedAttachments: config.attachments,
    maxBlobBytes: maxBlobBytes(config),
    bootstrap: opts.bootstrap
  })
  // C6: anything that fails after the core is open must close what is already open
  // (core lock, MCP listener, control socket) before the error propagates.
  let mcp: Awaited<ReturnType<typeof startMcpHttp>> | null = null
  let control: Awaited<ReturnType<typeof startControlServer>> | null = null
  let mcpConfigStarted: { stop(): void } | null = null
  let stopUpdateChecks: (() => Promise<void>) | null = null
  try {
    let resolveErased: () => void = () => {}
    const erased = new Promise<void>((resolve) => {
      resolveErased = resolve
    })
    core.on('event', (name: string) => {
      if (name !== 'account.erased') return
      // Account-tied files next to the engine: the AI access token and its activity log.
      for (const file of [p.mcpToken, p.activityLog]) {
        try {
          fs.rmSync(file, { force: true })
        } catch {
          // A failed deletion may leave account-linked files on disk.
        }
      }
      log.log('info', 'logged-out', {})
      resolveErased()
    })
    // --force also confirms erasing the account's last device: the operator asked for it.
    const logout = async (params: { force?: boolean }) =>
      core.account.logout(params.force === true ? { force: true, confirm: 'erase' } : {})
    await core.open()

    const personal = personalOf(core)
    const account = await core.account.status()
    if (!personal || account.account.state !== 'ready') {
      // NOT_LINKED: `run` exits EXIT_UNLINKED so the supervisor does not restart it.
      throw Object.assign(new Error('not linked — run "peernotes-server link <code>" first'), { code: 'NOT_LINKED' })
    }

    // Bearer token for the MCP host; reloaded by token.reload / token rotate.
    let token = readToken(p.mcpToken)
    if (token === '') {
      // Fail closed: with no token the MCP host would 401 every request, so
      // refuse to start instead of coming up and serving nothing. The core is
      // closed here and again by the C6 catch below (close is repeatable).
      await core.close()
      throw new Error('no MCP token — run "peernotes-server token rotate"')
    }
    const reloadToken = async () => {
      const next = readToken(p.mcpToken)
      if (next === '') {
        // A missing or wiped file keeps the previous token so the running
        // server keeps working; the token value itself is never logged.
        log.log('warn', 'mcp-token', { message: 'mcp-token file is empty — keeping the previous token' })
        return
      }
      token = next
    }

    // Per-space permissions from the Personal space (default deny).
    const mcpConfig = createMcpConfig(core, (level, event, fields) => log.log(level, event, fields))
    await mcpConfig.refresh()
    mcpConfig.start()
    mcpConfigStarted = mcpConfig

    // list_spaces needs the full space list (id + name); refreshed per request.
    let spaceList: Array<{ spaceId: string; name: string }> = []
    async function refreshSpaces() {
      try {
        const sync = await core.syncStatus()
        spaceList = sync.map((s) => ({ spaceId: s.spaceId, name: s.name }))
      } catch {
        /* keep the previous list */
      }
    }
    await refreshSpaces()

    // MCP host (optional; enabled by default in server.json).
    mcp = null
    if (config.mcp.enabled) {
      const tools = createCoreToolDispatcher(createDispatcher(() => core))
      mcp = await startMcpHttp({
        dispatcher: tools,
        host: config.mcp.host,
        port: config.mcp.port,
        allowedHosts: config.mcp.allowedHosts,
        rateLimitPerMinute: config.mcp.rateLimitPerMinute,
        getToken: () => token,
        getPermissions: () => mcpConfig.getPermissions(),
        getServerState: () => ({
          spaces: spaceList.filter((s) => {
            const perm = mcpConfig.getPermissions().spaces[s.spaceId]
            return perm === 'read' || perm === 'write'
          })
        }),
        activityLogPath: p.activityLog,
        logger: {
          info: (m) => log.log('info', 'mcp', { message: m }),
          warn: (m) => log.log('warn', 'mcp', { message: m }),
          error: (m) => log.log('error', 'mcp', { message: m })
        },
        onRequest: refreshSpaces
      })
    }

    async function buildStatus(): Promise<ServerStatus> {
      const sync = await core.syncStatus()
      const spaces = sync.map((s) => ({
        name: s.name,
        writable: core.spaces.get(s.spaceId)?.writable ?? false,
        sync: s.state
      }))
      const attachments = { have: 0, total: 0 }
      for (const s of sync) {
        if (s.attachments) {
          attachments.have += s.attachments.have
          attachments.total += s.attachments.total
        }
      }
      return {
        version: INSTALLED_VERSION,
        coreOpen: core.opened === true,
        allSpacesLoaded: registeredSpacesLoaded(core.registry.entries(), [
          ...core.spaces.values(),
          ...core._removing.values()
        ]),
        updates: {
          channel: updateConfig.channel,
          auto: updateConfig.auto,
          checks: updateConfig.checks,
          window: updateConfig.window,
          ...(() => {
            try {
              const state = updater.readState()
              return { available: state.available ?? null, last: state.last ?? null }
            } catch {
              return { available: null, last: null }
            }
          })()
        },
        linked: true,
        deviceName: config.deviceName,
        spaces,
        peers: core.conns.size,
        attachments,
        mcp: { enabled: config.mcp.enabled, url: mcp ? mcp.url : null }
      }
    }

    control = await startControlServer(
      {
        status: () => buildStatus(),
        tokenReload: reloadToken,
        mcpEffective: () => mcpConfig.effective(),
        logout
      },
      p.controlSock
    )

    const controlServer = control
    stopUpdateChecks = startUpdateChecks(updater, updateConfig.checks)
    let closed = false
    return {
      status: buildStatus,
      reloadToken,
      resume: async () => {
        try {
          await core.resume()
        } catch {
          // A failed resume may leave sync suspended.
        }
      },
      mcpEffective: () => mcpConfig.effective(),
      logout,
      erased,
      async close() {
        if (closed) return
        closed = true
        await stopUpdateChecks?.()
        mcpConfig.stop()
        try {
          await controlServer.close()
        } catch {
          // MCP and core cleanup still run if the control socket stays open.
        }
        if (mcp) {
          try {
            await mcp.close()
          } catch {
            // Core cleanup still runs if the MCP listener stays open.
          }
        }
        try {
          await core.close()
        } catch {
          // A failed core close may leave the storage lock held.
        }
      }
    }
  } catch (err) {
    await stopUpdateChecks?.()
    mcpConfigStarted?.stop()
    if (control) {
      try {
        await control.close()
      } catch {
        // Preserve the startup error and continue closing the other resources.
      }
    }
    if (mcp) {
      try {
        await mcp.close()
      } catch {
        // Preserve the startup error and still try to close the core.
      }
    }
    try {
      await core.close()
    } catch {
      // A failed core close may leave the storage lock held.
    }
    throw err
  }
}
