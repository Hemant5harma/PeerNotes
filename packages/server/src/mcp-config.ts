// Per-device MCP permissions sourced from the Personal space.
//
// The desktop writes the setting `device.<deviceId>.mcp` (value
// { v: 1, enabled: boolean, spaces: { [spaceId]: 'off'|'read'|'write' },
//   askBeforeEachWrite: false }) via the normal settings.put event. The server
// reads it here and turns it into the McpPermissions the shared HTTP host
// consumes. Missing or invalid value -> default deny (every space 'off').
//
// getPermissions() must stay synchronous (the HTTP host calls it per request),
// so this module keeps a cached permissions object refreshed on Personal-space
// changes (debounced). askBeforeEachWrite is forced false (nobody is present
// to approve a write on a server).

import type { LogLevel } from './log.ts'

interface SpacePermission {
  spaces: Record<string, 'off' | 'read' | 'write'>
}

export interface McpPermissions {
  spaces: Record<string, 'off' | 'read' | 'write'>
  customizeAppearance: boolean
  manageTemplatesSmartFolders: boolean
  askBeforeEachWrite: boolean
}

export interface McpEffective {
  enabled: boolean
  spaces: Record<string, 'off' | 'read' | 'write'>
}

interface SpacesCoreLike {
  spaces: Map<string, { id: string; _isPersonal?: boolean }>
  account: {
    devices(): Promise<{ devices: Array<{ deviceId: string; thisDevice?: boolean }> }>
  }
  settingGet(params: { spaceId: string; key: string }): Promise<unknown>
  on(event: 'event', handler: (name: string, data: { spaceId?: string }) => void): unknown
  off(event: 'event', handler: (name: string, data: { spaceId?: string }) => void): unknown
}

export interface McpConfig {
  getPermissions(): McpPermissions
  effective(): McpEffective
  start(): void
  stop(): void
  /** Re-read the setting now (e.g. before the first MCP request). */
  refresh(): Promise<void>
}

const DEBOUNCE_MS = 500

function personalOf(core: SpacesCoreLike) {
  for (const s of core.spaces.values()) if (s._isPersonal) return s
  return null
}

function normalize(raw: unknown): { enabled: boolean; spaces: Record<string, 'off' | 'read' | 'write'> } {
  if (raw && typeof raw === 'object') {
    const value = raw as { enabled?: unknown; spaces?: unknown }
    if (value.enabled === true && value.spaces && typeof value.spaces === 'object' && !Array.isArray(value.spaces)) {
      const spaces: Record<string, 'off' | 'read' | 'write'> = {}
      for (const [spaceId, p] of Object.entries(value.spaces as Record<string, unknown>)) {
        if (p === 'read' || p === 'write') spaces[spaceId] = p
      }
      return { enabled: true, spaces }
    }
  }
  return { enabled: false, spaces: {} }
}

export function createMcpConfig(
  core: SpacesCoreLike,
  log: (level: LogLevel, event: string, fields?: Record<string, unknown>) => void
): McpConfig {
  let cache: McpPermissions = {
    spaces: {},
    customizeAppearance: false,
    manageTemplatesSmartFolders: false,
    askBeforeEachWrite: false
  }
  let effective: McpEffective = { enabled: false, spaces: {} }
  let timer: ReturnType<typeof setTimeout> | null = null
  let started = false

  async function refresh(): Promise<void> {
    const personal = personalOf(core)
    if (!personal) {
      cache = { spaces: {}, customizeAppearance: false, manageTemplatesSmartFolders: false, askBeforeEachWrite: false }
      effective = { enabled: false, spaces: {} }
      return
    }
    const { devices } = await core.account.devices()
    const me = devices.find((d) => d.thisDevice)
    if (!me) {
      cache = { spaces: {}, customizeAppearance: false, manageTemplatesSmartFolders: false, askBeforeEachWrite: false }
      effective = { enabled: false, spaces: {} }
      return
    }
    let value: unknown = null
    try {
      value = await core.settingGet({ spaceId: personal.id, key: `device.${me.deviceId}.mcp` })
    } catch {
      value = null
    }
    const next = normalize(value)
    effective = { enabled: next.enabled, spaces: next.spaces }
    cache = {
      spaces: next.enabled ? next.spaces : {},
      customizeAppearance: false,
      manageTemplatesSmartFolders: false,
      askBeforeEachWrite: false
    }
  }

  function schedule() {
    if (!started || timer) return
    timer = setTimeout(() => {
      timer = null
      refresh().catch((err) => log('warn', 'mcp-config-refresh-error', { message: err.message }))
    }, DEBOUNCE_MS)
  }

  const onEvent = (name: string, data: { spaceId?: string }) => {
    const personal = personalOf(core)
    if (name === 'space.changed' && personal && data.spaceId === personal.id) schedule()
  }

  return {
    getPermissions: () => cache,
    effective: () => effective,
    refresh,
    start() {
      if (started) return
      started = true
      core.on('event', onEvent)
    },
    stop() {
      started = false
      if (timer) {
        clearTimeout(timer)
        timer = null
      }
      core.off('event', onEvent)
    }
  }
}
