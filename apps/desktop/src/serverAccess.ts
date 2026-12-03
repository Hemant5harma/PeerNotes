// Pure helpers for the "AI access on this server" dialog. The wire value is the
// Personal-space setting `device.<id>.mcp`; the UI state is
// one level per space the desktop knows about.

export type ServerAiLevel = 'off' | 'read' | 'write'

export type ServerAiUiState = {
  enabled: boolean
  levels: Record<string, ServerAiLevel>
}

export type ServerAiValue = {
  v: 1
  enabled: boolean
  spaces: Record<string, ServerAiLevel>
  askBeforeEachWrite: false
}

type SpaceRef = { spaceId: string }

function isRecord(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
}

// Missing or invalid value -> everything off and disabled. Spaces that are not in
// `spaces` are dropped; spaces without a stored level show as off.
export function toUiState(value: unknown, spaces: SpaceRef[]): ServerAiUiState {
  const stored = isRecord(value) && value.enabled === true && isRecord(value.spaces) ? value.spaces : null
  const levels: Record<string, ServerAiLevel> = {}
  for (const s of spaces) {
    const level = stored ? stored[s.spaceId] : undefined
    levels[s.spaceId] = level === 'read' || level === 'write' ? level : 'off'
  }
  return { enabled: stored !== null, levels }
}

export function toValue(ui: ServerAiUiState): ServerAiValue {
  const spaces: Record<string, ServerAiLevel> = {}
  for (const [spaceId, level] of Object.entries(ui.levels)) spaces[spaceId] = level
  return { v: 1, enabled: ui.enabled, spaces, askBeforeEachWrite: false }
}
