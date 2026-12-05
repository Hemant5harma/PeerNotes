import { useEffect, useState } from 'react'
import { Alert, AppState, Platform } from 'react-native'
import Constants from 'expo-constants'
import NetInfo from '@react-native-community/netinfo'
import * as FileSystem from 'expo-file-system/legacy'
import * as IntentLauncher from 'expo-intent-launcher'
import { call } from '../api'
import { getSetting, initializeSettings, setSetting, watchSetting } from '../settings'
import { createUpdateStore, nativeFilePath, CHECK_PERIOD, type UpdateState } from './store'
import { errorMessages } from '../labels'

export const installedVersion = Constants.expoConfig?.version ?? '0.0.0'
// Store builds set extra.updater = false and leave update checks/install disabled.
const enabled = Platform.OS === 'android' && Constants.expoConfig?.extra?.updater !== false
let permissionGuided = false

async function canDownload(): Promise<boolean> {
  const network = await NetInfo.fetch()
  return (
    network.isConnected === true &&
    network.isInternetReachable !== false &&
    (network.type === 'wifi' || getSetting<boolean>('updates.mobileData', false) === true)
  )
}

export const updates = createUpdateStore({
  enabled,
  version: installedVersion,
  initialize: initializeSettings,
  get: getSetting,
  set: setSetting,
  now: Date.now,
  async fetchText(url) {
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 30000)
    try {
      const response = await fetch(url, {
        signal: controller.signal,
        credentials: 'omit',
        headers: { 'User-Agent': 'PeerNotes/' + installedVersion }
      })
      if (!response.ok) throw new Error('Feed unavailable')
      return await response.text()
    } finally {
      clearTimeout(timeout)
      controller.abort()
    }
  },
  canDownload,
  async download(url, filename, progress) {
    if (!FileSystem.cacheDirectory) throw new Error('Cache unavailable')
    const uri = FileSystem.cacheDirectory + filename
    const task = FileSystem.createDownloadResumable(
      url,
      uri,
      { headers: { 'User-Agent': 'PeerNotes/' + installedVersion } },
      (event) => {
        progress(
          event.totalBytesExpectedToWrite > 0 ? (event.totalBytesWritten / event.totalBytesExpectedToWrite) * 100 : 0
        )
      }
    )
    // Cancel if Wi-Fi is lost instead of silently continuing over mobile data.
    let disallowed = false
    const off = NetInfo.addEventListener((network) => {
      if (network.isConnected !== true || (network.type !== 'wifi' && !getSetting('updates.mobileData', false))) {
        disallowed = true
        void task.cancelAsync().catch(() => {
          /* Completion also checks this flag. */
        })
      }
    })
    const offPreference = watchSetting('updates.mobileData', () => {
      void canDownload()
        .then((allowed) => {
          if (!allowed) {
            disallowed = true
            void task.cancelAsync().catch(() => {
              /* Completion also checks this flag. */
            })
          }
        })
        .catch(() => {
          /* NetInfo will report the next network transition. */
        })
    })
    try {
      // Close the fetch/subscribe race before starting any APK transfer.
      if (disallowed || !(await canDownload())) throw new Error('Waiting for Wi-Fi')
      const result = await task.downloadAsync()
      if (disallowed || !result || result.status !== 200) throw new Error('Download interrupted')
      return result.uri
    } catch (error) {
      await FileSystem.deleteAsync(uri, { idempotent: true })
      throw error
    } finally {
      off()
      offPreference()
    }
  },
  remove: (uri) => FileSystem.deleteAsync(uri, { idempotent: true }),
  async listDownloads() {
    const dir = FileSystem.cacheDirectory
    return dir ? (await FileSystem.readDirectoryAsync(dir)).map((name) => dir + name) : []
  },
  async verifyFeed(manifest, sig) {
    const dir = FileSystem.cacheDirectory
    if (!dir) throw new Error('Cache unavailable')
    const uri = dir + 'PeerNotes-update-manifest.json'
    try {
      await FileSystem.writeAsStringAsync(uri, manifest)
      await call('updates.verifyFile', { path: nativeFilePath(uri), manifest, sig, platform: 'manifest-json' })
    } finally {
      await FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => {})
    }
  },
  verify: (params) => call<unknown>('updates.verifyFile', params, { timeoutMs: 120000 }),
  async install(uri) {
    // Expo exposes no canRequestPackageInstalls query. Guide once per app run;
    // Android still enforces permission and signing identity on every attempt.
    if (!permissionGuided) {
      Alert.alert(
        'Allow PeerNotes to install updates',
        'Allow PeerNotes on the next screen, then return and tap Install again.',
        [
          { text: 'Cancel', style: 'cancel' },
          {
            text: 'Open settings',
            onPress: () => {
              void IntentLauncher.startActivityAsync('android.settings.MANAGE_UNKNOWN_APP_SOURCES', {
                data: 'package:app.peernotes.mobile'
              })
                .then(() => {
                  permissionGuided = true
                })
                .catch(() => {
                  Alert.alert(
                    'Couldn’t open settings',
                    'Open Android Settings and allow PeerNotes to install unknown apps, then tap Install again.'
                  )
                })
            }
          }
        ]
      )
      return
    }
    try {
      const contentUri = await FileSystem.getContentUriAsync(uri)
      await IntentLauncher.startActivityAsync('android.intent.action.VIEW', {
        data: contentUri,
        flags: 1 | 0x10000000,
        type: 'application/vnd.android.package-archive'
      })
    } catch {
      permissionGuided = false
      Alert.alert('Couldn’t install update', 'Tap Install again to check that PeerNotes is allowed to install updates.')
    }
  }
})

// Mounted in the persistent navigator, after its first screen has rendered.
export function useUpdaterLifecycle(started: boolean): void {
  useEffect(() => {
    if (!started || !enabled) return
    let alive = true
    let lastAttempt = 0
    const tick = () => {
      if (!alive || AppState.currentState !== 'active' || Date.now() - lastAttempt < CHECK_PERIOD) return
      lastAttempt = Date.now()
      void updates.check(true)
    }
    const first = setTimeout(tick, 0)
    const timer = setInterval(tick, CHECK_PERIOD)
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') tick()
    })
    const offNetwork = NetInfo.addEventListener(() => {
      const snapshot = updates.getSnapshot()
      if (AppState.currentState === 'active' && snapshot.status.state === 'idle' && snapshot.available)
        void updates.download()
    })
    void updates.load()
    return () => {
      alive = false
      clearTimeout(first)
      clearInterval(timer)
      sub.remove()
      offNetwork()
    }
  }, [started])
}

export function useUpdates() {
  const [snapshot, setSnapshot] = useState(updates.getSnapshot)
  useEffect(() => {
    const off = updates.subscribe(() => setSnapshot(updates.getSnapshot()))
    setSnapshot(updates.getSnapshot())
    return off
  }, [])
  return snapshot
}

export function updateResult(status: UpdateState): string {
  switch (status.state) {
    case 'checking':
      return 'Checking…'
    case 'downloading':
      return `Downloading… ${Math.round(status.percent)}%`
    case 'up-to-date':
      return "You're up to date"
    case 'ready':
      return 'Update ready'
    case 'failed':
      if (status.reason === 'stale') return 'The update feed looks stale or rolled back'
      return status.reason === 'unverified' ? errorMessages.UPDATE_UNVERIFIED : errorMessages.UPDATE_FAILED
    default:
      return ''
  }
}
