// Add a device to your account by showing a QR code and an 8-digit code on this
// device. The code is short-lived and single-use.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ActivityIndicator, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native'
import QRCode from 'react-native-qrcode-svg'
import * as Clipboard from 'expo-clipboard'

import { call } from '../api'
import { useBackendEvent } from '../hooks/useBackendEvent'
import { userMessage } from '../labels'
import { LINK_QR_PREFIX } from '../qr'
import { QR_DARK, QR_ECL, QR_LIGHT, QR_LOGO_SVG, qrLogoLayout } from '@peernotes/shared/qr-style'
import { useNav } from '../nav'
import { useTheme, type Theme } from '../theme'
import { SafeAreaView } from 'react-native-safe-area-context'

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
  const styles = useStyles(theme)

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
    <SafeAreaView edges={['top', 'left', 'right']} style={[styles.container, { backgroundColor: theme.colors.bg }]}>
      <View style={[styles.header, { borderBottomColor: theme.colors.border }]}>
        <TouchableOpacity
          onPress={() => {
            nav.pop()
          }}
          hitSlop={{ top: 10, bottom: 10, left: 4, right: 12 }}
        >
          <Text style={[styles.back, { color: theme.colors.primary }]}>‹ Back</Text>
        </TouchableOpacity>
        <Text style={[styles.headerTitle, { color: theme.colors.text }]}>Add a device</Text>
        <View style={styles.headerSpacer} />
      </View>

      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        {phase === 'creating' ? (
          <View style={styles.centering}>
            {error !== '' ? (
              <>
                <Text style={[styles.error, { color: theme.colors.danger }]}>{error}</Text>
                <TouchableOpacity
                  style={[styles.button, { backgroundColor: theme.colors.primary }]}
                  onPress={newCode}
                  activeOpacity={0.85}
                >
                  <Text style={styles.buttonText}>Retry</Text>
                </TouchableOpacity>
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

            <Text style={[styles.expires, { color: theme.colors.textMuted }]}>
              Expires in {formatRemaining(link.expires, now)}
            </Text>

            <View style={styles.codeRow}>
              <Text style={[styles.code, { color: theme.colors.text }]}>{link.code}</Text>
              <TouchableOpacity
                style={[styles.smallButton, { borderColor: theme.colors.border }]}
                onPress={() => {
                  void copyCode()
                }}
              >
                <Text style={[styles.smallButtonText, { color: theme.colors.text }]}>Copy</Text>
              </TouchableOpacity>
              {copied ? <Text style={[styles.copied, { color: theme.colors.textMuted }]}>Copied</Text> : null}
            </View>

            <Text style={[styles.note, { color: theme.colors.text }]}>
              Keep this screen open until the other device has joined.
            </Text>
            <Text style={[styles.smallPrint, { color: theme.colors.textMuted }]}>
              This links another of your own devices to your account. On the other device: open PeerNotes and tap “I
              already use PeerNotes”, then scan this QR code. On a computer, type the 8-digit code. Don’t share a photo
              of this code. Only approve devices you recognize on this screen.
            </Text>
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
              <TouchableOpacity
                style={[styles.button, { backgroundColor: theme.colors.primary }]}
                onPress={() => {
                  nav.pop()
                }}
                activeOpacity={0.85}
              >
                <Text style={styles.buttonText}>Done</Text>
              </TouchableOpacity>
            ) : (
              <TouchableOpacity
                style={[styles.button, { backgroundColor: theme.colors.primary }]}
                onPress={newCode}
                activeOpacity={0.85}
              >
                <Text style={styles.buttonText}>New code</Text>
              </TouchableOpacity>
            )}
          </View>
        ) : null}
      </ScrollView>
    </SafeAreaView>
  )
}

function useStyles(theme: Theme) {
  return useMemo(
    () =>
      StyleSheet.create({
        container: { flex: 1 },
        header: {
          flexDirection: 'row',
          alignItems: 'center',
          gap: 8,
          paddingHorizontal: 12,
          paddingVertical: spacing.md,
          borderBottomWidth: StyleSheet.hairlineWidth
        },
        back: { fontSize: textSize.body, fontWeight: textWeight.semibold },
        headerTitle: { flex: 1, fontSize: textSize.body, fontWeight: textWeight.semibold },
        headerSpacer: { width: 36 },
        content: { padding: 16, paddingBottom: spacing.xxxl },
        stack: { gap: spacing.lg },
        centering: {
          alignItems: 'center',
          paddingVertical: 32,
          gap: 16
        },
        muted: { fontSize: textSize.ui },
        error: { fontSize: textSize.ui, lineHeight: 20, textAlign: 'center' },
        qrCard: {
          alignSelf: 'center',
          borderRadius: corner.card,
          padding: 12
        },
        expires: {
          textAlign: 'center',
          fontSize: textSize.ui
        },
        codeRow: {
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'center',
          gap: spacing.md
        },
        code: {
          fontSize: textSize.display,
          fontWeight: textWeight.semibold,
          fontFamily: 'monospace',
          letterSpacing: 2
        },
        smallButton: {
          borderWidth: 1,
          borderRadius: corner.control,
          paddingHorizontal: 12,
          paddingVertical: spacing.sm
        },
        smallButtonText: { fontSize: textSize.small, fontWeight: textWeight.semibold },
        copied: { fontSize: textSize.small },
        note: {
          textAlign: 'center',
          marginTop: 8,
          fontSize: textSize.body,
          fontWeight: textWeight.semibold,
          lineHeight: 21
        },
        smallPrint: {
          textAlign: 'center',
          fontSize: textSize.small,
          lineHeight: 17
        },
        endedText: {
          fontSize: textSize.title,
          fontWeight: textWeight.semibold,
          textAlign: 'center',
          lineHeight: 25
        },
        button: {
          alignSelf: 'stretch',
          paddingVertical: spacing.lg,
          paddingHorizontal: 32,
          borderRadius: corner.card,
          alignItems: 'center',
          justifyContent: 'center'
        },
        buttonText: {
          color: 'white',
          fontSize: textSize.body,
          fontWeight: textWeight.semibold
        }
      }),
    [theme]
  )
}
