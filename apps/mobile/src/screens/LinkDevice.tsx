// Add a device to your account by showing a QR code and an 8-digit code on this
// device. The code is short-lived and single-use.
import React, { useCallback, useEffect, useRef, useState } from 'react'
import { ActivityIndicator, ScrollView, StyleSheet, Text, View } from 'react-native'
import QRCode from 'react-native-qrcode-svg'
import * as Clipboard from 'expo-clipboard'

import { call } from '../api'
import { useBackendEvent } from '../hooks/useBackendEvent'
import { userMessage } from '../labels'
import { LINK_QR_PREFIX } from '../qr'
import { QR_DARK, QR_ECL, QR_LIGHT, QR_LOGO_SVG, qrLogoLayout } from '@peernotes/shared/qr-style'
import { useNav } from '../nav'
import { useTheme } from '../theme'
import { LockKeyhole } from 'lucide-react-native'
import { Body, Button, Header, Notice, Screen } from '../account/ui'

import { radii as corner, space as spacing, type as textSize, weight as textWeight } from '../theme/tokens'
type EndedReason = 'used' | 'expired' | 'cancelled' | 'too-many-attempts'

type LinkInfo = {
  linkId: string
  code: string
  expires: number
}

const REASON_TEXT: Record<EndedReason, string> = {
  used: 'Device linked ✓',
  expired: 'This code expired.',
  cancelled: 'This code stopped because PeerNotes went to the background. Tap New code.',
  'too-many-attempts': 'This code stopped after too many attempts. Tap New code.'
}

function formatRemaining(expires: number, now: number): string {
  const total = Math.max(0, Math.ceil((expires - now) / 1000))
  const m = Math.floor(total / 60)
  const s = total % 60
  return `${m}:${String(s).padStart(2, '0')}`
}

export default function LinkDevice() {
  const nav = useNav()
  const theme = useTheme()

  const [link, setLink] = useState<LinkInfo | null>(null)
  const [phase, setPhase] = useState<'creating' | 'active' | 'ended'>('creating')
  const [endedReason, setEndedReason] = useState<EndedReason | null>(null)
  const [error, setError] = useState('')
  const [now, setNow] = useState(Date.now())
  const [copied, setCopied] = useState(false)

  const linkRef = useRef<LinkInfo | null>(null)
  const endedRef = useRef(false)
  const deadRef = useRef(false)
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  // Leaving the screen ends any live link before it can be misused.
  useEffect(() => {
    return () => {
      deadRef.current = true
      const l = linkRef.current
      if (l !== null && !endedRef.current) {
        call('link.cancel', { linkId: l.linkId }).catch(() => {})
      }
    }
  }, [])

  useEffect(() => {
    if (phase !== 'active' || link === null) return
    const t = setInterval(() => {
      setNow(Date.now())
    }, 1000)
    return () => clearInterval(t)
  }, [phase, link])

  useEffect(() => {
    return () => {
      if (copiedTimer.current !== null) clearTimeout(copiedTimer.current)
    }
  }, [])

  const onLinkEnded = useCallback((data: unknown) => {
    const d = data as { linkId?: string; reason?: EndedReason }
    const l = linkRef.current
    if (l === null || d?.linkId !== l.linkId) return
    endedRef.current = true
    setEndedReason(d.reason ?? 'expired')
    setPhase('ended')
    if (d.reason === 'used') {
      void import('../foreground')
        .then(({ requestSyncNotificationPermission }) => requestSyncNotificationPermission())
        .catch(() => {})
    }
  }, [])

  useBackendEvent('link.ended', onLinkEnded)

  const startLink = useCallback(async () => {
    const previous = linkRef.current
    if (previous !== null && !endedRef.current) {
      call('link.cancel', { linkId: previous.linkId }).catch(() => {})
    }
    linkRef.current = null
    endedRef.current = false
    setLink(null)
    setEndedReason(null)
    setError('')
    setPhase('creating')
    try {
      const res = await call<LinkInfo>('account.link.create', {})
      if (deadRef.current) {
        call('link.cancel', { linkId: res.linkId }).catch(() => {})
        return
      }
      linkRef.current = res
      setLink(res)
      setNow(Date.now())
      setPhase('active')
    } catch (e) {
      if (deadRef.current) return
      setError(userMessage(e))
    }
  }, [])

  useEffect(() => {
    void startLink()
  }, [startLink])

  const copyCode = useCallback(async () => {
    if (link === null) return
    try {
      await Clipboard.setStringAsync(link.code)
      setCopied(true)
      if (copiedTimer.current !== null) clearTimeout(copiedTimer.current)
      copiedTimer.current = setTimeout(() => {
        setCopied(false)
      }, 2000)
    } catch {
      // ignore
    }
  }, [link])

  const newCode = useCallback(() => {
    void startLink()
  }, [startLink])

  return (
    <Screen>
      <Header title="Add a device" onBack={nav.pop} />
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        {phase === 'creating' ? (
          <View style={styles.centering}>
            {error !== '' ? (
              <>
                <Notice tone="danger" text={error} />
                <Button label="Retry" onPress={newCode} />
              </>
            ) : (
              <>
                <ActivityIndicator size="large" color={theme.colors.primary} />
                <Text style={[styles.muted, { color: theme.colors.textMuted }]}>Creating a code…</Text>
              </>
            )}
          </View>
        ) : null}

        {phase === 'active' && link !== null ? (
          <View style={styles.stack}>
            <View style={styles.intro}>
              <Text accessibilityRole="header" style={[styles.display, { color: theme.colors.text }]}>
                Link your other device
              </Text>
              <Body>On the other device, choose I already use PeerNotes, then scan or enter this code.</Body>
            </View>
            {/* Dark on white in every theme: inverted QR codes fail on many scanners. */}
            <View style={[styles.qrCard, { backgroundColor: QR_LIGHT }]}>
              <QRCode
                value={LINK_QR_PREFIX + link.code.replace(/\D/g, '')}
                size={240}
                ecl={QR_ECL}
                color={QR_DARK}
                backgroundColor={QR_LIGHT}
                logoSVG={QR_LOGO_SVG}
                logoSize={qrLogoLayout(240).logo}
                logoMargin={qrLogoLayout(240).pad}
                logoBackgroundColor={QR_LIGHT}
                logoBorderRadius={qrLogoLayout(240).radius}
              />
            </View>

            <Text style={[styles.code, { color: theme.colors.text }]}>{link.code}</Text>
            <Text style={[styles.expires, { color: theme.colors.textMuted }]}>
              Expires in {formatRemaining(link.expires, now)}
            </Text>
            <View style={[styles.notice, { backgroundColor: theme.colors.paper2, borderColor: theme.colors.border }]}>
              <LockKeyhole size={20} strokeWidth={1.75} color={theme.colors.textMuted} />
              <View style={styles.noticeCopy}>
                <Body>This code works once. Keep this screen open and approve the request on this phone.</Body>
              </View>
            </View>
            <View style={styles.actions}>
              <Button kind="link" label="Cancel" onPress={nav.pop} />
              <Button kind="link" label={copied ? 'Copied' : 'Copy'} onPress={copyCode} />
            </View>
          </View>
        ) : null}

        {phase === 'ended' && endedReason !== null ? (
          <View style={styles.centering}>
            <Text
              style={[styles.endedText, { color: endedReason === 'used' ? theme.colors.success : theme.colors.text }]}
            >
              {REASON_TEXT[endedReason]}
            </Text>
            {endedReason === 'used' ? (
              <Button label="Done" onPress={nav.pop} />
            ) : (
              <Button label="New code" onPress={newCode} />
            )}
          </View>
        ) : null}
      </ScrollView>
    </Screen>
  )
}

const styles = StyleSheet.create({
  content: { paddingHorizontal: spacing.lg, paddingVertical: spacing.xl },
  stack: { gap: spacing.lg },
  intro: { gap: spacing.xs },
  display: { fontSize: textSize.display, lineHeight: 36, fontWeight: textWeight.semibold },
  centering: { alignItems: 'center', paddingVertical: spacing.xxl, gap: spacing.lg },
  muted: { fontSize: textSize.ui },
  qrCard: { alignSelf: 'center', borderRadius: corner.card, padding: spacing.md },
  expires: { textAlign: 'center', fontSize: textSize.ui, lineHeight: 20 },
  code: {
    fontSize: textSize.display,
    fontWeight: textWeight.semibold,
    fontVariant: ['tabular-nums'],
    lineHeight: 36,
    letterSpacing: 2,
    textAlign: 'center'
  },
  notice: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.md,
    padding: spacing.md,
    borderWidth: 1,
    borderRadius: corner.card
  },
  noticeCopy: { flex: 1 },
  actions: { flexDirection: 'row', justifyContent: 'flex-end', flexWrap: 'wrap', gap: spacing.sm },
  endedText: { fontSize: textSize.title, fontWeight: textWeight.semibold, textAlign: 'center', lineHeight: 28 }
})
