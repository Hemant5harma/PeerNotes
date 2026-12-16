// Android background sync: a Notifee foreground service
// keeps the Bare worklet — and with it the peer-to-peer sync engine — running
// after the app moves to the background. While it runs, App.tsx skips the
// usual `backend.worklet.suspend()` on background and only flushes the editor.
//
// Note: @notifee/react-native ships no Expo config plugin (the docs are
// wrong — see invertase/notifee#1121), so the 'sync' channel is created at
// runtime below rather than by a config plugin. Notifee itself is picked up
// by autolinking, and the FGS permissions live in app.json.

import { Platform } from 'react-native'
import notifee, { AndroidForegroundServiceType, AndroidImportance, EventType, type Event } from '@notifee/react-native'
import { Paths } from 'expo-file-system'
import * as LegacyFileSystem from 'expo-file-system/legacy'

import { effectiveBackgroundSyncEnabled } from './backgroundSyncDecision'

const CHANNEL_ID = 'sync'
const NOTIFICATION_ID = 'peernotes-sync'
const PREFERENCES_FILE = 'background-sync.json'

// ---- persisted preference -------------------------------------------------

function documentUri(): string {
  try {
    const uri = Paths.document.uri
    if (typeof uri === 'string' && uri !== '') return uri
  } catch {
    // New Paths API unavailable — fall back to the legacy API.
  }
  return (LegacyFileSystem as { documentDirectory?: string | null }).documentDirectory ?? ''
}

/** Read the persisted toggle, or null when it was never saved / is unreadable. */
export async function readBackgroundSyncPreference(): Promise<boolean | null> {
  const base = documentUri()
  if (base === '') return null
  try {
    const parsed = JSON.parse(await LegacyFileSystem.readAsStringAsync(base + PREFERENCES_FILE)) as {
      enabled?: unknown
    }
    return typeof parsed.enabled === 'boolean' ? parsed.enabled : null
  } catch {
    return null
  }
}

/** Persist the toggle; best-effort, a failure only loses it for next launch. */
async function writePersisted(on: boolean): Promise<void> {
  const base = documentUri()
  if (base === '') return
  try {
    await LegacyFileSystem.writeAsStringAsync(base + PREFERENCES_FILE, JSON.stringify({ enabled: on }))
  } catch {
    // The toggle stays in memory for this session.
  }
}

// ---- in-memory state + listeners -------------------------------------------

let backgroundSyncEnabled = false
const listeners = new Set<(on: boolean) => void | Promise<void>>()

// Waits for listeners, so Pause resolves only after App.tsx has suspended the worklet.
async function setState(on: boolean): Promise<void> {
  backgroundSyncEnabled = on
  await Promise.all(
    [...listeners].map(async (cb) => {
      try {
        await cb(on)
      } catch {
        // A failed listener may leave the worklet running after Pause.
      }
    })
  )
}

/** Current background-sync state (starts as off until `initBackgroundSync`). */
export function isBackgroundSyncEnabled(): boolean {
  return backgroundSyncEnabled
}

/** Subscribe to background-sync state changes. Returns an unsubscribe function. */
export function onBackgroundSyncEnabledChanged(cb: (on: boolean) => void | Promise<void>): () => void {
  listeners.add(cb)
  return () => {
    listeners.delete(cb)
  }
}

// ---- foreground service ------------------------------------------------------

let runnerRegistered = false
let pauseWired = false

async function handleSyncEvent(event: Event): Promise<void> {
  if (event.type !== EventType.ACTION_PRESS) return
  if (event.detail.pressAction?.id !== 'pause') return
  if (event.detail.notification?.id !== NOTIFICATION_ID) return
  // "Pause" turns background sync off, which also stops the service.
  const { setSetting } = await import('./settings')
  await setSetting('sync.backgroundSync', false)
}

// Notifee expects its background handler at startup (it warns otherwise), so
// register it when this module loads; it only acts on the sync "Pause" action.
if (Platform.OS === 'android') {
  notifee.onBackgroundEvent(handleSyncEvent)
}

/**
 * Notifee requires a registered long-running task before any notification
 * with `asForegroundService` is displayed. The runner resolves only when the
 * service is stopped (`stopForegroundService`), which is what keeps the
 * worklet alive for the service's lifetime.
 */
function ensureForegroundRunner(): void {
  if (runnerRegistered) return
  runnerRegistered = true
  notifee.registerForegroundService(() => {
    return new Promise<void>(() => {
      // Wire the notification's "Pause" quick action once. Notifee routes
      // events to onForegroundEvent while the app is open and to
      // onBackgroundEvent while it is backgrounded, so handle both.
      if (pauseWired) return
      pauseWired = true
      notifee.onForegroundEvent(handleSyncEvent)
    })
  })
}

/** Start the sync foreground service. Resolves false when it could not start. */
export async function startForegroundService(): Promise<boolean> {
  if (Platform.OS !== 'android') return false
  try {
    ensureForegroundRunner()
    // Fires the Android 13+ POST_NOTIFICATIONS prompt when needed. The
    // service still runs if the user declines — the OS only hides the
    // notification — so the result is intentionally not gated on.
    await notifee.requestPermission().catch(() => {})
    await notifee.createChannel({
      id: CHANNEL_ID,
      name: 'Sync',
      importance: AndroidImportance.LOW
    })
    await notifee.displayNotification({
      id: NOTIFICATION_ID,
      title: 'PeerNotes',
      body: 'PeerNotes is keeping your notes in sync',
      android: {
        channelId: CHANNEL_ID,
        asForegroundService: true,
        foregroundServiceTypes: [AndroidForegroundServiceType.FOREGROUND_SERVICE_TYPE_DATA_SYNC],
        ongoing: true,
        actions: [{ title: 'Pause', pressAction: { id: 'pause' } }]
      }
    })
    return true
  } catch {
    return false
  }
}

/** Stop the sync foreground service and remove its notification. */
export async function stopForegroundService(): Promise<void> {
  if (Platform.OS !== 'android') return
  try {
    await notifee.stopForegroundService()
  } catch {
    // The service may still be running after a failed stop.
  }
  try {
    await notifee.cancelNotification(NOTIFICATION_ID)
  } catch {
    // A failed cancellation may leave the sync notification visible.
  }
}

/**
 * Turn background sync on/off: starts/stops the foreground service, persists
 * the resulting state, and resolves to the new effective state (starting can
 * fail, e.g. when native bits are unavailable).
 */
export async function setBackgroundSyncEnabled(on: boolean): Promise<boolean> {
  const change = pendingChange.then(() => applyBackgroundSync(on))
  // A failed change must not block the ones queued after it.
  pendingChange = change.catch(() => isBackgroundSyncEnabled())
  return change
}

let pendingChange = Promise.resolve(false)

async function applyBackgroundSync(on: boolean): Promise<boolean> {
  let enabled = false
  if (on) {
    enabled = await startForegroundService()
  } else {
    await stopForegroundService()
    enabled = effectiveBackgroundSyncEnabled(false, false)
  }
  await writePersisted(enabled)
  await setState(enabled)
  return enabled
}

let initialized: Promise<boolean> | null = null

/**
 * Restore the persisted preference on app start, restarting the service when
 * background sync was previously enabled. Idempotent; never rejects.
 */
export function initBackgroundSync(): Promise<boolean> {
  if (initialized === null) {
    initialized = (async () => {
      // Settings startup applies the same preference as the toggle and Pause.
      const { initializeSettings } = await import('./settings')
      await initializeSettings()
      return isBackgroundSyncEnabled()
    })().catch(() => isBackgroundSyncEnabled())
  }
  return initialized
}
