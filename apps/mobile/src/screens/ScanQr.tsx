// QR codes carry a code. The current screen decides whether to join a space
// or add this device to an account.
import React, { useCallback, useEffect, useRef, useState } from 'react'
import { ActivityIndicator, Linking, StyleSheet, ScrollView, Text, View } from 'react-native'
import { CameraView, useCameraPermissions } from 'expo-camera'
import type { BarcodeScanningResult } from 'expo-camera'

import { ApiError, call } from '../api'
import { LINK_TIMEOUT_MS, defaultDeviceName, markOnboarded } from '../account'
import { Body, Button, Header, Screen } from '../account/ui'
import { requestSyncNotificationPermission } from '../foreground'
import { useBackendEvent } from '../hooks/useBackendEvent'
import { userMessage } from '../labels'
import { useBackHandler, useNav } from '../nav'
import { parseLinkQr } from '../qr'
import { setSelectedSpace } from '../selectedSpace'
import { QR_DARK, QR_LIGHT } from '@peernotes/shared/qr-style'
import { useTheme } from '../theme'

import { radii as corner, space as spacing, type as textSize, weight as textWeight } from '../theme/tokens'

const MANUAL_ENTRY_LABEL = 'Enter the code instead'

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
            const { spaceId } = await call<{ spaceId: string }>(
              'join.withCode',
              { code },
              { timeoutMs: LINK_TIMEOUT_MS }
            )
            setSelectedSpace(spaceId)
          } else {
            await call('account.link.join', { code, deviceName: defaultDeviceName('') }, { timeoutMs: LINK_TIMEOUT_MS })
            await markOnboarded()
          }
          await nav.reset('home')
          if (!fromSpace) void requestSyncNotificationPermission()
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

  const enterCode = () => {
    if (fromSpace) nav.pop()
    else nav.replace('join')
  }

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
        <ScrollView contentContainerStyle={s.permission}>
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
          <Button kind="link" label={MANUAL_ENTRY_LABEL} onPress={enterCode} />
        </ScrollView>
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
      <View style={[s.cameraWrap, { backgroundColor: QR_DARK }]}>
        <CameraView
          style={s.camera}
          barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
          onBarcodeScanned={scanning && !busy ? onScanned : undefined}
          onMountError={() => {
            setError('The camera could not start. Try again, or enter the code instead.')
          }}
        />
        {!busy ? (
          <View pointerEvents="none" style={s.guide}>
            <View style={[s.finder, { borderColor: QR_LIGHT }]} />
            <View style={[s.hint, { backgroundColor: QR_DARK }]}>
              <Text style={[s.barText, { color: QR_LIGHT }]}>Point your camera at the PeerNotes QR code.</Text>
            </View>
          </View>
        ) : null}
        {error !== '' && !busy ? (
          <View style={[s.bar, s.error, { backgroundColor: QR_DARK }]} accessibilityLiveRegion="polite">
            <Text style={[s.barText, { color: QR_LIGHT }]}>{error}</Text>
          </View>
        ) : null}
        {busy ? (
          <View style={[s.busy, { backgroundColor: QR_DARK }]}>
            <ActivityIndicator size="large" color={QR_LIGHT} />
            <Text style={[s.busyText, { color: QR_LIGHT }]}>{joiningSpace ? 'Waiting for approval…' : progress}</Text>
            <Text style={[s.barText, { color: QR_LIGHT }]}>
              {joiningSpace
                ? 'Approve this join on the other device when it asks.'
                : 'Approve this device on your other device when it asks.'}
            </Text>
            {joiningSpace ? <Button kind="secondary" label="Cancel" onPress={cancelJoin} /> : null}
          </View>
        ) : null}
      </View>
      {!busy ? (
        <View style={s.footer}>
          <Button kind="link" label={MANUAL_ENTRY_LABEL} onPress={enterCode} />
        </View>
      ) : null}
    </Screen>
  )
}

const s = StyleSheet.create({
  permission: { flexGrow: 1, padding: spacing.xl, justifyContent: 'center', gap: spacing.lg },
  permissionTitle: { fontSize: textSize.title, fontWeight: textWeight.semibold, textAlign: 'center' },
  cameraWrap: { flex: 1 },
  camera: { flex: 1 },
  bar: { position: 'absolute', left: 16, right: 16, borderRadius: corner.card, padding: 12 },
  guide: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    justifyContent: 'center',
    alignItems: 'center',
    gap: spacing.xl,
    paddingHorizontal: spacing.lg
  },
  finder: {
    width: 224,
    maxWidth: '75%',
    aspectRatio: 1,
    maxHeight: '64%',
    borderWidth: 2,
    borderRadius: corner.dialog
  },
  hint: { borderRadius: corner.card, paddingHorizontal: spacing.xs },
  footer: { paddingVertical: spacing.sm, paddingHorizontal: spacing.lg },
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
