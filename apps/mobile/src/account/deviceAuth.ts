// Device authentication and screen-capture blocking for the recovery phrase. These are optional fallbacks when the Expo
// native modules are not available in this build, which lets the UI compile
// and run without adding new native dependencies.

import { useEffect } from 'react'
import { Alert } from 'react-native'

export type AuthResult = 'ok' | 'cancelled'

async function tryLocalAuth() {
  try {
    return await import('expo-local-authentication')
  } catch {
    return null
  }
}

async function tryScreenCapture() {
  try {
    return await import('expo-screen-capture')
  } catch {
    return null
  }
}

function confirmNoLock(): Promise<boolean> {
  return new Promise((resolve) => {
    Alert.alert(
      'No screen lock on this device',
      "This device has no fingerprint, face or PIN set up, so PeerNotes can't check that it's you before showing your recovery phrase. Anyone who can unlock this phone could see it. Show it anyway?",
      [
        {
          text: 'Cancel',
          style: 'cancel',
          onPress: () => {
            resolve(false)
          }
        },
        {
          text: 'Show anyway',
          onPress: () => {
            resolve(true)
          }
        }
      ],
      {
        cancelable: true,
        onDismiss: () => {
          resolve(false)
        }
      }
    )
  })
}

/**
 * Ask for biometrics / device PIN. If the module is missing or the device has
 * no screen lock at all, explain that and let the user continue instead of
 * blocking them.
 */
export async function requireDeviceAuth(reason: string): Promise<AuthResult> {
  const mod = await tryLocalAuth()
  if (mod === null) {
    return (await confirmNoLock()) ? 'ok' : 'cancelled'
  }
  const SecurityLevel = mod.SecurityLevel ?? { NONE: 0 }
  let level = SecurityLevel.NONE
  try {
    level = await mod.getEnrolledLevelAsync()
  } catch {
    // treat as unknown: fall through to the explanatory confirm
  }
  if (level === SecurityLevel.NONE) {
    return (await confirmNoLock()) ? 'ok' : 'cancelled'
  }
  const res = await mod.authenticateAsync({
    promptMessage: reason,
    cancelLabel: 'Cancel',
    disableDeviceFallback: false
  })
  return res.success ? 'ok' : 'cancelled'
}

const CAPTURE_KEY = 'peernotes-phrase'

/** While `active`, block screenshots, screen recording and the recents preview when the module is installed. */
export function useBlockScreenCapture(active: boolean): void {
  useEffect(() => {
    let cancelled = false
    const modRef = { current: null as Awaited<ReturnType<typeof tryScreenCapture>> }
    void tryScreenCapture().then((m) => {
      if (cancelled) return
      modRef.current = m
      if (active && m !== null) {
        void m.preventScreenCaptureAsync(CAPTURE_KEY).catch(() => {})
      }
    })
    return () => {
      cancelled = true
      const m = modRef.current
      if (m !== null) void m.allowScreenCaptureAsync(CAPTURE_KEY).catch(() => {})
    }
  }, [active])
}
