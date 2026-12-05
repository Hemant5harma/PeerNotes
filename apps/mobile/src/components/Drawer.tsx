import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AccessibilityInfo,
  Alert,
  Animated,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions
} from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import {
  ArrowUp,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronsRight,
  CircleUserRound,
  Files,
  Folder as FolderIcon,
  FolderOpen,
  FolderPlus,
  LockKeyhole,
  PanelLeftClose,
  Plus,
  Settings,
  UserRoundPlus,
  UsersRound
} from 'lucide-react-native'

import type { AccountStatus } from '../account'
import { confirmLeaveSpace } from '../confirm'
import { folderTrail, indexFolderTree } from '../folderTree'
import { useNav } from '../nav'
import { useTheme, type Theme } from '../theme'
import { space as spacing, type as textSize, weight as textWeight } from '../theme/tokens'
import type { Folder, Space } from '../types'
import { DeleteSpaceModal } from './DeleteSpaceModal'

export interface DrawerProps {
  open: boolean
  spaces: Space[]
  currentSpaceId: string | null
  folders: Folder[]
  /** Home's account status (the drawer makes no account request of its own). */
  account: AccountStatus | null
  onClose: () => void
  onSelectSpace: (spaceId: string) => void
  onOpenFolder: (folderId: string, folderName: string) => void
  onLeaveSpace: (space: Space) => void
  onDeleteSpace: (space: Space) => void
}

const SLIDE_MS = 160
const DRILL_DEPTH = 2
const TARGET = spacing.xxxl
const ICON = { size: 20, strokeWidth: 1.75 }
const SPACE_ROLES = { admin: 'Admin', editor: 'Editor', viewer: 'Viewer' }

export function spaceSubtitle(space: Space) {
  return space.kind === 'personal' ? 'Only you' : space.role ? SPACE_ROLES[space.role] : 'Shared space'
}

// Folder IDs only, scoped by space. Home unmounts when another route opens.
const expandedBySpace = new Map<string, ReadonlySet<string>>()
const EMPTY_EXPANDED: ReadonlySet<string> = new Set()

type SharedSpaceAction = { text: string; onPress: () => void; style?: 'destructive' }

export function sharedSpaceActions({
  space,
  account,
  onShare,
  onLeave,
  onDelete
}: {
  space: Space
  account: AccountStatus | null
  onShare: () => void
  onLeave: () => void
  onDelete: () => void
}): SharedSpaceAction[] {
  if (space.kind === 'personal') return []
  const actions = [{ text: 'Share & members', onPress: onShare }]
  if (!account) return actions
  // spaces.list identifies the creator in person. Another admin can only leave.
  return [
    ...actions,
    space.person === account.personId
      ? { text: 'Delete space', style: 'destructive' as const, onPress: onDelete }
      : { text: 'Leave space', onPress: () => confirmLeaveSpace(space.name, onLeave) }
  ]
}

export function showSharedSpaceActions(space: Space, actions: SharedSpaceAction[]) {
  if (actions.length === 0) return
  Alert.alert(space.name, undefined, [...actions, { text: 'Cancel', style: 'cancel' }])
}

export function useOverlayTransition(open: boolean) {
  const [reduceMotion, setReduceMotion] = useState<boolean | null>(null)
  const [present, setPresent] = useState(false)
  const [progress] = useState(() => new Animated.Value(0))
  const hasOpened = useRef(false)

  useEffect(() => {
    let active = true
    let changed = false
    const subscription = AccessibilityInfo.addEventListener('reduceMotionChanged', (enabled) => {
      changed = true
      setReduceMotion(enabled)
    })
    const update = (enabled: boolean) => {
      if (active && !changed) setReduceMotion(enabled)
    }
    void AccessibilityInfo.isReduceMotionEnabled().then(update, () => update(false))
    return () => {
      active = false
      subscription.remove()
    }
  }, [])

  useEffect(() => {
    if (reduceMotion === null || (!open && !hasOpened.current)) return
    if (open) hasOpened.current = true
    if (reduceMotion) {
      progress.setValue(open ? 1 : 0)
      hasOpened.current = open
      setPresent(open)
      return
    }

    if (open) setPresent(true)
    const transition = Animated.timing(progress, { toValue: open ? 1 : 0, duration: SLIDE_MS, useNativeDriver: true })
    transition.start(({ finished }) => {
      if (finished && !open) {
        hasOpened.current = false
        setPresent(false)
      }
    })
    return () => transition.stop()
  }, [open, progress, reduceMotion])

  return { visible: reduceMotion !== null && (open || (!reduceMotion && present)), progress, reduceMotion }
}

export function Drawer({
  open,
  spaces,
  currentSpaceId,
  folders,
  account,
  onClose,
  onSelectSpace,
  onOpenFolder,
  onLeaveSpace,
  onDeleteSpace
}: DrawerProps) {
  const nav = useNav()
  const theme = useTheme()
  const styles = useStyles(theme)
  const insets = useSafeAreaInsets()
  const { width } = useWindowDimensions()
  const panelWidth = Math.min(width * 0.85, 320)
  const { visible, progress, reduceMotion } = useOverlayTransition(open)
  const translateX = useMemo(
    () => progress.interpolate({ inputRange: [0, 1], outputRange: [-panelWidth, 0] }),
    [panelWidth, progress]
  )
  const [deletingSpace, setDeletingSpace] = useState<Space | null>(null)
  const [branch, setBranch] = useState<{ spaceId: string | null; folderId: string | null } | null>(null)
  const [expansion, setExpansion] = useState<{ spaceId: string; ids: ReadonlySet<string> } | null>(null)

  useEffect(() => {
    if (!open) {
      setDeletingSpace(null)
      setBranch(null)
    }
  }, [open])

  const currentSpace = spaces.find((space) => space.spaceId === currentSpaceId)
  const canCreateFolder = currentSpace?.writable === true && currentSpace.role !== 'viewer'

  const longPressSpace = useCallback(
    (space: Space) => {
      showSharedSpaceActions(
        space,
        sharedSpaceActions({
          space,
          account,
          onShare: () => {
            onClose()
            void nav.push('members', { spaceId: space.spaceId, spaceName: space.name })
          },
          onLeave: () => onLeaveSpace(space),
          onDelete: () => setDeletingSpace(space)
        })
      )
    },
    [account, nav, onClose, onLeaveSpace]
  )

  const spaceRows = useMemo(
    () =>
      visible
        ? spaces.map((space) => {
            const selected = space.spaceId === currentSpaceId
            const personal = space.kind === 'personal'
            const SpaceIcon = personal ? LockKeyhole : UsersRound
            const subtitle = spaceSubtitle(space)
            return (
              <Pressable
                key={space.spaceId}
                accessibilityRole="button"
                accessibilityLabel={space.name + ', ' + subtitle}
                accessibilityHint={personal ? undefined : 'Long press to manage space'}
                accessibilityActions={personal ? undefined : [{ name: 'manageSpace', label: 'Manage space' }]}
                onAccessibilityAction={
                  personal
                    ? undefined
                    : ({ nativeEvent }) => {
                        if (nativeEvent.actionName === 'manageSpace') longPressSpace(space)
                      }
                }
                accessibilityState={{ selected }}
                onPress={() => {
                  onSelectSpace(space.spaceId)
                  onClose()
                }}
                onLongPress={personal ? undefined : () => longPressSpace(space)}
                style={[styles.spaceRow, selected && styles.selected]}
              >
                <SpaceIcon {...ICON} color={theme.colors.text} />
                <View style={styles.spaceCopy}>
                  <Text style={styles.spaceName}>{space.name}</Text>
                  <Text style={styles.subtitle}>{subtitle}</Text>
                </View>
                {selected ? <Check {...ICON} color={theme.colors.text} /> : null}
              </Pressable>
            )
          })
        : null,
    [currentSpaceId, longPressSpace, onClose, onSelectSpace, spaces, styles, theme.colors.text, visible]
  )

  const folderTree = useMemo(() => (visible ? indexFolderTree(folders) : null), [folders, visible])
  const trail = useMemo(
    () =>
      folderTree && branch && branch.spaceId === currentSpaceId ? folderTrail(folderTree.byId, branch.folderId) : [],
    [branch, currentSpaceId, folderTree]
  )
  const displayedBranch = trail.at(-1)
  const parentId = displayedBranch?.folderId ?? null
  const expanded =
    expansion && expansion.spaceId === currentSpaceId
      ? expansion.ids
      : ((currentSpaceId !== null ? expandedBySpace.get(currentSpaceId) : undefined) ?? EMPTY_EXPANDED)

  const browseBranch = useCallback(
    (folderId: string | null) => setBranch({ spaceId: currentSpaceId, folderId }),
    [currentSpaceId]
  )
  const toggleFolder = useCallback(
    (folderId: string) => {
      if (currentSpaceId === null) return
      const next = new Set(expandedBySpace.get(currentSpaceId))
      if (next.has(folderId)) next.delete(folderId)
      else next.add(folderId)
      expandedBySpace.set(currentSpaceId, next)
      setExpansion({ spaceId: currentSpaceId, ids: next })
    },
    [currentSpaceId]
  )

  const folderRows = useMemo(() => {
    if (!folderTree) return []
    const { children } = folderTree
    const rows: React.ReactElement[] = []
    const visit = (id: string | null, depth: number) => {
      const siblings = children.get(id)
      if (!siblings) return
      for (const folder of siblings) {
        const folderId = folder.folderId
        const hasChildren = children.has(folderId)
        const drills = hasChildren && depth === DRILL_DEPTH
        const expandedHere = Boolean(hasChildren && !drills && expanded.has(folderId))
        const DisclosureIcon = drills ? ChevronsRight : expandedHere ? ChevronDown : ChevronRight
        const TreeIcon = expandedHere ? FolderOpen : FolderIcon
        rows.push(
          <View key={folderId} style={[styles.treeRow, { paddingLeft: depth * spacing.lg }]}>
            {hasChildren ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={(drills ? 'Browse ' : expandedHere ? 'Collapse ' : 'Expand ') + folder.name}
                accessibilityState={{ expanded: expandedHere }}
                onPress={() => (drills ? browseBranch(folderId) : toggleFolder(folderId))}
                style={styles.iconButton}
              >
                <DisclosureIcon {...ICON} color={theme.colors.text} />
              </Pressable>
            ) : (
              <View style={styles.treeIndent} />
            )}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={folder.name}
              onPress={() => {
                onOpenFolder(folderId, folder.name)
                onClose()
              }}
              style={[styles.action, styles.folderName]}
            >
              <TreeIcon {...ICON} color={theme.colors.textMuted} />
              <Text style={styles.label}>{folder.name}</Text>
            </Pressable>
          </View>
        )
        if (expandedHere) visit(folderId, depth + 1)
      }
    }
    visit(parentId, 0)
    return rows
  }, [browseBranch, expanded, folderTree, onClose, onOpenFolder, parentId, styles, theme.colors, toggleFolder])

  if (!visible) return null

  const action = (
    Icon: typeof Files,
    label: string,
    onPress: () => void,
    accessibilityLabel = label,
    command = false
  ) => (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      onPress={onPress}
      style={[styles.action, command && styles.command]}
    >
      <Icon {...ICON} color={theme.colors.textMuted} />
      <Text style={command ? styles.commandLabel : styles.label}>{label}</Text>
    </Pressable>
  )

  const library = (
    <View
      style={[styles.root, { top: insets.top, bottom: insets.bottom }]}
      pointerEvents={open ? 'auto' : 'none'}
      importantForAccessibility={open ? 'auto' : 'no-hide-descendants'}
      accessibilityViewIsModal={open}
      onAccessibilityEscape={onClose}
    >
      <Animated.View style={[StyleSheet.absoluteFill, { opacity: reduceMotion ? 1 : progress }]}>
        <Pressable
          style={styles.scrim}
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel="Dismiss Library"
        />
      </Animated.View>
      <Animated.View
        style={[styles.panel, { width: panelWidth, transform: [{ translateX: reduceMotion ? 0 : translateX }] }]}
      >
        <View style={styles.header}>
          <Text accessibilityRole="header" style={styles.title}>
            Library
          </Text>
          <Pressable
            onPress={onClose}
            style={styles.iconButton}
            accessibilityRole="button"
            accessibilityLabel="Close Library"
          >
            <PanelLeftClose {...ICON} color={theme.colors.text} />
          </Pressable>
        </View>

        <ScrollView style={styles.scroll}>
          <Text accessibilityRole="header" style={styles.section}>
            Spaces
          </Text>
          {spaceRows}
          {currentSpace
            ? action(Files, 'All notes', () => {
                onSelectSpace(currentSpace.spaceId)
                onClose()
                void nav.reset('home')
              })
            : null}

          <View style={styles.rule} />
          <Text accessibilityRole="header" style={styles.section}>
            Folders
          </Text>
          {displayedBranch
            ? action(
                ArrowUp,
                trail.map((folder) => folder.name).join(' › '),
                () => browseBranch(displayedBranch.parentId),
                'Back to ' + (trail.at(-2)?.name ?? 'folders')
              )
            : null}
          {folderRows.length > 0 ? folderRows : <Text style={styles.empty}>No folders in this space.</Text>}
          {canCreateFolder
            ? action(FolderPlus, 'New folder', () => {
                onClose()
                void nav.push('createFolder', { spaceId: currentSpace.spaceId })
              })
            : null}

          <View style={styles.rule} />
          <View style={styles.commands}>
            {action(
              Plus,
              'New space',
              () => {
                onClose()
                void nav.push('createSpace')
              },
              'New space',
              true
            )}
            {action(
              UserRoundPlus,
              'Join a space',
              () => {
                onClose()
                void nav.push('joinSpace')
              },
              'Join a space',
              true
            )}
          </View>
        </ScrollView>

        <View style={styles.footer}>
          {action(CircleUserRound, 'Profile', () => {
            onClose()
            void nav.push('profile')
          })}
          {action(Settings, 'Settings', () => {
            onClose()
            void nav.push('settings')
          })}
        </View>
      </Animated.View>

      {open && deletingSpace ? (
        <DeleteSpaceModal
          visible
          spaceName={deletingSpace.name}
          onCancel={() => setDeletingSpace(null)}
          onConfirm={() => {
            setDeletingSpace(null)
            onDeleteSpace(deletingSpace)
          }}
        />
      ) : null}
    </View>
  )

  // Home and the bottom bar are separate siblings, so the scrim needs a window-level overlay.
  return (
    <Modal transparent statusBarTranslucent navigationBarTranslucent onRequestClose={onClose} animationType="none">
      {library}
    </Modal>
  )
}

function useStyles(theme: Theme) {
  return useMemo(
    () =>
      StyleSheet.create({
        root: { position: 'absolute', left: 0, right: 0 },
        scrim: { flex: 1, backgroundColor: theme.colors.scrim },
        panel: {
          position: 'absolute',
          top: 0,
          left: 0,
          bottom: 0,
          backgroundColor: theme.colors.paper2,
          borderRightWidth: 1,
          borderRightColor: theme.colors.borderStrong
        },
        header: {
          minHeight: 56,
          flexDirection: 'row',
          alignItems: 'center',
          paddingLeft: spacing.lg,
          paddingRight: spacing.sm,
          borderBottomWidth: 1,
          borderBottomColor: theme.colors.border
        },
        title: {
          flex: 1,
          fontSize: textSize.title,
          lineHeight: 28,
          fontWeight: textWeight.semibold,
          color: theme.colors.text
        },
        iconButton: { width: TARGET, minHeight: TARGET, alignItems: 'center', justifyContent: 'center' },
        scroll: { flex: 1 },
        section: {
          paddingHorizontal: spacing.lg,
          paddingTop: spacing.sm,
          paddingBottom: spacing.sm,
          fontSize: textSize.small,
          lineHeight: 16,
          fontWeight: textWeight.semibold,
          color: theme.colors.textMuted
        },
        spaceRow: {
          minHeight: 56,
          flexDirection: 'row',
          alignItems: 'center',
          gap: spacing.md,
          paddingHorizontal: spacing.lg,
          paddingVertical: spacing.xs,
          borderLeftWidth: 3,
          borderLeftColor: theme.colors.paper2
        },
        selected: { backgroundColor: theme.colors.selected, borderLeftColor: theme.colors.accent },
        spaceCopy: { flex: 1, minWidth: 0, gap: spacing.tight },
        spaceName: {
          fontSize: textSize.body,
          lineHeight: 22,
          fontWeight: textWeight.semibold,
          color: theme.colors.text
        },
        subtitle: { fontSize: textSize.ui, lineHeight: 20, color: theme.colors.textMuted },
        action: {
          minWidth: TARGET,
          minHeight: TARGET,
          flexDirection: 'row',
          alignItems: 'center',
          gap: spacing.md,
          paddingHorizontal: spacing.lg,
          paddingVertical: spacing.sm
        },
        label: { flex: 1, minWidth: 0, fontSize: textSize.body, lineHeight: 22, color: theme.colors.text },
        treeRow: { flexDirection: 'row', alignItems: 'center' },
        treeIndent: { width: TARGET },
        folderName: { flex: 1, gap: spacing.sm, paddingLeft: 0, paddingRight: spacing.md },
        empty: {
          padding: spacing.lg,
          fontSize: textSize.ui,
          lineHeight: 20,
          color: theme.colors.textMuted
        },
        rule: { marginTop: spacing.xs, borderTopWidth: 1, borderTopColor: theme.colors.border },
        commands: { flexDirection: 'row', gap: spacing.xs, paddingHorizontal: spacing.sm },
        command: { flex: 1, justifyContent: 'center', gap: spacing.xs, paddingHorizontal: spacing.xs },
        commandLabel: { flexShrink: 1, fontSize: textSize.ui, lineHeight: 20, color: theme.colors.text },
        footer: { borderTopWidth: 1, borderTopColor: theme.colors.border }
      }),
    [theme]
  )
}
