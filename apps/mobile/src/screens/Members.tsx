// Share & members: invitations and people with their roles and device counts.
// Remote device presence is unavailable; identifiers are only shown as short tails.
import React, { useCallback, useEffect, useState } from 'react'
import { ActivityIndicator, Alert, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native'

import { call } from '../api'
import { Body, Header, Notice, Screen, Title } from '../account/ui'
import { InviteCode } from './Invite'
import { DeleteSpaceModal } from '../components/DeleteSpaceModal'
import { confirmLeaveSpace } from '../confirm'
import { useBackendEvent } from '../hooks/useBackendEvent'
import { userMessage } from '../labels'
import { useNav } from '../nav'
import { PENDING_REMOVAL_MESSAGE } from '../spaceActions'
import { useTheme } from '../theme'
import type { Space, SpaceRole } from '../types'

import { radii as corner, type as textSize, weight as textWeight } from '../theme/tokens'
type MemberPerson = {
  personId: string
  role: SpaceRole
  status: 'active' | 'removed'
  displayName: string
  isMe?: boolean
  /** Set by members.list on the space owner (the creator), exactly one person. */
  owner?: boolean
}

type Params = { spaceId?: string; spaceName?: string }
type MemberDevice = { writer: string; person: string; status: 'active' | 'removed'; thisDevice: boolean }

const ROLES: { role: SpaceRole; label: string }[] = [
  { role: 'admin', label: 'Admin' },
  { role: 'editor', label: 'Editor' },
  { role: 'viewer', label: 'Viewer' }
]

function roleLabel(role: SpaceRole): string {
  return ROLES.find((r) => r.role === role)?.label ?? 'Editor'
}

// The owner shows as "Owner" instead of their role label (design decision 6).
function memberLabel(p: MemberPerson): string {
  return p.owner === true ? 'Owner' : roleLabel(p.role)
}

export default function Members() {
  const nav = useNav()
  const theme = useTheme()

  const [params] = useState(() => (nav.current.params ?? {}) as Params)
  const spaceId = params.spaceId ?? ''

  const [persons, setPersons] = useState<MemberPerson[]>([])
  const [devices, setDevices] = useState<MemberDevice[]>([])
  const [space, setSpace] = useState<Space | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [deleting, setDeleting] = useState(false)

  const load = useCallback(async () => {
    if (spaceId === '') return
    try {
      const [res, spaces] = await Promise.all([
        call<{ persons: MemberPerson[]; devices: MemberDevice[] }>('members.list', { spaceId }),
        call<Space[]>('spaces.list', {})
      ])
      setPersons(res.persons.filter((p) => p.status === 'active'))
      setDevices(res.devices.filter((d) => d.status === 'active'))
      setSpace(spaces.find((sp) => sp.spaceId === spaceId) ?? null)
      setError('')
    } catch (e) {
      setError(userMessage(e))
    } finally {
      setLoading(false)
    }
  }, [spaceId])

  useEffect(() => {
    void load()
  }, [load])
  useBackendEvent(
    'space.changed',
    useCallback(
      (data: unknown) => {
        if ((data as { spaceId?: string })?.spaceId === spaceId) void load()
      },
      [spaceId, load]
    )
  )

  const nameOf = (p: MemberPerson): string =>
    p.displayName.trim() !== '' ? p.displayName : `Unnamed person · ${p.personId.slice(0, 4)}`

  const changeRole = async (p: MemberPerson, role: SpaceRole) => {
    if (busy || role === p.role) return
    setBusy(true)
    setError('')
    try {
      await call('member.update', { spaceId, person: p.personId, role, displayName: p.displayName })
      await load()
    } catch (e) {
      setError(userMessage(e))
    } finally {
      setBusy(false)
    }
  }

  const remove = (p: MemberPerson) => {
    Alert.alert(`Remove ${nameOf(p)}?`, `Remove ${nameOf(p)}? They keep the notes already on their device.`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Remove',
        style: 'destructive',
        onPress: () => {
          void (async () => {
            setBusy(true)
            setError('')
            try {
              await call('member.remove', { spaceId, person: p.personId })
              await load()
            } catch (e) {
              setError(userMessage(e))
            } finally {
              setBusy(false)
            }
          })()
        }
      }
    ])
  }

  // The space is gone from this device: go home (which selects another space) instead of
  // popping back into the removed one.
  const afterRemoval = useCallback(
    (res: { pending: boolean }) => {
      if (res.pending) Alert.alert('Space removed', PENDING_REMOVAL_MESSAGE)
      nav.reset('home')
    },
    [nav]
  )

  const doLeave = useCallback(async () => {
    try {
      afterRemoval(await call<{ pending: boolean }>('spaces.leave', { spaceId }))
    } catch (e) {
      Alert.alert('Couldn’t leave the space', userMessage(e))
    }
  }, [spaceId, afterRemoval])

  const doDelete = useCallback(async () => {
    setDeleting(false)
    try {
      afterRemoval(await call<{ pending: boolean }>('spaces.delete', { spaceId }))
    } catch (e) {
      Alert.alert('Couldn’t delete the space', userMessage(e))
    }
  }, [spaceId, afterRemoval])

  const me = persons.find((p) => p.isMe)
  const isAdmin = me?.role === 'admin' && space?.kind === 'shared'
  const viewerIsOwner = me?.owner === true
  const spaceName = space?.name ?? params.spaceName ?? ''

  return (
    <Screen>
      <Header
        title="Share & members"
        onBack={() => {
          nav.pop()
        }}
      />
      <ScrollView contentContainerStyle={s.content}>
        {spaceName !== '' ? <Title>{spaceName}</Title> : null}
        {loading ? <ActivityIndicator color={theme.colors.primary} /> : null}
        {error !== '' ? <Notice tone="danger" text={error} /> : null}
        {isAdmin ? <InviteCode spaceId={spaceId} spaceName={spaceName} onMembersChanged={load} /> : null}

        <Title>What each role can do</Title>
        <Body>Owner: Everything, can't be removed</Body>
        <Body>Admin: Invite people, change roles, remove people</Body>
        <Body>Editor: Edit notes and folders</Body>
        <Body>Viewer: Read only</Body>
        <Body>Only the owner can manage another admin or delete the space.</Body>
        <Title>People in this space</Title>

        {persons.map((p) => {
          const named = p.displayName.trim() !== ''
          // Admins may change their own role, but only the owner manages other admins.
          const canManage = isAdmin && p.owner !== true && (p.role !== 'admin' || viewerIsOwner || p.isMe === true)
          const deviceCount = devices.filter((d) => d.person === p.personId).length
          return (
            <View
              key={p.personId}
              style={[s.card, { backgroundColor: theme.colors.paper, borderColor: theme.colors.border }]}
            >
              <View style={s.row}>
                <Text style={[s.name, { color: named ? theme.colors.text : theme.colors.textMuted }]} numberOfLines={2}>
                  {nameOf(p)}
                </Text>
                {p.isMe ? <Text style={[s.tag, { color: theme.colors.textMuted }]}>You</Text> : null}
              </View>
              <Text style={[s.meta, { color: theme.colors.textMuted }]}>
                {memberLabel(p)} · {deviceCount} {deviceCount === 1 ? 'device' : 'devices'}
              </Text>
              {canManage ? (
                <>
                  <View style={s.roles}>
                    {ROLES.map((r) => {
                      const selected = r.role === p.role
                      return (
                        <TouchableOpacity
                          key={r.role}
                          style={[
                            s.role,
                            {
                              borderColor: selected ? theme.colors.primary : theme.colors.borderStrong,
                              backgroundColor: selected ? theme.colors.selected : 'transparent'
                            }
                          ]}
                          onPress={() => {
                            void changeRole(p, r.role)
                          }}
                          disabled={busy}
                          accessibilityRole="button"
                          accessibilityState={{ selected }}
                          accessibilityLabel={`${r.label} for ${nameOf(p)}`}
                        >
                          <Text style={[s.roleText, { color: selected ? theme.colors.primary : theme.colors.text }]}>
                            {r.label}
                          </Text>
                        </TouchableOpacity>
                      )
                    })}
                  </View>
                  {p.isMe !== true ? (
                    <TouchableOpacity
                      style={s.remove}
                      onPress={() => {
                        remove(p)
                      }}
                      disabled={busy}
                      accessibilityRole="button"
                      accessibilityLabel={`Remove ${nameOf(p)}`}
                    >
                      <Text style={[s.removeText, { color: theme.colors.danger }]}>Remove</Text>
                    </TouchableOpacity>
                  ) : null}
                </>
              ) : null}
            </View>
          )
        })}

        {!loading && persons.length === 0 && error === '' ? <Body>Nobody has joined this space yet.</Body> : null}
        {isAdmin ? <Body>Removing someone stops future sync. They keep what they already downloaded.</Body> : null}
        {me && !viewerIsOwner && space?.kind === 'shared' ? (
          <TouchableOpacity
            style={s.remove}
            onPress={() => {
              confirmLeaveSpace(spaceName || 'space', () => {
                void doLeave()
              })
            }}
            disabled={busy}
            accessibilityRole="button"
            accessibilityLabel="Leave space"
          >
            <Text style={[s.removeText, { color: theme.colors.danger }]}>Leave space</Text>
          </TouchableOpacity>
        ) : null}
        {viewerIsOwner && space?.kind === 'shared' ? (
          <TouchableOpacity
            style={s.remove}
            onPress={() => {
              setDeleting(true)
            }}
            disabled={busy}
            accessibilityRole="button"
            accessibilityLabel="Delete space"
          >
            <Text style={[s.removeText, { color: theme.colors.danger }]}>Delete space</Text>
          </TouchableOpacity>
        ) : null}
      </ScrollView>
      <DeleteSpaceModal
        visible={deleting}
        spaceName={spaceName}
        onCancel={() => {
          setDeleting(false)
        }}
        onConfirm={() => {
          void doDelete()
        }}
      />
    </Screen>
  )
}

const s = StyleSheet.create({
  content: { padding: 16, paddingBottom: 48, gap: 12 },
  card: { borderWidth: 1, borderRadius: corner.card, padding: 12, gap: 8 },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  name: { flex: 1, fontSize: textSize.body, fontWeight: textWeight.semibold },
  tag: { fontSize: textSize.ui },
  meta: { fontSize: textSize.ui },
  roles: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  role: { minHeight: 48, borderWidth: 1, borderRadius: corner.pill, paddingHorizontal: 16, justifyContent: 'center' },
  roleText: { fontSize: textSize.ui, fontWeight: textWeight.semibold },
  remove: { minHeight: 48, justifyContent: 'center', alignSelf: 'flex-start', paddingHorizontal: 4 },
  removeText: { fontSize: textSize.ui, fontWeight: textWeight.semibold }
})
