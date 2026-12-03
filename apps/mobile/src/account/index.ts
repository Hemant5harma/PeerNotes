// Account helpers shared by the onboarding, Settings and device screens
// (docs/developers/accounts.md). Nothing here ever touches the
// recovery phrase: the words only live in component state on the screens that
// show or ask for them.

import { useCallback, useEffect, useRef, useState } from 'react'
import { Platform } from 'react-native'
import * as LegacyFileSystem from 'expo-file-system/legacy'

import { call, onEvent } from '../api'

export type AccountDevice = {
  deviceId: string
  name: string
  platform: string | null
  /** Derived by core from the platform. */
  kind?: 'desktop' | 'phone' | 'server' | 'unknown'
  thisDevice: boolean
  online: boolean
  lastSeen: number
}

export type AccountState = 'ready' | 'waiting-for-devices' | 'restoring' | 'interrupted'

export type AccountStatus = {
  personId: string
  displayName: string
  deviceName: string
  phraseShown: boolean
  phraseSaved: boolean
  /** false on a device that does not hold the account key (add-device-keys) */
  hasAccountKey?: boolean
  account: { state: AccountState; since: number | null }
  devices: AccountDevice[]
}

/** Keeps `account.status` fresh: loads on mount and on every `account.changed` event. */
export function useAccountStatus(pollMs = 0): {
  status: AccountStatus | null
  error: unknown
  refresh: () => Promise<void>
} {
  const [status, setStatus] = useState<AccountStatus | null>(null)
  const [error, setError] = useState<unknown>(null)
  const alive = useRef(true)

  const refresh = useCallback(async () => {
    try {
      const next = await call<AccountStatus>('account.status', {})
      if (!alive.current) return
      setStatus(next)
      setError(null)
    } catch (e) {
      if (alive.current) setError(e)
    }
  }, [])

  useEffect(() => {
    alive.current = true
    void refresh()
    const off = onEvent((name) => {
      if (name === 'account.changed' || name === 'spaces.changed') void refresh()
    })
    const timer =
      pollMs > 0
        ? setInterval(() => {
            void refresh()
          }, pollMs)
        : null
    return () => {
      alive.current = false
      off()
      if (timer !== null) clearInterval(timer)
    }
  }, [refresh, pollMs])

  return { status, error, refresh }
}

// ---- first-run marker (a boolean, never the phrase) ------------------------------

const MARKER_FILE = 'onboarded.json'

function marker(): string {
  const base = (LegacyFileSystem as { documentDirectory?: string | null }).documentDirectory ?? ''
  return base === '' ? '' : base + MARKER_FILE
}

export async function isOnboarded(): Promise<boolean> {
  const file = marker()
  if (file === '') return false
  try {
    const info = await LegacyFileSystem.getInfoAsync(file)
    return info.exists
  } catch {
    return false
  }
}

export async function markOnboarded(): Promise<void> {
  const file = marker()
  if (file === '') return
  try {
    await LegacyFileSystem.writeAsStringAsync(file, '{"v":1}')
  } catch {
    // Not fatal: the first-run screen may show once more.
  }
}

// ---- phrase reminder, dismissible for the session ----------------------------------

let reminderDismissed = false
export function isReminderDismissed(): boolean {
  return reminderDismissed
}
export function dismissReminder(): void {
  reminderDismissed = true
}

// The reminder's button says "Save it now"; the text only states the risk.
export const PHRASE_REMINDER = "Your notes can't be recovered without a recovery phrase."

// ---- names -----------------------------------------------------------------------------

export function defaultDeviceName(personName: string): string {
  const kind = Platform.OS === 'android' ? 'Phone' : 'Device'
  const name = personName.trim()
  return name === '' ? `My ${kind}` : `${name}'s ${kind}`
}

/** "Unnamed device · a1b2": never shows the whole id, only a short tail. */
export function unnamedLabel(id: string): string {
  return `Unnamed device · ${id.slice(0, 4)}`
}

export function lastSeenText(device: AccountDevice, now = Date.now()): string {
  if (device.thisDevice) return 'This device'
  if (device.online) return 'Online now'
  if (!device.lastSeen) return 'Not seen yet'
  const minutes = Math.floor((now - device.lastSeen) / 60000)
  if (minutes < 1) return 'Last seen just now'
  if (minutes < 60) return `Last seen ${minutes} min ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `Last seen ${hours} hr ago`
  const days = Math.floor(hours / 24)
  return `Last seen ${days} day${days === 1 ? '' : 's'} ago`
}

// ---- linking ---------------------------------------------------------------------------

/** account.link.join waits for approval on the other device. */
export const LINK_TIMEOUT_MS = 300000

export function formatCodeInput(text: string): string {
  const digits = text.replace(/\D/g, '').slice(0, 8)
  return digits.length > 4 ? `${digits.slice(0, 4)} ${digits.slice(4)}` : digits
}
