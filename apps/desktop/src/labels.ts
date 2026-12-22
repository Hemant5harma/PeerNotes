import type { SyncStateName } from './types'
import { ApiError } from './api'

export const syncLabels: Record<
  SyncStateName,
  { short: string; text: string; color: 'grey' | 'blue' | 'amber' | 'green' | 'red' }
> = {
  paused: {
    short: 'Paused',
    text: 'Sync pauses while PeerNotes is in the background. It catches up when you reopen it.',
    color: 'grey'
  },
  offline: {
    short: 'Offline',
    text: 'You appear to be offline. Notes are saved on this device and will sync later.',
    color: 'grey'
  },
  searching: {
    short: 'Looking for devices…',
    text: 'Searching for other devices in this notebook.',
    color: 'blue'
  },
  'no-peers': {
    short: 'Waiting for other devices',
    text: 'No other device is connected to this notebook. Notes are saved here and sync when another device connects.',
    color: 'amber'
  },
  solo: {
    short: 'Only on this device',
    text: 'Notes are saved on this device. Link another device to sync.',
    color: 'grey'
  },
  syncing: {
    short: 'Syncing…',
    text: 'Exchanging changes with {n} device(s).',
    color: 'blue'
  },
  'up-to-date': {
    short: 'Up to date',
    text: 'Up to date with {names}.',
    color: 'green'
  },
  'update-required': {
    short: 'Update required',
    text: 'This notebook has changes from a newer version of PeerNotes. Update the app to keep syncing.',
    color: 'red'
  },
  error: {
    short: 'Sync error',
    text: 'Something went wrong: {message}. Your saved notes are safe on this device.',
    color: 'red'
  }
}

export function syncText(state: {
  state: SyncStateName
  peers: { displayName: string; deviceLabel: string; upToDate: boolean }[]
  message: string | null
}): string {
  const entry = syncLabels[state.state]
  let text = entry.text
  const activePeers = state.peers.filter((p) => !p.upToDate)
  if (state.state === 'syncing') {
    text = text.replace('{n}', String(activePeers.length || state.peers.length))
  }
  if (state.state === 'up-to-date') {
    const names = state.peers.length
      ? state.peers.map((p) => p.displayName || p.deviceLabel || 'Unknown device').join(', ')
      : 'no other devices'
    text = text.replace('{names}', names)
  }
  if (state.state === 'error') {
    text = text.replace('{message}', state.message || 'unknown error')
  }
  return text
}

export const errorMessages: Record<string, string> = {
  NAME_TAKEN: 'A folder with this name already exists here. Choose another name.',
  NOT_READY: 'PeerNotes is still starting. Wait a moment, then retry.',
  NOT_WRITABLE:
    "This device can't edit this notebook yet. If you just joined, wait for the inviter's device to finish adding you.",
  WRONG_CODE_TYPE:
    'This code belongs to the other flow. Use a device code to add your own device, or a space code to join a space.',
  OWNER_PROTECTED: 'The space owner cannot be removed or demoted.',
  OWNER_ONLY: 'Only the space owner can do that.',
  ALREADY_MEMBER: 'This person or device is already a member.',
  DEVICE_CAP: 'This person already has the maximum of 10 devices in this space.',
  NOT_ADMIN: 'Only admins of this space can do that.',
  PERSONAL_SPACE: 'Your Personal space is private and cannot be shared. Create a shared space instead.',
  REMOVED: 'This device was removed from the notebook. You can still read notes saved here.',
  CANNOT_LEAVE:
    "This device can't make changes in this space yet, so it can't leave it. Open PeerNotes on a device that can edit.",
  REQUEST_DISCONNECTED: 'That request is no longer connected. Ask them to try again.',
  LAST_ADMIN: "You're the last admin. Make someone else an admin first. Only the owner can delete the space.",
  INVALID_INVITE: "That invite isn't valid. Ask for a new one and paste the whole text.",
  INVALID_CODE: 'Enter the 8-digit code shown on your other device.',
  CODE_NOT_FOUND:
    'Couldn\'t find that code. Check it and keep the other device online with the code open in "Share & members" or "Settings → Your account & devices → Add a device".',
  JOIN_DENIED: "The other device didn't allow this request.",
  JOIN_TIMEOUT: "Couldn't reach the inviting device. Make sure it has PeerNotes open and is online, then try again.",
  JOIN_CANCELLED: 'Joining cancelled.',
  ALREADY_JOINED: 'This device is already in that notebook.',
  BUSY: 'Another join is in progress.',
  UPDATE_REQUIRED: 'Update PeerNotes to keep using this notebook.',
  UPDATE_UNVERIFIED: 'The update could not be verified',
  UPDATE_FAILED: "Couldn't check or download the update. Try again when you're online.",
  NOT_FOUND: 'That item no longer exists.'
}

export function userMessage(err: unknown): string {
  if (!(err instanceof ApiError)) {
    if (err instanceof Error) return 'Something went wrong. Your saved notes are safe.'
    return 'Something went wrong. Your saved notes are safe.'
  }
  if (err.code === 'INVALID_INPUT') return err.message
  const known = errorMessages[err.code]
  if (known) return known
  return 'Something went wrong. Your saved notes are safe. (Diagnostics can help.)'
}

export const saveLabels = {
  editing: 'Editing…',
  saving: 'Saving…',
  saved: 'Saved on this device',
  error: 'Not saved — Retry'
} as const

Object.assign(errorMessages, {
  INVALID_PHRASE: "That recovery phrase doesn't add up. Check the highlighted word.",
  NOT_FRESH: 'This device already has notes, so it cannot be replaced by another account.',
  NOT_ACCOUNT_LINK: 'That code is for sharing a space, not for adding a device.',
  WEAK_PASSWORD: 'Use a password of at least 10 characters.',
  BAD_RECOVERY_FILE: 'The password is wrong or the file is damaged.',
  RECOVERY_FILE_TOO_NEW: 'This recovery file is from a newer PeerNotes. Update PeerNotes to open it.',
  NOT_RECOVERY_FILE: 'That is not a PeerNotes recovery file.',
  NO_ACCOUNT_KEY:
    "This device doesn't hold your account key. Use your first device, or the phrase or recovery file you saved.",
  LAST_ACCOUNT_KEY: 'Save your recovery phrase or a recovery file first. This is the only device with your account key.'
})
