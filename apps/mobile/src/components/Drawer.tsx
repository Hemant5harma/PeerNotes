// Left drawer (mobile layout 8a): spaces, folders, new / join space, Profile, Settings.
// Long-press a shared space for Share & members, Leave, or owner-only Delete.
import React, { useState } from 'react'
import { Alert, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native'

import { useSafeAreaInsets } from 'react-native-safe-area-context'

import type { AccountStatus } from '../account'
import { confirmLeaveSpace } from '../confirm'
import { flattenFolders } from '../folderTree'
import { useNav } from '../nav'
import { DeleteSpaceModal } from './DeleteSpaceModal'
import { useTheme, type Theme } from '../theme'
import type { Folder, Space } from '../types'
import { ChevronLeft, Folder as FolderIcon, Plus, Settings, User, UserPlus } from 'lucide-react-native'

import { space as spacing, type as textSize, weight as textWeight } from '../theme/tokens'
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
  const [deletingSpace, setDeletingSpace] = useState<Space | null>(null)

  // A pending DeleteSpaceModal never survives the drawer being closed.
  React.useEffect(() => {
    if (!open) setDeletingSpace(null)
  }, [open])

  // spaces.list identifies the creator in `person` (not the current viewer).
  const longPressSpace = (space: Space) => {
    if (space.kind === 'personal') return
    Alert.alert(space.name, undefined, [
      {
        text: 'Share & members',
        onPress: () => {
          onClose()
          nav.push('members', { spaceId: space.spaceId, spaceName: space.name })
        }
      },
      ...(account && space.person === account.personId
        ? [
            {
              text: 'Delete space',
              style: 'destructive' as const,
              onPress: () => {
                setDeletingSpace(space)
              }
            }
          ]
        : account
          ? [
              {
                text: 'Leave space',
                onPress: () => {
                  confirmLeaveSpace(space.name, () => {
                    onLeaveSpace(space)
                  })
                }
              }
            ]
          : [])
    ])
  }

  if (!open) return null

  const currentSpace = spaces.find((s) => s.spaceId === currentSpaceId) ?? null
  const visibleFolders = flattenFolders(folders)

  return (
    <View style={styles.root}>
      <TouchableOpacity
        style={[styles.scrim, { backgroundColor: theme.colors.scrim }]}
        activeOpacity={1}
        onPress={onClose}
        accessibilityLabel="Close menu"
      />
      <View style={[styles.panel, { backgroundColor: theme.colors.bgElevated, borderRightColor: theme.colors.border }]}>
        <View style={[styles.header, { paddingTop: insets.top + 12 }]}>
          <Text style={[styles.name, { color: theme.colors.text }]} numberOfLines={1}>
            {account?.displayName || 'PeerNotes'}
          </Text>
          <TouchableOpacity
            onPress={onClose}
            hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
            accessibilityLabel="Close menu"
          >
            <ChevronLeft size={24} color={theme.colors.textMuted} />
          </TouchableOpacity>
        </View>

        <ScrollView style={styles.scroll} contentContainerStyle={styles.content}>
          <Text style={[styles.section, { color: theme.colors.textMuted }]}>Spaces</Text>
          {spaces.map((space) => {
            const selected = space.spaceId === currentSpaceId
            return (
              <TouchableOpacity
                key={space.spaceId}
                style={[styles.row, { borderBottomColor: theme.colors.border }]}
                onPress={() => {
                  onSelectSpace(space.spaceId)
                  onClose()
                }}
                onLongPress={() => {
                  longPressSpace(space)
                }}
                activeOpacity={0.7}
              >
                <Text
                  style={[styles.rowText, { color: selected ? theme.colors.primary : theme.colors.text }]}
                  numberOfLines={1}
                >
                  {space.name}
                </Text>
              </TouchableOpacity>
            )
          })}

          <TouchableOpacity
            style={[styles.row, { borderBottomColor: theme.colors.border }]}
            onPress={() => {
              onClose()
              nav.push('createSpace')
            }}
            activeOpacity={0.7}
          >
            <Plus size={16} color={theme.colors.primary} strokeWidth={1.75} />
            <Text style={[styles.rowText, { color: theme.colors.primary }]}>New space</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.row, { borderBottomColor: theme.colors.border }]}
            onPress={() => {
              onClose()
              nav.push('joinSpace')
            }}
            activeOpacity={0.7}
          >
            <UserPlus size={16} color={theme.colors.primary} strokeWidth={1.75} />
            <Text style={[styles.rowText, { color: theme.colors.primary }]}>Join a space</Text>
          </TouchableOpacity>

          <Text style={[styles.section, { color: theme.colors.textMuted }]}>Folders</Text>
          {visibleFolders.length === 0 ? (
            <Text style={[styles.muted, { color: theme.colors.textMuted }]}>No folders in this space.</Text>
          ) : (
            visibleFolders.map(({ folder, depth }) => (
              <TouchableOpacity
                key={folder.folderId}
                style={[styles.row, { borderBottomColor: theme.colors.border, paddingLeft: depth * 16 }]}
                onPress={() => {
                  onOpenFolder(folder.folderId, folder.name)
                  onClose()
                }}
                activeOpacity={0.7}
              >
                <FolderIcon size={16} color={theme.colors.textMuted} strokeWidth={1.75} />
                <Text style={[styles.rowText, { color: theme.colors.text }]} numberOfLines={1}>
                  {folder.name}
                </Text>
              </TouchableOpacity>
            ))
          )}

          <Text style={[styles.section, { color: theme.colors.textMuted }]}>Account</Text>
          <TouchableOpacity
            style={[styles.row, { borderBottomColor: theme.colors.border }]}
            onPress={() => {
              onClose()
              nav.push('profile')
            }}
            activeOpacity={0.7}
          >
            <User size={16} color={theme.colors.textMuted} strokeWidth={1.75} />
            <Text style={[styles.rowText, { color: theme.colors.text }]}>Profile</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.row, { borderBottomColor: theme.colors.border }]}
            onPress={() => {
              onClose()
              nav.push('settings')
            }}
            activeOpacity={0.7}
          >
            <Settings size={16} color={theme.colors.textMuted} strokeWidth={1.75} />
            <Text style={[styles.rowText, { color: theme.colors.text }]}>Settings</Text>
          </TouchableOpacity>
        </ScrollView>
      </View>

      <DeleteSpaceModal
        visible={deletingSpace !== null}
        spaceName={deletingSpace?.name ?? ''}
        onCancel={() => {
          setDeletingSpace(null)
        }}
        onConfirm={() => {
          const space = deletingSpace
          setDeletingSpace(null)
          if (space !== null) onDeleteSpace(space)
        }}
      />
    </View>
  )
}

function useStyles(theme: Theme) {
  return React.useMemo(
    () =>
      StyleSheet.create({
        root: {
          position: 'absolute',
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          zIndex: 60
        },
        scrim: {
          position: 'absolute',
          top: 0,
          left: 0,
          right: 0,
          bottom: 0
        },
        panel: {
          position: 'absolute',
          top: 0,
          left: 0,
          bottom: 0,
          width: 280,
          borderRightWidth: StyleSheet.hairlineWidth
        },
        header: {
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          paddingHorizontal: 16,
          paddingBottom: 12
        },
        name: {
          flex: 1,
          fontSize: textSize.body,
          fontWeight: textWeight.semibold
        },
        scroll: {
          flex: 1
        },
        content: {
          paddingHorizontal: 16,
          paddingBottom: 32
        },
        section: {
          fontSize: textSize.small,
          fontWeight: textWeight.semibold,
          marginTop: 16,
          marginBottom: spacing.sm
        },
        row: {
          flexDirection: 'row',
          alignItems: 'center',
          gap: spacing.md,
          paddingVertical: 12,
          borderBottomWidth: StyleSheet.hairlineWidth
        },
        rowText: {
          flex: 1,
          minWidth: 0,
          fontSize: textSize.body,
          fontWeight: textWeight.regular
        },
        muted: {
          fontSize: textSize.ui,
          paddingVertical: 8
        }
      }),
    [theme]
  )
}
