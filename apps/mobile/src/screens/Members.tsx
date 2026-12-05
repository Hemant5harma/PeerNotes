// Share & members: invitations and people with their roles and device counts.
// Remote device presence is unavailable; identifiers are only shown as short tails.
import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { ActivityIndicator, Alert, Modal, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native'

import { ChevronRight, EllipsisVertical, Info, LogOut, Trash2, User, UserPlus, X } from 'lucide-react-native'

import { call } from '../api'
import { Body, Header, Notice, Screen } from '../account/ui'
import { InviteCode } from './Invite'
import { DeleteSpaceModal } from '../components/DeleteSpaceModal'
import { confirmLeaveSpace } from '../confirm'
import { useBackendEvent } from '../hooks/useBackendEvent'
import { userMessage } from '../labels'
import { useBackHandler, useNav } from '../nav'
import { PENDING_REMOVAL_MESSAGE } from '../spaceActions'
import { useTheme } from '../theme'
import type { Space, SpaceRole } from '../types'

import { radii as corner, space as spacing, type as textSize, weight as textWeight } from '../theme/tokens'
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
  const [inviteOpen, setInviteOpen] = useState(false)
  const [rolesOpen, setRolesOpen] = useState(false)
  const [managingId, setManagingId] = useState<string | null>(null)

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

  const canManage = (person: MemberPerson) =>
    isAdmin && !person.owner && (person.role !== 'admin' || viewerIsOwner || person.isMe === true)
  const managing = persons.find((person) => person.personId === managingId && canManage(person))
  const deviceCounts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const device of devices) counts.set(device.person, (counts.get(device.person) ?? 0) + 1)
    return counts
  }, [devices])

  const summaries = useMemo(
    () =>
      persons.map((person) => (
        <MemberSummary key={person.personId} person={person} deviceCount={deviceCounts.get(person.personId) ?? 0} />
      )),
    [persons, deviceCounts]
  )

  const closeInvite = () => {
    setInviteOpen(false)
    void load()
  }
  useBackHandler(() => {
    if (!inviteOpen || !isAdmin) return false
    closeInvite()
    return true
  })

  if (inviteOpen && isAdmin) {
    return (
      <Screen>
        <Header title="Invite someone" onBack={closeInvite} />
        <ScrollView contentContainerStyle={s.invite} keyboardShouldPersistTaps="handled">
          <InviteCode spaceId={spaceId} spaceName={spaceName} onMembersChanged={load} />
        </ScrollView>
      </Screen>
    )
  }

  const { colors } = theme
  const dangerLabel = viewerIsOwner ? 'Delete space' : 'Leave space'
  const DangerIcon = viewerIsOwner ? Trash2 : LogOut

  return (
    <Screen>
      <Header title="Share & members" onBack={nav.pop} />
      <ScrollView contentContainerStyle={s.content}>
        {spaceName !== '' ? (
          <Text accessibilityRole="header" style={[s.display, s.inset, { color: colors.text }]}>
            {spaceName}
          </Text>
        ) : null}
        {loading ? <ActivityIndicator color={colors.primary} /> : null}
        {error !== '' ? (
          <View style={s.inset}>
            <Notice tone="danger" text={error} />
          </View>
        ) : null}
        <Text accessibilityRole="header" style={[s.groupTitle, s.inset, { color: colors.text }]}>
          People in this space{'  '}
          <Text style={[s.count, { color: colors.textMuted }]}>{persons.length}</Text>
        </Text>
        {persons.map((person, index) => (
          <View key={person.personId} style={s.row}>
            {summaries[index]}
            {canManage(person) ? (
              <TouchableOpacity
                style={s.iconButton}
                accessibilityRole="button"
                accessibilityLabel={'Manage ' + nameOf(person)}
                onPress={() => setManagingId(person.personId)}
                disabled={busy}
              >
                <EllipsisVertical size={20} strokeWidth={1.75} color={colors.text} />
              </TouchableOpacity>
            ) : null}
          </View>
        ))}
        {!loading && persons.length === 0 && error === '' ? (
          <View style={s.inset}>
            <Body>Nobody has joined this space yet.</Body>
          </View>
        ) : null}
        {isAdmin ? (
          <TouchableOpacity
            style={s.action}
            accessibilityRole="button"
            accessibilityLabel="Invite someone"
            disabled={busy}
            onPress={() => setInviteOpen(true)}
          >
            <UserPlus size={20} strokeWidth={1.75} color={colors.textMuted} />
            <Text style={[s.actionText, { color: colors.text }]}>Invite someone</Text>
            <ChevronRight size={20} strokeWidth={1.75} color={colors.textMuted} />
          </TouchableOpacity>
        ) : null}
        <View style={[s.group, { borderTopColor: colors.border }]}>
          <TouchableOpacity
            style={s.action}
            accessibilityRole="button"
            accessibilityLabel="What each role can do"
            accessibilityState={{ expanded: rolesOpen }}
            onPress={() => setRolesOpen(!rolesOpen)}
          >
            <Info size={20} strokeWidth={1.75} color={colors.textMuted} />
            <Text style={[s.actionText, { color: colors.text }]}>What each role can do</Text>
            <ChevronRight
              size={20}
              strokeWidth={1.75}
              color={colors.textMuted}
              style={rolesOpen ? s.expanded : undefined}
            />
          </TouchableOpacity>
          {rolesOpen ? (
            <View style={s.explanation}>
              <Body>Owner: Everything, can't be removed</Body>
              <Body>Admin: Invite people, change roles, remove people</Body>
              <Body>Editor: Edit notes and folders</Body>
              <Body>Viewer: Read only</Body>
              <Body>Only the owner can manage another admin or delete the space.</Body>
              {isAdmin ? (
                <Body>Removing someone stops future sync. They keep what they already downloaded.</Body>
              ) : null}
            </View>
          ) : null}
        </View>
        {me && space?.kind === 'shared' ? (
          <TouchableOpacity
            style={[s.action, s.group, { borderTopColor: colors.border }]}
            accessibilityRole="button"
            accessibilityLabel={dangerLabel}
            disabled={busy}
            onPress={() => {
              if (viewerIsOwner) setDeleting(true)
              else
                confirmLeaveSpace(spaceName || 'space', () => {
                  void doLeave()
                })
            }}
          >
            <DangerIcon size={20} strokeWidth={1.75} color={colors.danger} />
            <Text style={[s.actionText, { color: colors.danger }]}>{dangerLabel}</Text>
          </TouchableOpacity>
        ) : null}
      </ScrollView>

      {managing ? (
        <Modal transparent animationType="fade" onRequestClose={() => setManagingId(null)}>
          <View style={[s.overlay, { backgroundColor: colors.scrim }]}>
            <View
              style={[s.sheet, { backgroundColor: colors.paper, borderColor: colors.border }]}
              accessibilityViewIsModal
            >
              <View style={[s.sheetHeader, { borderBottomColor: colors.border }]}>
                <Text accessibilityRole="header" style={[s.sheetTitle, { color: colors.text }]}>
                  {nameOf(managing)}
                </Text>
                <TouchableOpacity
                  style={s.iconButton}
                  accessibilityRole="button"
                  accessibilityLabel="Close member actions"
                  onPress={() => setManagingId(null)}
                >
                  <X size={20} strokeWidth={1.75} color={colors.text} />
                </TouchableOpacity>
              </View>
              <ScrollView>
                {ROLES.map((r) => {
                  const selected = r.role === managing.role
                  return (
                    <TouchableOpacity
                      key={r.role}
                      style={[s.action, selected && { backgroundColor: colors.selected }]}
                      accessibilityRole="button"
                      accessibilityLabel={r.label + ' for ' + nameOf(managing)}
                      accessibilityState={{ selected, disabled: busy }}
                      disabled={busy}
                      onPress={() => {
                        setManagingId(null)
                        void changeRole(managing, r.role)
                      }}
                    >
                      <Text style={[s.actionText, { color: colors.text }]}>{r.label}</Text>
                    </TouchableOpacity>
                  )
                })}
                {!managing.isMe ? (
                  <TouchableOpacity
                    style={s.action}
                    accessibilityRole="button"
                    accessibilityLabel={'Remove ' + nameOf(managing)}
                    disabled={busy}
                    onPress={() => {
                      setManagingId(null)
                      remove(managing)
                    }}
                  >
                    <Trash2 size={20} strokeWidth={1.75} color={colors.danger} />
                    <Text style={[s.actionText, { color: colors.danger }]}>Remove</Text>
                  </TouchableOpacity>
                ) : null}
              </ScrollView>
            </View>
          </View>
        </Modal>
      ) : null}
      <DeleteSpaceModal
        visible={deleting}
        spaceName={spaceName}
        onCancel={() => setDeleting(false)}
        onConfirm={() => {
          void doDelete()
        }}
      />
    </Screen>
  )
}

function nameOf(person: MemberPerson): string {
  return person.displayName.trim() ? person.displayName : 'Unnamed person · ' + person.personId.slice(0, 4)
}

function MemberSummary({ person, deviceCount }: { person: MemberPerson; deviceCount: number }) {
  const { colors } = useTheme()
  return (
    <>
      <User size={20} strokeWidth={1.75} color={colors.textMuted} />
      <View style={s.summary}>
        <Text style={[s.name, { color: colors.text }]}>
          {nameOf(person)}
          {person.isMe ? ' (You)' : ''}
        </Text>
        <View style={s.metaRow}>
          <Text style={[s.roleChip, { color: colors.textMuted, backgroundColor: colors.paper2 }]}>
            {memberLabel(person)}
          </Text>
          <Text style={[s.meta, { color: colors.textMuted }]}>
            {deviceCount} {deviceCount === 1 ? 'device' : 'devices'}
          </Text>
        </View>
      </View>
    </>
  )
}

const s = StyleSheet.create({
  content: { paddingTop: spacing.sm, paddingBottom: spacing.xl },
  invite: { paddingBottom: spacing.xl },
  inset: { marginHorizontal: spacing.lg },
  display: { fontSize: textSize.display, fontWeight: textWeight.semibold, lineHeight: 36 },
  groupTitle: {
    fontSize: textSize.body,
    lineHeight: 22,
    fontWeight: textWeight.semibold,
    marginTop: spacing.xl,
    marginBottom: spacing.sm
  },
  count: { fontSize: textSize.small, fontWeight: textWeight.regular },
  row: { minHeight: 64, flexDirection: 'row', alignItems: 'center', paddingLeft: spacing.lg, gap: spacing.md },
  action: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.xs,
    gap: spacing.md
  },
  actionText: { flex: 1, fontSize: textSize.body, lineHeight: 22 },
  iconButton: { width: 48, minHeight: 48, justifyContent: 'center', alignItems: 'center' },
  summary: { flex: 1, gap: spacing.tight, paddingVertical: spacing.sm },
  name: { fontSize: textSize.body, lineHeight: 22 },
  metaRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: spacing.xs },
  meta: { fontSize: textSize.ui, lineHeight: 20 },
  roleChip: { fontSize: textSize.ui, lineHeight: 20, borderRadius: corner.pill, paddingHorizontal: spacing.sm },
  group: { borderTopWidth: 1 },
  expanded: { transform: [{ rotate: '90deg' }] },
  explanation: { paddingHorizontal: spacing.lg, paddingBottom: spacing.lg, gap: spacing.xs },
  overlay: { flex: 1, justifyContent: 'flex-end' },
  sheet: {
    maxHeight: '85%',
    borderTopWidth: 1,
    borderTopLeftRadius: corner.dialog,
    borderTopRightRadius: corner.dialog,
    paddingBottom: spacing.xl
  },
  sheetHeader: {
    minHeight: 64,
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: spacing.lg,
    borderBottomWidth: 1
  },
  sheetTitle: { flex: 1, fontSize: textSize.title, lineHeight: 28, fontWeight: textWeight.semibold }
})
