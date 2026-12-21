import type { SpaceAccess } from '@peernotes/shared/space-access'

export type SyncStateName =
  'paused' | 'offline' | 'searching' | 'no-peers' | 'solo' | 'syncing' | 'up-to-date' | 'update-required' | 'error'

export type InviteInfo = {
  inviteId: string
  role: SpaceRole
  createdAt: number
  expires: number
  status: 'active' | 'used' | 'expired' | 'revoked'
}

// Spaces, folders, notes and people as returned by the core RPCs.
export type SpaceRole = 'admin' | 'editor' | 'viewer'

export type Space = {
  memberCount?: number
  spaceId: string
  name: string
  kind: 'personal' | 'shared' | null
  person: string | null
  writable: boolean
  role: SpaceRole | null
  access?: SpaceAccess
}

export type Folder = {
  folderId: string
  parentId: string | null
  name: string
  order: string
  color: string | null
  icon: string | null
  sort: string | null
  view: string | null
  deleted: boolean
  deletedAt: number | null
}

export type NoteSummary = {
  noteId: string
  folderId: string
  name: string
  /** First lines of the body, Markdown stripped. Not provided by the list RPC yet; '' means a known-empty note. */
  excerpt?: string
  order: string
  pinned: boolean
  favorite: boolean
  color: string | null
  icon: string | null
  deleted: boolean
  updatedAt: number
  updatedBy: string
  seq: number
}

/**
 * `ydoc` is the note's merged Yjs state (base64) from notes.get. The editors
 * build their Y.Doc from it so local deltas merge with the backend history.
 */
export type Note = NoteSummary & { body: string; ydoc?: string }

export type Person = {
  personId: string
  role: SpaceRole
  status: 'active' | 'removed'
  displayName: string
  isMe?: boolean
  /** Set by members.list on the space owner (the creator), exactly one person. */
  owner?: boolean
  addedAt: number
  removedAt: number | null
}

declare global {
  interface Window {
    peernotes: {
      invoke: (
        method: string,
        params: object
      ) => Promise<{ ok: true; result: unknown } | { ok: false; error: { code: string; message: string } }>
      onEvent: (cb: (msg: { name: string; data: unknown }) => void) => () => void
      /** Saved settings, read synchronously by the preload so the first paint is right. */
      prefs?: Record<string, unknown>
      /** Whole-app scale for the Text size setting. */
      setZoomFactor?: (factor: number) => void
    }
  }
}
