import React, { useCallback, useEffect, useRef, useState } from 'react'
import { ActivityIndicator, ScrollView, Share, StyleSheet, Text, TouchableOpacity, View } from 'react-native'
import QRCode from 'react-native-qrcode-svg'
import * as Clipboard from 'expo-clipboard'
import { Circle, CircleCheck, Link } from 'lucide-react-native'

import { call } from '../api'
import { Body, Button, Header, Notice, Screen, Title } from '../account/ui'
import { useBackendEvent } from '../hooks/useBackendEvent'
import { userMessage } from '../labels'
import { useNav } from '../nav'
import { LINK_QR_PREFIX } from '../qr'
import { QR_DARK, QR_ECL, QR_LIGHT, QR_LOGO_SVG, qrLogoLayout } from '@peernotes/shared/qr-style'
import { useTheme } from '../theme'
import type { InviteInfo, Space, SpaceRole } from '../types'

import { radii as corner, space as spacing, type as textSize, weight as textWeight } from '../theme/tokens'
type LinkInfo = { linkId: string; code: string; expires: number; role: SpaceRole }
const ROLES: { role: SpaceRole; label: string; description: string }[] = [
  { role: 'admin', label: 'Admin', description: 'Invite people, change roles, remove people.' },
  { role: 'editor', label: 'Editor', description: 'Edit notes and folders.' },
  { role: 'viewer', label: 'Viewer', description: 'Read only.' }
]

const noop = () => {}

// Reused by Share & members and the standalone route.
export function InviteCode(props: { spaceId?: string; spaceName?: string; onMembersChanged?: () => void } = {}) {
  const nav = useNav()
  const [params] = useState(() => (nav.current.params ?? {}) as { spaceId?: string })
  const spaceId = props.spaceId ?? params.spaceId ?? ''
  const [loadedName, setLoadedName] = useState('')
  const spaceName = props.spaceName ?? loadedName
  const onMembersChanged = props.onMembersChanged ?? noop
  const theme = useTheme()
  const [role, setRole] = useState<SpaceRole>('editor')
  const [link, setLink] = useState<LinkInfo | null>(null)
  const [ended, setEnded] = useState(false)
  const [now, setNow] = useState(Date.now())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [invites, setInvites] = useState<InviteInfo[]>([])
  const live = useRef<LinkInfo | null>(null)
  const sequence = useRef(0)
  const alive = useRef(true)
  const creating = useRef(false)

  useEffect(() => {
    if (props.spaceName !== undefined) return
    let stopped = false
    void call<Space[]>('spaces.list', {})
      .then((spaces) => {
        if (!stopped) setLoadedName(spaces.find((space) => space.spaceId === spaceId)?.name ?? '')
      })
      .catch((e: unknown) => {
        if (!stopped) setError(userMessage(e))
      })
    return () => {
      stopped = true
    }
  }, [spaceId, props.spaceName])
  const stopLink = useCallback(() => {
    sequence.current++
    const previous = live.current
    live.current = null
    if (previous) void call('link.cancel', { linkId: previous.linkId }).catch(() => {})
  }, [])

  const loadInvites = useCallback(async () => {
    try {
      const list = await call<InviteInfo[]>('invites.list', { spaceId })
      if (alive.current) setInvites(list.filter((i) => i.status === 'active'))
    } catch (e) {
      if (alive.current) setError(userMessage(e))
    }
  }, [spaceId])

  useEffect(() => {
    alive.current = true
    void loadInvites()
    return () => {
      alive.current = false
      stopLink()
    }
  }, [spaceId, loadInvites, stopLink])

  const create = async (nextRole: SpaceRole) => {
    if (creating.current) return
    creating.current = true
    const seq = ++sequence.current
    setBusy(true)
    setError('')
    try {
      // Finish cancellation before creating a replacement with a different role.
      const previous = live.current
      if (previous) {
        await call('link.cancel', { linkId: previous.linkId })
        live.current = null
      }
      if (seq !== sequence.current) return
      setLink(null)
      setRole(nextRole)
      setEnded(false)
      const created = await call<LinkInfo>('link.create', { spaceId, role: nextRole })
      if (seq !== sequence.current) {
        await call('link.cancel', { linkId: created.linkId })
        return
      }
      live.current = created
      setLink(created)
      setNow(Date.now())
      void loadInvites()
    } catch (e) {
      if (seq === sequence.current) setError(userMessage(e))
    } finally {
      creating.current = false
      if (seq === sequence.current) setBusy(false)
    }
  }

  const cancel = async () => {
    if (creating.current) return
    setBusy(true)
    setError('')
    try {
      const previous = live.current
      if (previous) await call('link.cancel', { linkId: previous.linkId })
      live.current = null
      setEnded(true)
      void loadInvites()
    } catch (e) {
      setError(userMessage(e))
    } finally {
      setBusy(false)
    }
  }

  useBackendEvent(
    'link.ended',
    useCallback(
      (data: unknown) => {
        if (!live.current || (data as { linkId?: string } | null)?.linkId !== live.current.linkId) return
        live.current = null
        setEnded(true)
        onMembersChanged()
        void loadInvites()
      },
      [loadInvites, onMembersChanged]
    )
  )

  useEffect(() => {
    if (!link || ended) return
    const timer = setInterval(() => {
      setNow(Date.now())
    }, 1000)
    return () => {
      clearInterval(timer)
    }
  }, [link, ended])

  const expired = ended || (link !== null && now >= link.expires)
  const locked = busy || (link !== null && !expired)
  const remaining = link ? Math.max(0, Math.ceil((link.expires - now) / 1000)) : 0
  const revoke = async (inviteId: string) => {
    setBusy(true)
    setError('')
    try {
      await call('invites.revoke', { spaceId, inviteId })
      await loadInvites()
    } catch (e) {
      setError(userMessage(e))
    } finally {
      setBusy(false)
    }
  }
  const copy = async () => {
    if (!link || expired) return
    try {
      await Clipboard.setStringAsync(link.code)
    } catch (e) {
      setError(userMessage(e))
    }
  }
  const share = async () => {
    if (!link || expired) return
    try {
      await Share.share({ message: `Join my PeerNotes space "${spaceName}" with code ${link.code}` })
    } catch (e) {
      setError(userMessage(e))
    }
  }

  return (
    <View>
      <View style={s.intro}>
        {spaceName !== '' ? <Title>{spaceName}</Title> : null}
        <Text style={[s.secondary, { color: theme.colors.textMuted }]}>
          Choose what the person can do in this space.
        </Text>
      </View>
      <Text accessibilityRole="header" style={[s.sectionTitle, { color: theme.colors.text }]}>
        Role for new invites
      </Text>
      {ROLES.map((r) => {
        const selected = role === r.role
        const Icon = selected ? CircleCheck : Circle
        return (
          <TouchableOpacity
            key={r.role}
            accessibilityRole="radio"
            accessibilityLabel={r.label}
            accessibilityHint={r.description}
            accessibilityState={{ selected, disabled: locked }}
            disabled={locked}
            style={[s.role, selected && { backgroundColor: theme.colors.selected }]}
            onPress={() => {
              if (locked || selected) return
              if (link) void create(r.role)
              else setRole(r.role)
            }}
          >
            <Icon size={20} strokeWidth={1.75} color={theme.colors.textMuted} />
            <View style={s.rowCopy}>
              <Text style={[s.roleLabel, selected && s.selected, { color: theme.colors.text }]}>{r.label}</Text>
              <Text style={[s.secondary, { color: theme.colors.textMuted }]}>{r.description}</Text>
            </View>
          </TouchableOpacity>
        )
      })}
      <View style={s.actions}>
        {!link ? (
          <>
            <Text style={[s.secondary, { color: theme.colors.textMuted }]}>Single-use</Text>
            {busy ? (
              <Text accessibilityLiveRegion="polite" style={[s.secondary, { color: theme.colors.textMuted }]}>
                Creating a code…
              </Text>
            ) : null}
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel="Create code"
              accessibilityState={{ disabled: busy, busy }}
              disabled={busy}
              style={[s.primary, { backgroundColor: theme.colors.accent }]}
              onPress={() => {
                void create(role)
              }}
            >
              {busy ? (
                <ActivityIndicator color={theme.colors.onAccent} />
              ) : (
                <Text style={[s.roleLabel, s.selected, { color: theme.colors.onAccent }]}>Create code</Text>
              )}
            </TouchableOpacity>
          </>
        ) : expired ? (
          <>
            <Body>This code is no longer active.</Body>
            <Button
              label="New code"
              busy={busy}
              onPress={() => {
                void create(role)
              }}
            />
          </>
        ) : (
          <>
            {/* Dark on white in every theme: inverted QR codes fail on many scanners. */}
            <View style={[s.qr, { backgroundColor: QR_LIGHT }]}>
              <QRCode
                value={LINK_QR_PREFIX + link.code.replace(/\D/g, '')}
                size={220}
                ecl={QR_ECL}
                color={QR_DARK}
                backgroundColor={QR_LIGHT}
                logoSVG={QR_LOGO_SVG}
                logoSize={qrLogoLayout(220).logo}
                logoMargin={qrLogoLayout(220).pad}
                logoBackgroundColor={QR_LIGHT}
                logoBorderRadius={qrLogoLayout(220).radius}
              />
            </View>
            <Text selectable style={[s.code, { color: theme.colors.text }]}>
              {link.code}
            </Text>
            <Body>
              Expires in {Math.floor(remaining / 60)}:{String(remaining % 60).padStart(2, '0')}. It works once.
            </Body>
            <View style={s.inlineActions}>
              <Button kind="link" label="Cancel code" busy={busy} onPress={cancel} />
              <Button kind="link" label="Share code" onPress={share} />
              <Button kind="link" label="Copy code" onPress={copy} />
            </View>
            <Body>Cancel this code before choosing another role.</Body>
            <Body>An admin must approve each join. Keep PeerNotes open on this device until they have joined.</Body>
          </>
        )}
        {error !== '' ? <Notice tone="danger" text={error} /> : null}
      </View>
      <View style={[s.invites, { borderTopColor: theme.colors.border }]}>
        <Text accessibilityRole="header" style={[s.sectionTitle, { color: theme.colors.text }]}>
          Active invites ({invites.length})
        </Text>
        {invites.length === 0 ? (
          <Text style={[s.empty, s.secondary, { color: theme.colors.textMuted }]}>No active invites.</Text>
        ) : null}
        {invites.map((i) => (
          <View key={i.inviteId} style={s.inviteRow}>
            <Link size={20} strokeWidth={1.75} color={theme.colors.textMuted} />
            <View style={s.rowCopy}>
              <Text style={[s.roleLabel, { color: theme.colors.text }]}>
                {ROLES.find((r) => r.role === i.role)?.label}
              </Text>
              <Text style={[s.secondary, { color: theme.colors.textMuted }]}>
                Expires {new Date(i.expires).toLocaleString()}
              </Text>
            </View>
            <Button
              label="Revoke"
              kind="link"
              disabled={busy}
              onPress={() => {
                void revoke(i.inviteId)
              }}
            />
          </View>
        ))}
      </View>
    </View>
  )
}

export default function Invite() {
  const nav = useNav()
  return (
    <Screen>
      <Header title="Invite someone" onBack={nav.pop} />
      <ScrollView contentContainerStyle={s.page} keyboardShouldPersistTaps="handled">
        <InviteCode />
      </ScrollView>
    </Screen>
  )
}

const s = StyleSheet.create({
  page: { paddingBottom: spacing.xl },
  intro: { paddingHorizontal: spacing.lg, paddingTop: spacing.sm, paddingBottom: spacing.lg, gap: spacing.xs },
  sectionTitle: {
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    fontSize: textSize.body,
    lineHeight: 22,
    fontWeight: textWeight.semibold
  },
  role: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    minHeight: 56,
    gap: spacing.md
  },
  rowCopy: { flex: 1, gap: spacing.tight },
  roleLabel: { fontSize: textSize.body, lineHeight: 22 },
  selected: { fontWeight: textWeight.semibold },
  secondary: { fontSize: textSize.ui, lineHeight: 20 },
  actions: { paddingHorizontal: spacing.lg, paddingTop: spacing.sm, paddingBottom: spacing.sm, gap: spacing.sm },
  primary: {
    minHeight: 48,
    borderRadius: corner.card,
    padding: spacing.sm,
    alignItems: 'center',
    justifyContent: 'center'
  },
  inlineActions: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: spacing.xs },
  qr: { alignSelf: 'center', padding: spacing.md, borderRadius: corner.card },
  code: {
    fontSize: textSize.display,
    lineHeight: 36,
    fontWeight: textWeight.semibold,
    textAlign: 'center',
    fontVariant: ['tabular-nums'],
    letterSpacing: 2
  },
  invites: { borderTopWidth: 1, paddingTop: spacing.xs },
  inviteRow: { minHeight: 64, flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingLeft: spacing.lg },
  empty: { paddingHorizontal: spacing.lg }
})
