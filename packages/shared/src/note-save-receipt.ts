export type SaveStatus = 'clean' | 'dirty' | 'saving' | 'error'
export type NoteSyncStatus = 'synced' | 'pending' | 'offline'
export type SpaceSyncStatus = { spaceId: string; state: string; activeOthers?: number }

export const SAVE_RECEIPT_DELAY_MS = 650
export const SYNC_RECEIPT_REFRESH_MS = 5000

export function spaceSyncReceipt(space: Omit<SpaceSyncStatus, 'spaceId'> | undefined): NoteSyncStatus {
  if (
    space?.state === 'solo' ||
    space?.state === 'offline' ||
    space?.state === 'no-peers' ||
    space?.activeOthers === 0
  ) {
    return 'offline'
  }
  return 'pending'
}

const syncLabels = {
  synced: 'Synced',
  pending: 'Not synced yet',
  offline: 'Offline'
}

export function noteSaveReceipt(status: SaveStatus, showSaving: boolean, sync: NoteSyncStatus | null) {
  if (status === 'error') return { state: 'error', saveLabel: "Couldn't save · Retry", syncLabel: null } as const
  if (status !== 'clean' && showSaving) return { state: 'saving', saveLabel: 'Saving…', syncLabel: null } as const

  const state = sync === null || (status !== 'clean' && sync === 'synced') ? 'pending' : sync
  const saveLabel = status === 'clean' ? 'Saved on this device' : 'Unsaved changes'
  return { state, saveLabel, syncLabel: syncLabels[state] }
}
