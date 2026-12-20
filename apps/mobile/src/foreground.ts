// Android background sync: a Notifee foreground service
// keeps the Bare worklet — and with it the peer-to-peer sync engine — running
// after the app moves to the background. While it runs, App.tsx skips the
// usual `backend.worklet.suspend()` on background and only flushes the editor.
//
// Note: @notifee/react-native ships no Expo config plugin (the docs are
// wrong — see invertase/notifee#1121), so the 'sync' channel is created at
// runtime below rather than by a config plugin. Notifee itself is picked up
// by autolinking, and the FGS permissions live in app.json.

import { AppState, PermissionsAndroid, Platform, TurboModuleRegistry, type TurboModule } from 'react-native'
import notifee, {
  AlarmType,
  AndroidForegroundServiceType,
  AndroidImportance,
  AuthorizationStatus,
  EventType,
  TriggerType,
  type Event
} from '@notifee/react-native'
import { Paths } from 'expo-file-system'
import * as LegacyFileSystem from 'expo-file-system/legacy'

import { effectiveBackgroundSyncEnabled } from './backgroundSyncDecision'

const CHANNEL_ID = 'sync'
const NOTIFICATION_ID = 'peernotes-sync'
const REST_NOTIFICATION_ID = 'peernotes-sync-rest'
const REST_AFTER_MS = 5.5 * 60 * 60 * 1000
const PREFERENCES_FILE = 'background-sync.json'
const NOTIFICATION_PERMISSION_FILE = 'sync-notification-requested'
const hasDataSyncTimeLimit = Platform.OS === 'android' && Number(Platform.Version) >= 35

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

let permissionRequest: Promise<void> | null = null

export function requestSyncNotificationPermission(): Promise<void> {
  if (Platform.OS !== 'android' || Number(Platform.Version) < 33) return Promise.resolve()
  permissionRequest ??= (async () => {
    const settings = await notifee.getNotificationSettings()
    if (settings.authorizationStatus !== AuthorizationStatus.DENIED) return
    // Android's Notifee status is also DENIED before the first prompt.
    const base = documentUri()
    const file = base + NOTIFICATION_PERMISSION_FILE
    if (base && (await LegacyFileSystem.readAsStringAsync(file).catch(() => '')) === 'true') return
    const permissions = TurboModuleRegistry.get<
      TurboModule & {
        shouldShowRequestPermissionRationale(permission: string): Promise<boolean>
      }
    >('PermissionsAndroid')
    if (await permissions?.shouldShowRequestPermissionRationale(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS))
      return
    if (AppState.currentState !== 'active') return
    await notifee.requestPermission()
    if (base) await LegacyFileSystem.writeAsStringAsync(file, 'true')
  })()
    .catch(() => {})
    .finally(() => {
      permissionRequest = null
    })
  return permissionRequest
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
let preferred = false
let backgroundSince = AppState.currentState === 'background' ? Date.now() : null
let restAt: number | null = null

async function handleSyncEvent(event: Event): Promise<void> {
  if (event.type === EventType.DELIVERED && event.detail.notification?.id === REST_NOTIFICATION_ID) {
    const deadline = event.detail.notification.data?.restAt
    await enqueueChange(async () => {
      if (
        backgroundSince !== null &&
        restAt !== null &&
        deadline === String(restAt) &&
        Date.now() >= restAt &&
        backgroundSyncEnabled
      ) {
        await restBackgroundSync()
      }
      return backgroundSyncEnabled
    })
    return
  }
  if (event.type !== EventType.ACTION_PRESS) return
  if (event.detail.pressAction?.id !== 'pause') return
  if (event.detail.notification?.id !== NOTIFICATION_ID) return
  // "Pause" turns background sync off, which also stops the service.
  const { setSetting } = await import('./settings')
  await setSetting('sync.backgroundSync', false)
}

if (Platform.OS === 'android') {
  notifee.onBackgroundEvent(handleSyncEvent)
  notifee.onForegroundEvent(handleSyncEvent)
  AppState.addEventListener('change', (next) => {
    if (next === 'background' && backgroundSince === null) {
      backgroundSince = Date.now()
      void enqueueChange(async () => {
        if (backgroundSyncEnabled) await scheduleRest()
        return backgroundSyncEnabled
      })
    } else if (next === 'active') {
      backgroundSince = null
      void enqueueChange(async () => {
        const deadlinePassed = restAt !== null && Date.now() >= restAt
        await cancelRest()
        if (preferred && (!backgroundSyncEnabled || deadlinePassed)) return applyBackgroundSync(true)
        return backgroundSyncEnabled
      })
    }
  })
}

/**
 * Notifee requires a registered long-running task before any notification
 * with `asForegroundService` is displayed. Resolving it would drop the service
 * out of the foreground before the app is ready to stop syncing.
 */
function ensureForegroundRunner(): void {
  if (runnerRegistered) return
  runnerRegistered = true
  notifee.registerForegroundService(() => new Promise<void>(() => {}))
}

/** Start the sync foreground service. Resolves false when it could not start. */
export async function startForegroundService(): Promise<boolean> {
  if (Platform.OS !== 'android') return false
  try {
    ensureForegroundRunner()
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

async function scheduleRest(): Promise<void> {
  if (!hasDataSyncTimeLimit || backgroundSince === null || restAt !== null) return
  restAt = backgroundSince + REST_AFTER_MS
  try {
    // Notifee emits DELIVERED even if Android hides the notification.
    await notifee.createTriggerNotification(
      {
        id: REST_NOTIFICATION_ID,
        title: 'Sync is resting',
        body: 'Open PeerNotes to keep your notes in sync.',
        data: { restAt: String(restAt) },
        android: { channelId: CHANNEL_ID, pressAction: { id: 'default' } }
      },
      { type: TriggerType.TIMESTAMP, timestamp: restAt, alarmManager: { type: AlarmType.SET_AND_ALLOW_WHILE_IDLE } }
    )
  } catch {
    if (backgroundSince !== null) await restBackgroundSync()
  }
}

async function cancelRest(): Promise<void> {
  if (!hasDataSyncTimeLimit) return
  restAt = null
  try {
    await notifee.cancelNotification(REST_NOTIFICATION_ID)
  } catch {
    // The delivery handler ignores alarms after the deadline is cleared.
  }
}

async function restBackgroundSync(): Promise<void> {
  await stopForegroundService()
  await setState(false)
}

let pendingChange = Promise.resolve(false)
// A new choice must reach disk even if the native start is still pending.
let pendingPreference = Promise.resolve(false)

function enqueueChange(task: () => Promise<boolean>): Promise<boolean> {
  const change = pendingChange.then(task)
  // A failed change must not block the ones queued after it.
  pendingChange = change.catch(isBackgroundSyncEnabled)
  return change
}

/** Save the user's choice and resolve to the service's effective state. */
export function setBackgroundSyncEnabled(on: boolean, restored?: 'legacy' | 'saved'): Promise<boolean> {
  const saved = pendingPreference.then(async () => {
    const ask = restored === undefined && on && !preferred
    preferred = on
    if (restored !== 'saved') await writePersisted(on)
    return ask
  })
  pendingPreference = saved
  return enqueueChange(async () => {
    const ask = await saved
    if (on === preferred) {
      // Android can keep a trigger from a previous app process.
      if (restored && on) await cancelRest()
      await applyBackgroundSync(on)
    }
    if (ask && preferred) void requestSyncNotificationPermission()
    return backgroundSyncEnabled
  })
}

async function applyBackgroundSync(on: boolean): Promise<boolean> {
  if (!on) {
    await cancelRest()
    await stopForegroundService()
  }
  const started = on && (await startForegroundService())
  const enabled = effectiveBackgroundSyncEnabled(on && preferred, started)
  if (started && !enabled) await stopForegroundService()
  await setState(enabled)
  if (backgroundSyncEnabled) await scheduleRest()
  return backgroundSyncEnabled
}

let initialized: Promise<boolean> | null = null

/**
 * Restore the persisted preference on app start, restarting the service when
 * background sync was previously enabled. Idempotent; never rejects.
 */
export function initBackgroundSync(): Promise<boolean> {
  if (initialized === null) {
    initialized = (async () => {
      const { initializeSettings } = await import('./settings')
      await initializeSettings()
      return pendingChange
    })().catch(isBackgroundSyncEnabled)
  }
  return initialized
}
