// QR codes carry a code. The current screen decides whether to join a space
// or add this device to an account.
import React, { useCallback, useEffect, useRef, useState } from 'react'
import { ActivityIndicator, Linking, StyleSheet, Text, View } from 'react-native'
import { CameraView, useCameraPermissions } from 'expo-camera'
import type { BarcodeScanningResult } from 'expo-camera'

import { ApiError, call } from '../api'
import { LINK_TIMEOUT_MS, defaultDeviceName, markOnboarded } from '../account'
import { Body, Button, Header, Screen } from '../account/ui'
import { useBackendEvent } from '../hooks/useBackendEvent'
import { userMessage } from '../labels'
import { useBackHandler, useNav } from '../nav'
import { parseLinkQr } from '../qr'
import { useTheme } from '../theme'

import { radii as corner, type as textSize, weight as textWeight } from '../theme/tokens'
export default function ScanQr() {
  const nav = useNav()
  const theme = useTheme()

  const [permission, requestPermission] = useCameraPermissions()
  const [scanning, setScanning] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [progress, setProgress] = useState('')
  const [joiningSpace, setJoiningSpace] = useState(false)
  const fromSpace = (nav.current.params as { space?: boolean } | undefined)?.space === true
  const busyRef = useRef(false)

  const cancelJoin = () => {
    call('join.cancel', {}).catch(() => {})
  }

  // A device pairing cannot be cancelled in flight; a space join can.
  useBackHandler(() => {
    if (!busy) return false
    if (joiningSpace) cancelJoin()
    return true
  })

  useBackendEvent('join.progress', (data: unknown) => {
    const d = data as { message?: string }
    if (typeof d?.message === 'string') setProgress(d.message)
  })

  // The camera permission is asked for here, only after "Scan QR code" was tapped.
  useEffect(() => {
    if (permission !== null && !permission.granted && permission.status === 'undetermined') void requestPermission()
  }, [permission, requestPermission])

  const onScanned = useCallback(
    (result: BarcodeScanningResult) => {
      if (busyRef.current) return
      const code = parseLinkQr(result.data)
      if (code === null) {
        setError("That isn't a PeerNotes code.")
        return
      }
      busyRef.current = true
      setScanning(false)
      setBusy(true)
      setError('')
      setJoiningSpace(fromSpace)
      setProgress('Looking for the device showing this code…')
      void (async () => {
        try {
          if (fromSpace) {
            await call('join.withCode', { code }, { timeoutMs: LINK_TIMEOUT_MS })
          } else {
            await call('account.link.join', { code, deviceName: defaultDeviceName('') }, { timeoutMs: LINK_TIMEOUT_MS })
            await markOnboarded()
          }
          nav.reset('home')
        } catch (e) {
          busyRef.current = false
          setBusy(false)
          setJoiningSpace(false)
          setScanning(true)
          if (!(e instanceof ApiError && e.code === 'JOIN_CANCELLED')) setError(userMessage(e))
        }
      })()
    },
    [nav, fromSpace]
  )

  if (permission === null) {
    return (
      <Screen>
        <Header
          title="Scan QR code"
          onBack={() => {
            nav.pop()
          }}
        />
      </Screen>
    )
  }

  if (!permission.granted) {
    return (
      <Screen>
        <Header
          title="Scan QR code"
          onBack={() => {
            nav.pop()
          }}
        />
        <View style={s.permission}>
          <Text style={[s.permissionTitle, { color: theme.colors.text }]}>Camera access needed</Text>
          <Body>PeerNotes uses the camera only to scan a QR code from your other device.</Body>
          {permission.canAskAgain ? (
            <Button
              label="Allow camera"
              onPress={() => {
                void requestPermission()
              }}
            />
          ) : (
            <Button
              kind="secondary"
              label="Open settings"
              onPress={() => {
                void Linking.openSettings()
              }}
            />
          )}
          <Button
            kind="secondary"
            label="Enter code instead"
            onPress={() => {
              if (fromSpace) nav.pop()
              else nav.replace('join')
            }}
          />
        </View>
      </Screen>
    )
  }

  return (
    <Screen>
      <Header
        title="Scan QR code"
        onBack={
          busy
            ? joiningSpace
              ? cancelJoin
              : undefined
            : () => {
                nav.pop()
              }
        }
      />
      <View style={s.cameraWrap}>
        <CameraView
          style={s.camera}
          barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
          onBarcodeScanned={scanning && !busy ? onScanned : undefined}
          onMountError={() => {
            setError('The camera could not start. Try again, or enter the code instead.')
          }}
        />
        <View style={[s.bar, s.hint, { backgroundColor: theme.colors.scrim }]}>
          <Text style={[s.barText, { color: theme.colors.paper }]}>
            Point the camera at the QR code on the other device
          </Text>
        </View>
        {error !== '' && !busy ? (
          <View style={[s.bar, s.error, { backgroundColor: theme.colors.scrim }]} accessibilityLiveRegion="polite">
            <Text style={[s.barText, { color: theme.colors.paper }]}>{error}</Text>
          </View>
        ) : null}
        {busy ? (
          <View style={[s.busy, { backgroundColor: theme.colors.scrim }]}>
            <ActivityIndicator size="large" color={theme.colors.paper} />
            <Text style={[s.busyText, { color: theme.colors.paper }]}>
              {joiningSpace ? 'Waiting for approval…' : progress}
            </Text>
            <Text style={[s.barText, { color: theme.colors.paper }]}>
              {joiningSpace
                ? 'Approve this join on the other device when it asks.'
                : 'Approve this device on your other device when it asks.'}
            </Text>
            {joiningSpace ? <Button kind="secondary" label="Cancel" onPress={cancelJoin} /> : null}
          </View>
        ) : null}
      </View>
    </Screen>
  )
}

const s = StyleSheet.create({
  permission: { flex: 1, padding: 24, justifyContent: 'center', gap: 16 },
  permissionTitle: { fontSize: textSize.title, fontWeight: textWeight.semibold, textAlign: 'center' },
  cameraWrap: { flex: 1 },
  camera: { flex: 1 },
  bar: { position: 'absolute', left: 16, right: 16, borderRadius: corner.card, padding: 12 },
  hint: { top: 16 },
  error: { bottom: 24 },
  barText: { fontSize: textSize.body, lineHeight: 21, textAlign: 'center' },
  busy: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 16,
    padding: 24
  },
  busyText: { fontSize: textSize.title, fontWeight: textWeight.semibold, textAlign: 'center' }
})
