// Live-cursor awareness bridge for PeerNotes.
//
// Each editor instance owns one `Awareness` object. It is always passed to
// y-codemirror.next so remote cursor positions can be rendered; sending and
// applying updates is controlled by `setEnabled` (used to implement the
// `editor.showCursors` setting).

import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate, removeAwarenessStates } from 'y-protocols/awareness'
import * as Y from 'yjs'

export interface PresenceOptions {
  /** Called with a base64 awareness update whenever local state changes. */
  onPresence?: (update: string) => void
  /** Minimum time between `onPresence` calls (ms). Defaults to 100. */
  throttleMs?: number
  /** How often to refresh active local state (ms). Defaults to 15000. */
  heartbeatMs?: number
}

interface PresenceState {
  user?: {
    name: string
    color: string
    colorLight: string
  }
  cursor?: unknown
}

/**
 * Encode bytes to base64. Uses `btoa`, which is available in browsers and in
 * Node ≥ 16.
 */
export function encodeBase64(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i])
  }
  return btoa(binary)
}

/**
 * Decode a base64 string to bytes. Uses `atob`, which is available in browsers
 * and Node ≥ 16.
 */
export function decodeBase64(b64: string): Uint8Array {
  const normalized = b64.replace(/\s/g, '')
  const binary = atob(normalized)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i)
  }
  return bytes
}

/** Stable hue (0-359) derived from a person id. */
function hueForPerson(personId: string): number {
  let hash = 0
  for (let i = 0; i < personId.length; i++) {
    hash = (hash << 5) - hash + personId.charCodeAt(i)
    hash |= 0
  }
  return Math.abs(hash) % 360
}

/** Return the user's display colour and a 33% alpha variant. */
export function colorForPerson(personId: string): { color: string; colorLight: string } {
  const h = hueForPerson(personId)
  return {
    color: `hsl(${h}, 70%, 45%)`,
    colorLight: `hsla(${h}, 70%, 45%, 0.33)`
  }
}

export interface Presence {
  /** Apply a remote awareness update (base64). */
  apply(update: string): void
  /** Set or update the local user's name/colour. */
  setUser(name: string, personId: string): void
  /** Enable/disable sending and receiving presence updates. */
  setEnabled(enabled: boolean): void
  /** Tell presence whether the editor currently has focus. */
  setFocused(focused: boolean): void
  /** Tear down timers and remove local state. */
  destroy(): void
  /** Read-only access for tests. */
  awareness: Awareness
}

export function createPresence(ydoc: Y.Doc, options: PresenceOptions = {}): Presence {
  const throttleMs = options.throttleMs ?? 100
  const heartbeatMs = options.heartbeatMs ?? 15000
  const onPresence = options.onPresence

  const awareness = new Awareness(ydoc)
  const clientID = ydoc.clientID
  let enabled = true
  let focused = false
  let heartbeatTimer: ReturnType<typeof setTimeout> | null = null
  let throttleTimer: ReturnType<typeof setTimeout> | null = null
  let pendingEmit = false
  let disposed = false
  let savedState: PresenceState | null = null

  const emitLocalUpdate = () => {
    if (disposed || !enabled || !onPresence) return
    const update = encodeAwarenessUpdate(awareness, [clientID])
    if (update.length === 0) return
    onPresence(encodeBase64(update))
  }

  const flushPending = () => {
    pendingEmit = false
    if (throttleTimer !== null) {
      clearTimeout(throttleTimer)
      throttleTimer = null
    }
    emitLocalUpdate()
  }

  const scheduleEmit = () => {
    pendingEmit = true
    if (throttleTimer !== null) return
    throttleTimer = setTimeout(() => {
      throttleTimer = null
      if (pendingEmit) {
        pendingEmit = false
        emitLocalUpdate()
      }
    }, throttleMs)
  }

  const startHeartbeat = () => {
    if (heartbeatTimer !== null) return
    heartbeatTimer = setTimeout(() => {
      heartbeatTimer = null
      if (!enabled || disposed) return
      const state = awareness.getLocalState()
      if (!focused && state?.cursor == null) return
      // An equal-clock packet is ignored by y-protocols. Advance the clock,
      // including while typing without a DOM focus notification.
      awareness.setLocalState(state)
      startHeartbeat()
    }, heartbeatMs)
  }

  const stopHeartbeat = () => {
    if (heartbeatTimer !== null) {
      clearTimeout(heartbeatTimer)
      heartbeatTimer = null
    }
  }

  const updateHandler = (_change: unknown, origin: unknown) => {
    if (origin === 'remote' || !enabled) return
    scheduleEmit()
    if (awareness.getLocalState()?.cursor != null) startHeartbeat()
  }
  awareness.on('update', updateHandler)

  const setFocused = (value: boolean) => {
    if (focused === value) return
    focused = value
    if (focused && enabled) startHeartbeat()
    else if (awareness.getLocalState()?.cursor == null) stopHeartbeat()
  }

  const setUser = (name: string, personId: string) => {
    const displayName = name.trim() || 'Anonymous'
    const { color, colorLight } = colorForPerson(personId || displayName)
    const user = {
      name: displayName,
      color,
      colorLight
    }
    if (enabled) awareness.setLocalStateField('user', user)
    else savedState = { ...savedState, user }
  }

  const apply = (update: string) => {
    if (!enabled || disposed) return
    try {
      applyAwarenessUpdate(awareness, decodeBase64(update), 'remote')
    } catch {
      // Malformed updates are ignored; the next valid one will refresh state.
    }
  }

  const setEnabled = (value: boolean) => {
    if (enabled === value) return
    if (value) {
      enabled = true
      awareness.setLocalState(savedState ?? {})
      savedState = null
      if (focused) startHeartbeat()
      // Re-announce so remote peers see us again.
      emitLocalUpdate()
    } else {
      stopHeartbeat()
      // Withdraw local state immediately and flush the final update.
      awareness.off('update', updateHandler)
      savedState = awareness.getLocalState()
      removeAwarenessStates(awareness, [clientID], 'local')
      emitLocalUpdate()
      enabled = false
      awareness.on('update', updateHandler)
    }
  }

  const destroy = () => {
    if (disposed) return
    stopHeartbeat()
    flushPending()
    awareness.off('update', updateHandler)
    removeAwarenessStates(awareness, [clientID], 'local')
    emitLocalUpdate()
    disposed = true
    awareness.destroy()
  }

  return {
    awareness,
    apply,
    setUser,
    setEnabled,
    setFocused,
    destroy
  }
}
