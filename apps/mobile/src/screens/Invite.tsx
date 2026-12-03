import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Share, StyleSheet, Text, TouchableOpacity, View } from 'react-native'
import QRCode from 'react-native-qrcode-svg'
import * as Clipboard from 'expo-clipboard'

import { call } from '../api'
import { Body, Button, Notice, Title } from '../account/ui'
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

// Reused inline by Share & members. Route params keep existing code/QR callers working.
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
    <View style={s.stack}>
      <Title>Role for new invites</Title>
      {ROLES.map((r) => (
        <TouchableOpacity
          key={r.role}
          accessibilityRole="radio"
          accessibilityLabel={r.label}
          accessibilityState={{ selected: role === r.role, disabled: locked }}
          disabled={locked}
          style={[s.role, { borderColor: role === r.role ? theme.colors.primary : theme.colors.border }]}
          onPress={() => {
            if (locked || r.role === role) return
            if (link) void create(r.role)
            else setRole(r.role)
          }}
        >
          <Text style={[s.roleLabel, { color: theme.colors.text }]}>{r.label}</Text>
          <Body>{r.description}</Body>
        </TouchableOpacity>
      ))}
      {!link ? (
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityState={{ disabled: busy, busy }}
          disabled={busy}
          style={[s.action, { backgroundColor: theme.colors.primary }]}
          onPress={() => {
            void create(role)
          }}
        >
          <Text style={[s.roleLabel, { color: theme.colors.onPrimary }]}>
            {busy ? 'Creating a code…' : 'Create code'}
          </Text>
        </TouchableOpacity>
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
          <Button
            kind="secondary"
            label="Copy code"
            onPress={() => {
              void copy()
            }}
          />
          <TouchableOpacity
            accessibilityRole="button"
            style={[s.action, { borderWidth: 1, borderColor: theme.colors.borderStrong }]}
            onPress={() => {
              void share()
            }}
          >
            <Text style={[s.roleLabel, { color: theme.colors.text }]}>Share code</Text>
          </TouchableOpacity>
          <Button
            kind="secondary"
            label="Cancel code"
            busy={busy}
            onPress={() => {
              void cancel()
            }}
          />
          <Body>Cancel this code before choosing another role.</Body>
          <Body>An admin must approve each join. Keep PeerNotes open on this device until they have joined.</Body>
        </>
      )}
      {error !== '' ? <Notice tone="danger" text={error} /> : null}
      <Title>Active invites ({invites.length})</Title>
      {invites.length === 0 ? <Body>No active invites.</Body> : null}
      {invites.map((i) => (
        <View key={i.inviteId} style={s.stack}>
          <Body>
            {ROLES.find((r) => r.role === i.role)?.label} · Expires {new Date(i.expires).toLocaleString()}
          </Body>
          <Button
            label="Revoke"
            kind="danger"
            disabled={busy}
            onPress={() => {
              void revoke(i.inviteId)
            }}
          />
        </View>
      ))}
    </View>
  )
}

const s = StyleSheet.create({
  action: {
    minHeight: 48,
    borderRadius: corner.card,
    paddingHorizontal: spacing.lg,
    alignItems: 'center',
    justifyContent: 'center'
  },
  stack: { gap: 12 },
  role: { borderWidth: 1, borderRadius: corner.card, padding: 12, minHeight: 48, gap: 4 },
  roleLabel: { fontSize: textSize.body, fontWeight: textWeight.semibold },
  qr: { alignSelf: 'center', padding: 12, borderRadius: corner.card },
  code: { fontSize: textSize.display, fontWeight: textWeight.semibold, textAlign: 'center', fontFamily: 'monospace' }
})

export default InviteCode
