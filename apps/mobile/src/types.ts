import type { SpaceAccess } from '@peernotes/shared/space-access'

export type SyncStateName =
  'paused' | 'offline' | 'solo' | 'searching' | 'no-peers' | 'syncing' | 'up-to-date' | 'update-required' | 'error'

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
  excerpt: string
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
export type Note = NoteSummary & { body: string; ydoc?: string; inkCursor?: string }

// docs/developers/note-history.md - note version history (v2 core).
export type VersionKind = 'auto' | 'named' | 'restore' | 'ai'

export type NoteVersion = {
  versionId: string
  createdAt: number
  deviceId: string
  deviceName: string
  kind: VersionKind
  label: string | null
  size: number
}
