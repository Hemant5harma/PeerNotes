// Global approval prompt for incoming link requests. The engine emits
// `link.request` on the code-owner device and waits for `link.respond`.
// Mounted once in App.tsx; shows the head of a queue of pending requests.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Alert, Modal, ScrollView, StyleSheet, Text, View } from 'react-native'
import { Smartphone, User } from 'lucide-react-native'
import { Body, Button } from '../account/ui'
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

  const onRequestEnded = useCallback((data: unknown) => {
    const requestId = (data as Partial<LinkRequest> | null)?.requestId
    if (requestId) setQueue((q) => q.filter((r) => r.requestId !== requestId))
  }, [])

  useBackendEvent('link.request', onRequest)
  useBackendEvent('link.request-ended', onRequestEnded)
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
  const device = head.deviceLabel.trim() || 'Unnamed device'
  const title = head.account ? `Allow ${device} to join your account?` : 'Let someone join?'
  const target = head.spaceName || spaceName || FALLBACK_SPACE
  const Icon = head.account ? Smartphone : User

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
        <ScrollView contentContainerStyle={styles.safe} bounces={false} keyboardShouldPersistTaps="handled">
          <View style={styles.card} accessibilityViewIsModal>
            <Text accessibilityRole="header" style={styles.title}>
              {title}
            </Text>
            <View style={styles.identity}>
              <Icon size={20} strokeWidth={1.75} color={theme.colors.textMuted} />
              <View style={styles.grow}>
                <Body muted={false}>{head.account ? device : who}</Body>
                {!head.account ? (
                  <Body>
                    {device} · {role}
                  </Body>
                ) : null}
              </View>
            </View>
            <Text style={styles.explanation}>
              {head.account
                ? 'Check that this is your device. It will have access to your Personal space and the shared spaces on your account.'
                : `${who} wants to join “${target}” as ${role}.`}
            </Text>
            <View style={styles.actions}>
              <Button kind="link" label="Deny" onPress={() => respond(false)} disabled={busy} />
              <Button label="Allow" onPress={() => respond(true)} disabled={busy} />
            </View>
          </View>
        </ScrollView>
      </View>
    </Modal>
  )
}

function useStyles(theme: Theme) {
  return useMemo(
    () =>
      StyleSheet.create({
        scrim: { flex: 1, backgroundColor: theme.colors.scrim, justifyContent: 'center' },
        safe: { flexGrow: 1, justifyContent: 'center', padding: spacing.xl },
        card: {
          backgroundColor: theme.colors.paper,
          borderColor: theme.colors.border,
          borderWidth: 1,
          borderRadius: corner.dialog,
          padding: spacing.xl,
          gap: spacing.md
        },
        title: { color: theme.colors.text, fontSize: textSize.title, lineHeight: 28, fontWeight: textWeight.semibold },
        identity: { minHeight: 64, flexDirection: 'row', alignItems: 'center', gap: spacing.md },
        grow: { flex: 1 },
        explanation: { color: theme.colors.textMuted, fontSize: textSize.ui, lineHeight: 20 },
        actions: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: spacing.sm }
      }),
    [theme]
  )
}
