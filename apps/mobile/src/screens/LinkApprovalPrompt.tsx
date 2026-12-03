// Global approval prompt for incoming link requests. The engine emits
// `link.request` on the code-owner device and waits for `link.respond`.
// Mounted once in App.tsx; shows the head of a queue of pending requests.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Alert, Modal, StyleSheet, Text, TouchableOpacity, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'

import { call } from '../api'
import { useBackendEvent } from '../hooks/useBackendEvent'
import { userMessage } from '../labels'
import { useNav } from '../nav'
import { useTheme, type Theme } from '../theme'
import type { Space, SpaceRole } from '../types'

import { radii as corner, space as spacing, type as textSize, weight as textWeight } from '../theme/tokens'
type LinkRequest = {
  linkId: string
  requestId: string
  spaceId: string
  deviceLabel: string
  displayName?: string
  account: boolean
  spaceName?: string
  role: SpaceRole
}

const FALLBACK_SPACE = 'a shared space'

export default function LinkApprovalPrompt() {
  const nav = useNav()
  const theme = useTheme()
  const styles = useStyles(theme)
  const insets = useSafeAreaInsets()
  const started = nav.current.name !== 'starting'

  const [queue, setQueue] = useState<LinkRequest[]>([])
  const [busy, setBusy] = useState(false)
  const [spaceName, setSpaceName] = useState('')
  const busyRef = useRef(false)

  const onRequest = useCallback((data: unknown) => {
    const d = data as Partial<LinkRequest> | undefined
    if (d === undefined || d === null || typeof d.linkId !== 'string' || typeof d.requestId !== 'string') return
    const req: LinkRequest = {
      linkId: d.linkId,
      requestId: d.requestId,
      spaceId: typeof d.spaceId === 'string' ? d.spaceId : '',
      deviceLabel: typeof d.deviceLabel === 'string' ? d.deviceLabel : '',
      displayName: typeof d.displayName === 'string' ? d.displayName : undefined,
      account: d.account === true,
      spaceName: typeof d.spaceName === 'string' ? d.spaceName : undefined,
      role: d.role === 'admin' || d.role === 'viewer' ? d.role : 'editor'
    }
    setQueue((q) => {
      return q.some((r) => r.requestId === req.requestId) ? q : [...q, req]
    })
  }, [])

  const onEnded = useCallback((data: unknown) => {
    const linkId = (data as { linkId?: string } | undefined)?.linkId
    if (typeof linkId !== 'string') return
    setQueue((q) => q.filter((r) => r.linkId !== linkId))
  }, [])

  useBackendEvent('link.request', onRequest)
  useBackendEvent('link.ended', onEnded)

  const head = started && queue.length > 0 ? queue[0] : null
  const headSpaceId = head !== null && !head.account && !head.spaceName ? head.spaceId : ''

  useEffect(() => {
    setSpaceName('')
    if (headSpaceId === '') return
    let cancelled = false
    call<Space[]>('spaces.list', {})
      .then((list) => {
        if (cancelled) return
        const s = list.find((x) => x.spaceId === headSpaceId)
        if (s !== undefined && s.name.trim() !== '') setSpaceName(s.name)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [headSpaceId])

  const respond = useCallback(
    async (allow: boolean) => {
      if (head === null || busyRef.current) return
      busyRef.current = true
      setBusy(true)
      const { linkId, requestId } = head
      try {
        await call('link.respond', { linkId, requestId, allow })
      } catch (e) {
        Alert.alert('Couldn’t answer the request', userMessage(e))
      } finally {
        // Drop only this exact request; a newer one for the same link stays.
        setQueue((q) => q.filter((r) => r.requestId !== requestId))
        busyRef.current = false
        setBusy(false)
      }
    },
    [head]
  )

  if (head === null) return null

  const who = head.displayName?.trim() || 'Someone'
  const role = head.role === 'admin' ? 'Admin' : head.role === 'editor' ? 'Editor' : 'Viewer'
  const title = head.account ? 'Add this device to your account?' : 'Let someone join?'
  const body = head.account
    ? `${head.deviceLabel.trim() || 'Unnamed device'} wants to be added as one of YOUR devices. Only allow this if it is your own device.`
    : `${who} (${head.deviceLabel.trim() || 'Unnamed device'}) wants to join “${head.spaceName || spaceName || FALLBACK_SPACE}” as ${role}.`

  return (
    <Modal
      key={head.requestId}
      visible
      transparent
      animationType="fade"
      statusBarTranslucent
      onRequestClose={() => {
        void respond(false)
      }}
    >
      <View style={[styles.scrim, { paddingTop: insets.top, paddingBottom: insets.bottom }]}>
        <View style={styles.safe}>
          <View style={styles.card}>
            <Text style={styles.title}>{title}</Text>
            <Text style={styles.body}>{body}</Text>
            <TouchableOpacity
              style={[styles.button, styles.primary, busy && styles.disabled]}
              onPress={() => {
                void respond(true)
              }}
              disabled={busy}
              activeOpacity={0.85}
            >
              <Text style={styles.primaryText}>Allow</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.button, styles.secondary, busy && styles.disabled]}
              onPress={() => {
                void respond(false)
              }}
              disabled={busy}
              activeOpacity={0.85}
            >
              <Text style={styles.secondaryText}>Deny</Text>
            </TouchableOpacity>
          </View>
        </View>
      </View>
    </Modal>
  )
}

function useStyles(theme: Theme) {
  return useMemo(
    () =>
      StyleSheet.create({
        scrim: { flex: 1, backgroundColor: theme.colors.scrim, justifyContent: 'center' },
        safe: { paddingHorizontal: 24 },
        card: {
          backgroundColor: theme.colors.bgElevated,
          borderColor: theme.colors.border,
          borderWidth: StyleSheet.hairlineWidth,
          borderRadius: corner.dialog,
          padding: spacing.xl,
          gap: 12
        },
        title: { color: theme.colors.text, fontSize: textSize.title, fontWeight: textWeight.semibold },
        body: { color: theme.colors.textMuted, fontSize: textSize.body, lineHeight: 22, marginBottom: 4 },
        button: { borderRadius: corner.card, paddingVertical: 12, alignItems: 'center' },
        primary: { backgroundColor: theme.colors.primary },
        primaryText: { color: theme.colors.onPrimary, fontSize: textSize.body, fontWeight: textWeight.semibold },
        secondary: { borderColor: theme.colors.border, borderWidth: 1 },
        secondaryText: { color: theme.colors.text, fontSize: textSize.body, fontWeight: textWeight.semibold },
        disabled: { opacity: 0.5 }
      }),
    [theme]
  )
}
