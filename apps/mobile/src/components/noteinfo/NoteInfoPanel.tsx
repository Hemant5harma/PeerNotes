import React, { useMemo, useState } from 'react'
import { Alert, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { FileText, History, ImageIcon, Link2, List, MapPin, Trash2 } from 'lucide-react-native'

import { NOTE_INFO_TAB_LABELS, NOTE_INFO_TABS, type NoteInfoTab, noteInfoDefaultTab } from '../../sheetState'
import { useTheme, type Theme } from '../../theme'
import type { Folder, NoteVersion } from '../../types'
import { deviceColorIds } from '@peernotes/shared/palette'
import type { HeadingInfo } from '@peernotes/shared/note-info'
import { useNav } from '../../nav'
import { formatDateTime, useNoteInfo, type AttachmentInfo, type MemberPerson } from './useNoteInfo'

import { radii as corner, space as spacing, type as textSize, weight as textWeight } from '../../theme/tokens'
export interface NoteInfoPanelProps {
  /** Space the note belongs to. */
  spaceId: string
  /** Note being inspected. */
  noteId: string
  /** Called when the panel should close (tapping scrim, back, swipe). */
  onClose?: () => void
  /** Called after Delete succeeds so the host can navigate away. */
  onAfterDelete?: () => void
  /** Safe-area edges the panel pads itself for. Default: all but bottom (the app shell pads it). */
  edges?: ('top' | 'right' | 'bottom' | 'left')[]
  /** How linked notes open: 'push' over the current screen, or 'replace' it (default). */
  openMode?: 'push' | 'replace'
  /** Jump the host editor to a heading line. When absent, the editor is reopened at that line. */
  onJumpToLine?: (line: number) => void
  /** Label of the close control. */
  closeLabel?: string
  /** Optional initial active tab; falls back to the first tab with content. */
  initialTab?: NoteInfoTab
  /** Externally controlled active tab. */
  activeTab?: NoteInfoTab
  /** Tab change callback when controlled. */
  onChangeTab?: (tab: NoteInfoTab) => void
}

export function NoteInfoPanel(props: NoteInfoPanelProps) {
  return (
    <SafeAreaView edges={props.edges ?? ['top', 'left', 'right']} style={{ flex: 1 }}>
      <NoteInfoPanelInner {...props} />
    </SafeAreaView>
  )
}

function NoteInfoPanelInner(props: NoteInfoPanelProps) {
  const {
    spaceId,
    noteId,
    onClose,
    onAfterDelete,
    openMode,
    onJumpToLine,
    closeLabel = 'Close',
    initialTab,
    activeTab: controlledTab,
    onChangeTab
  } = props
  const theme = useTheme()
  const styles = useStyles(theme)
  const nav = useNav()

  const {
    note,
    writable,
    folders,
    error,
    headings,
    linkedNotes,
    attachments,
    history,
    members,
    showMembers,
    moveFoldersOpen,
    setMoveFoldersOpen,
    wordCountValue,
    createdText,
    lastEdit,
    lastDevice,
    folderPath,
    openWikilink,
    openAttachment,
    removeAttachment,
    startFolderPicker,
    moveNote,
    exportNote,
    shareNote,
    deleteNote
  } = useNoteInfo({ spaceId, noteId, openMode })

  // Self-contained tab state when not controlled by the parent.
  const defaultTab = noteInfoDefaultTab({
    outline: headings.length,
    links: linkedNotes.length,
    history: history.length,
    info: 1
  })
  const [internalTab, setInternalTab] = useState<NoteInfoTab>(initialTab ?? defaultTab)
  const activeTab = controlledTab ?? internalTab
  const setActiveTab = (tab: NoteInfoTab) => {
    setInternalTab(tab)
    onChangeTab?.(tab)
  }

  const openHistory = React.useCallback(() => {
    nav.push('history', { spaceId, noteId })
  }, [nav, spaceId, noteId])

  const openInvite = React.useCallback(() => {
    nav.push('members', { spaceId })
  }, [nav, spaceId])

  const handleDelete = React.useCallback(() => {
    deleteNote(onAfterDelete)
  }, [deleteNote, onAfterDelete])

  const onMove = (folderId: string) => {
    void moveNote(folderId)
    setMoveFoldersOpen(false)
  }

  let tabContent: React.ReactNode = null
  switch (activeTab) {
    case 'outline':
      tabContent = (
        <TabOutline
          headings={headings}
          onPress={(line) => {
            if (onJumpToLine) onJumpToLine(line)
            else nav.replace('editor', { spaceId, noteId, scrollTo: line })
          }}
        />
      )
      break
    case 'links':
      tabContent = (
        <TabLinks
          linkedNotes={linkedNotes}
          attachments={attachments}
          onOpenWikilink={openWikilink}
          onOpenAttachment={openAttachment}
          onRemoveAttachment={removeAttachment}
          writable={writable}
        />
      )
      break
    case 'history':
      tabContent = (
        <TabHistory
          history={history}
          onSeeAll={openHistory}
          onOpenRevision={(versionId) => {
            nav.push('revision', { spaceId, noteId, versionId })
          }}
        />
      )
      break
    case 'info':
      tabContent = (
        <TabInfo
          folderPath={folderPath}
          createdText={createdText}
          lastEdit={lastEdit}
          lastDevice={lastDevice}
          wordCountValue={wordCountValue}
          showMembers={showMembers}
          members={members}
          onOpenFolderPicker={startFolderPicker}
          onOpenInvite={openInvite}
          writable={writable}
        />
      )
      break
  }

  return (
    <View style={styles.root}>
      <View style={[styles.header, { borderBottomColor: theme.colors.border }]}>
        <TouchableOpacity onPress={onClose} hitSlop={{ top: 10, bottom: 10, left: 4, right: 12 }}>
          <Text style={[styles.back, { color: theme.colors.primary }]}>{'\u2039 Back'}</Text>
        </TouchableOpacity>
        <Text style={[styles.headerTitle, { color: theme.colors.text }]} numberOfLines={1} ellipsizeMode="tail">
          About this note
        </Text>
        <View style={styles.headerSpacer} />
      </View>

      {error ? <Text style={[styles.error, { color: theme.colors.danger }]}>{error}</Text> : null}

      <TabBar
        active={activeTab}
        onSelect={setActiveTab}
        counts={{
          outline: headings.length,
          links: linkedNotes.length,
          history: history.length,
          info: 1
        }}
      />

      <ScrollView style={styles.scroll} contentContainerStyle={styles.content}>
        {tabContent}
      </ScrollView>

      <View
        style={[styles.actionsRow, { borderTopColor: theme.colors.border, backgroundColor: theme.colors.bgElevated }]}
      >
        <ActionPill
          icon={<Link2 size={16} color={theme.colors.text} />}
          label="Share"
          onPress={() => {
            void shareNote()
          }}
        />
        <ActionPill
          icon={<MapPin size={16} color={theme.colors.text} />}
          label="Move"
          onPress={() => {
            void startFolderPicker()
          }}
          disabled={!writable}
        />
        <ActionPill
          icon={<FileText size={16} color={theme.colors.text} />}
          label="Export"
          onPress={() => {
            void exportNote()
          }}
        />
        <ActionPill
          icon={<Trash2 size={16} color={theme.colors.danger} />}
          label="Delete"
          onPress={handleDelete}
          disabled={!writable}
          danger
        />
      </View>

      {note ? (
        <FolderPicker
          open={moveFoldersOpen}
          currentFolderId={note.folderId}
          folders={folders.filter((f) => f.folderId !== note.folderId)}
          onSelect={onMove}
          onClose={() => {
            setMoveFoldersOpen(false)
          }}
        />
      ) : null}
    </View>
  )
}

function TabBar({
  active,
  onSelect,
  counts
}: {
  active: NoteInfoTab
  onSelect: (tab: NoteInfoTab) => void
  counts: Record<NoteInfoTab, number>
}) {
  const theme = useTheme()
  const styles = useStyles(theme)

  const getIcon = (tab: NoteInfoTab) => {
    switch (tab) {
      case 'outline':
        return <List size={14} color={theme.colors.textMuted} />
      case 'links':
        return <Link2 size={14} color={theme.colors.textMuted} />
      case 'history':
        return <History size={14} color={theme.colors.textMuted} />
      case 'info':
        return <MapPin size={14} color={theme.colors.textMuted} />
    }
  }

  return (
    <View style={[styles.tabBar, { borderBottomColor: theme.colors.border }]}>
      {NOTE_INFO_TABS.map((tab) => {
        const selected = tab === active
        const count = counts[tab] ?? 0
        return (
          <TouchableOpacity
            key={tab}
            style={[styles.tab, selected ? { borderBottomColor: theme.colors.primary } : null]}
            onPress={() => {
              onSelect(tab)
            }}
            activeOpacity={0.7}
            accessibilityRole="tab"
            accessibilityLabel={NOTE_INFO_TAB_LABELS[tab]}
            accessibilityState={{ selected }}
          >
            {getIcon(tab)}
            <Text style={[styles.tabLabel, { color: selected ? theme.colors.primary : theme.colors.textMuted }]}>
              {NOTE_INFO_TAB_LABELS[tab]}
              {count > 0 && tab !== 'info' ? ` ${count}` : ''}
            </Text>
          </TouchableOpacity>
        )
      })}
    </View>
  )
}

function TabOutline({ headings, onPress }: { headings: HeadingInfo[]; onPress: (line: number) => void }) {
  const theme = useTheme()
  const styles = useStyles(theme)
  if (headings.length === 0) {
    return (
      <View style={styles.empty}>
        <Text style={[styles.emptyText, { color: theme.colors.textMuted }]}>No headings yet.</Text>
      </View>
    )
  }
  return (
    <View style={styles.tabBody}>
      {headings.map((h) => (
        <TouchableOpacity
          key={`${h.line}-${h.text}`}
          style={[styles.headingItem, { paddingLeft: (h.level - 1) * 12 }]}
          onPress={() => {
            onPress(h.line)
          }}
          activeOpacity={0.7}
        >
          <Text style={[styles.headingText, { color: theme.colors.text }]} numberOfLines={1}>
            {h.text}
          </Text>
        </TouchableOpacity>
      ))}
    </View>
  )
}

function TabLinks({
  linkedNotes,
  attachments,
  onOpenWikilink,
  onOpenAttachment,
  onRemoveAttachment,
  writable
}: {
  linkedNotes: { noteId?: string; name: string; excerpt: string; direction: 'out' | 'in' }[]
  attachments: AttachmentInfo[]
  onOpenWikilink: (name: string) => void
  onOpenAttachment: (att: AttachmentInfo) => void
  onRemoveAttachment: (hash: string) => void
  writable: boolean
}) {
  const theme = useTheme()
  const styles = useStyles(theme)

  return (
    <View style={styles.tabBody}>
      {linkedNotes.length === 0 && attachments.length === 0 ? (
        <Text style={[styles.emptyText, { color: theme.colors.textMuted }]}>No links or attachments.</Text>
      ) : null}
      {linkedNotes.length > 0 ? (
        <View style={styles.subsection}>
          <Text style={[styles.subsectionTitle, { color: theme.colors.textMuted }]}>Linked notes</Text>
          {linkedNotes.map((item, idx) => (
            <TouchableOpacity
              key={`${item.direction}-${item.name}-${idx}`}
              style={styles.linkItem}
              onPress={() => {
                void onOpenWikilink(item.name)
              }}
              activeOpacity={0.7}
            >
              <View
                style={[
                  styles.avatar,
                  { backgroundColor: item.direction === 'out' ? theme.colors.primary : theme.colors.devices.moss }
                ]}
              >
                <Text style={[styles.avatarText, { color: theme.colors.onPrimary }]}>
                  {item.direction === 'out' ? '\u2192' : '\u2190'}
                </Text>
              </View>
              <View style={styles.linkMain}>
                <Text style={[styles.linkName, { color: theme.colors.text }]} numberOfLines={1}>
                  {item.name}
                </Text>
                {item.excerpt ? (
                  <Text style={[styles.linkExcerpt, { color: theme.colors.textMuted }]} numberOfLines={2}>
                    {item.excerpt}
                  </Text>
                ) : null}
              </View>
            </TouchableOpacity>
          ))}
        </View>
      ) : null}
      {attachments.length > 0 ? (
        <View style={styles.subsection}>
          <Text style={[styles.subsectionTitle, { color: theme.colors.textMuted }]}>Photos and files</Text>
          {attachments.map((att) => (
            <TouchableOpacity
              key={att.hash}
              style={styles.attachmentItem}
              onPress={() => {
                onOpenAttachment(att)
              }}
              onLongPress={() => {
                const buttons: { text: string; onPress?: () => void; style?: 'destructive' | 'cancel' }[] = [
                  {
                    text: 'Open',
                    onPress: () => {
                      onOpenAttachment(att)
                    }
                  }
                ]
                if (writable) {
                  buttons.push({
                    text: 'Remove from note',
                    style: 'destructive',
                    onPress: () => {
                      void onRemoveAttachment(att.hash)
                    }
                  })
                }
                buttons.push({ text: 'Cancel', style: 'cancel' })
                Alert.alert(att.name, undefined, buttons)
              }}
              delayLongPress={400}
              activeOpacity={0.7}
              accessibilityLabel={`${att.name} attachment`}
            >
              <AttachmentThumbnail att={att} />
              <Text style={[styles.attachmentName, { color: theme.colors.text }]} numberOfLines={1}>
                {att.name}
              </Text>
            </TouchableOpacity>
          ))}
        </View>
      ) : null}
    </View>
  )
}

function TabHistory({
  history,
  onSeeAll,
  onOpenRevision
}: {
  history: NoteVersion[]
  onSeeAll: () => void
  onOpenRevision: (versionId: string) => void
}) {
  const theme = useTheme()
  const styles = useStyles(theme)
  if (history.length === 0) {
    return (
      <View style={styles.empty}>
        <Text style={[styles.emptyText, { color: theme.colors.textMuted }]}>No history yet.</Text>
      </View>
    )
  }
  return (
    <View style={styles.tabBody}>
      {history.slice(0, 10).map((v) => (
        <TouchableOpacity
          key={v.versionId}
          style={styles.historyRow}
          onPress={() => {
            onOpenRevision(v.versionId)
          }}
          activeOpacity={0.7}
        >
          <View style={[styles.deviceDot, { backgroundColor: deviceColor(theme, v.deviceName) }]} />
          <Text style={[styles.historyMeta, { color: theme.colors.textMuted }]}>
            {`${formatDateTime(v.createdAt)} \u00b7 ${v.deviceName || 'Unknown device'}`}
          </Text>
        </TouchableOpacity>
      ))}
      <TouchableOpacity onPress={onSeeAll} activeOpacity={0.7}>
        <Text style={[styles.seeAll, { color: theme.colors.primary }]}>See all</Text>
      </TouchableOpacity>
    </View>
  )
}

function TabInfo({
  folderPath,
  createdText,
  lastEdit,
  lastDevice,
  wordCountValue,
  showMembers,
  members,
  onOpenFolderPicker,
  onOpenInvite,
  writable
}: {
  folderPath: string
  createdText: string
  lastEdit: string
  lastDevice: string
  wordCountValue: number
  showMembers: boolean
  members: MemberPerson[]
  onOpenFolderPicker: () => void
  onOpenInvite: () => void
  writable: boolean
}) {
  const theme = useTheme()
  const styles = useStyles(theme)
  return (
    <View style={styles.tabBody}>
      <View style={styles.details}>
        <Text style={[styles.detailLabel, { color: theme.colors.textMuted }]}>Folder</Text>
        <TouchableOpacity onPress={onOpenFolderPicker} disabled={!writable} activeOpacity={0.7}>
          <Text style={[styles.detailValue, { color: writable ? theme.colors.primary : theme.colors.text }]}>
            {folderPath}
          </Text>
        </TouchableOpacity>
        <Text style={[styles.detailLabel, { color: theme.colors.textMuted }]}>Created</Text>
        <Text style={[styles.detailValue, { color: theme.colors.text }]}>{createdText}</Text>
        <Text style={[styles.detailLabel, { color: theme.colors.textMuted }]}>Edited</Text>
        <Text style={[styles.detailValue, { color: theme.colors.text }]}>{lastEdit}</Text>
        <Text style={[styles.detailLabel, { color: theme.colors.textMuted }]}>Device</Text>
        <Text style={[styles.detailValue, { color: theme.colors.text }]}>{lastDevice}</Text>
        <Text style={[styles.detailLabel, { color: theme.colors.textMuted }]}>Words</Text>
        <Text style={[styles.detailValue, { color: theme.colors.text }]}>{wordCountValue}</Text>
      </View>
      {showMembers ? (
        <View style={styles.subsection}>
          <Text style={[styles.subsectionTitle, { color: theme.colors.textMuted }]}>Shared with</Text>
          {members.map((p) => (
            <View key={p.personId} style={styles.memberRow}>
              <View style={[styles.deviceDot, { backgroundColor: deviceColor(theme, p.personId) }]} />
              <Text style={[styles.memberName, { color: theme.colors.text }]}>
                {p.displayName || 'Unnamed'} {p.isMe ? '(you)' : ''}
              </Text>
            </View>
          ))}
          <TouchableOpacity onPress={onOpenInvite} activeOpacity={0.7}>
            <Text style={[styles.seeAll, { color: theme.colors.primary }]}>Share &amp; members</Text>
          </TouchableOpacity>
        </View>
      ) : null}
    </View>
  )
}

function ActionPill({
  icon,
  label,
  onPress,
  disabled,
  danger
}: {
  icon: React.ReactNode
  label: string
  onPress: () => void
  disabled?: boolean
  danger?: boolean
}) {
  const theme = useTheme()
  return (
    <TouchableOpacity
      style={[
        {
          flex: 1,
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 4,
          paddingVertical: spacing.md,
          borderRadius: corner.card,
          minHeight: 52
        },
        disabled ? { opacity: 0.4 } : undefined
      ]}
      onPress={onPress}
      disabled={disabled}
      activeOpacity={0.7}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: disabled === true }}
    >
      {icon}
      <Text
        style={{
          fontSize: textSize.small,
          fontWeight: textWeight.semibold,
          color: danger ? theme.colors.danger : theme.colors.text
        }}
      >
        {label}
      </Text>
    </TouchableOpacity>
  )
}

function AttachmentThumbnail({ att }: { att: AttachmentInfo }) {
  const theme = useTheme()
  if (att.thumb && att.mime.startsWith('image/')) {
    return <ImageIcon size={20} color={theme.colors.textMuted} />
  }
  if (att.mime.startsWith('image/')) {
    return <ImageIcon size={20} color={theme.colors.textMuted} />
  }
  return <FileText size={20} color={theme.colors.textMuted} />
}

function FolderPicker({
  open,
  currentFolderId,
  folders,
  onSelect,
  onClose
}: {
  open: boolean
  currentFolderId: string | null
  folders: Folder[]
  onSelect: (folderId: string) => void
  onClose: () => void
}) {
  const theme = useTheme()
  if (!open) return null
  return (
    <View
      style={[StyleSheet.absoluteFill, { backgroundColor: theme.colors.scrim, justifyContent: 'center', padding: 24 }]}
    >
      <View
        style={{
          backgroundColor: theme.colors.bgElevated,
          borderRadius: corner.card,
          borderWidth: 1,
          borderColor: theme.colors.border,
          padding: 16,
          gap: 4
        }}
      >
        <Text
          style={{
            fontSize: textSize.body,
            fontWeight: textWeight.semibold,
            color: theme.colors.text,
            marginBottom: 8
          }}
        >
          Move note
        </Text>
        <ScrollView style={{ maxHeight: 320 }}>
          {folders.map((f) => {
            const selected = f.folderId === currentFolderId
            return (
              <TouchableOpacity
                key={f.folderId}
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 8,
                  paddingVertical: 12,
                  borderBottomWidth: StyleSheet.hairlineWidth,
                  borderBottomColor: theme.colors.border
                }}
                onPress={() => {
                  onSelect(f.folderId)
                }}
                activeOpacity={0.7}
              >
                <Text style={{ fontSize: textSize.ui, color: theme.colors.text }}>📁 {f.name}</Text>
                {selected ? (
                  <Text style={{ color: theme.colors.primary, fontWeight: textWeight.semibold }}>· current</Text>
                ) : null}
              </TouchableOpacity>
            )
          })}
          {folders.length === 0 ? (
            <Text style={{ color: theme.colors.textMuted, paddingVertical: 12 }}>No other folders.</Text>
          ) : null}
        </ScrollView>
        <TouchableOpacity onPress={onClose} style={{ marginTop: 8, alignSelf: 'flex-end' }}>
          <Text style={{ color: theme.colors.primary, fontWeight: textWeight.semibold }}>Cancel</Text>
        </TouchableOpacity>
      </View>
    </View>
  )
}

function deviceColor(theme: Theme, id: string): string {
  let hash = 0
  for (let i = 0; i < id.length; i++) hash = id.charCodeAt(i) + ((hash << 5) - hash)
  const key = deviceColorIds[Math.abs(hash) % deviceColorIds.length]
  return theme.colors.devices[key]
}

function useStyles(theme: Theme) {
  return useMemo(
    () =>
      StyleSheet.create({
        root: {
          flex: 1
        },
        header: {
          flexDirection: 'row',
          alignItems: 'center',
          gap: 12,
          paddingHorizontal: 16,
          paddingVertical: spacing.md,
          borderBottomWidth: StyleSheet.hairlineWidth
        },
        back: {
          fontSize: textSize.body,
          fontWeight: textWeight.semibold
        },
        headerTitle: {
          flex: 1,
          minWidth: 0,
          fontSize: textSize.body,
          fontWeight: textWeight.semibold,
          textAlign: 'center'
        },
        headerSpacer: {
          width: 56
        },
        error: {
          paddingHorizontal: 16,
          paddingVertical: 8,
          fontSize: textSize.ui
        },
        tabBar: {
          flexDirection: 'row',
          borderBottomWidth: StyleSheet.hairlineWidth
        },
        tab: {
          flex: 1,
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 4,
          paddingVertical: spacing.md,
          borderBottomWidth: 2,
          borderBottomColor: 'transparent'
        },
        tabLabel: {
          fontSize: textSize.small,
          fontWeight: textWeight.semibold
        },
        scroll: {
          flex: 1
        },
        content: {
          paddingHorizontal: 16,
          paddingBottom: 24
        },
        tabBody: {
          gap: 12,
          paddingTop: 8
        },
        subsection: {
          gap: spacing.sm
        },
        subsectionTitle: {
          fontSize: textSize.small,
          fontWeight: textWeight.semibold,
          marginTop: 4
        },
        headingItem: {
          paddingVertical: 8,
          borderRadius: corner.control,
          minHeight: 44
        },
        headingText: {
          fontSize: textSize.body
        },
        linkItem: {
          flexDirection: 'row',
          alignItems: 'center',
          gap: spacing.md,
          paddingVertical: spacing.sm,
          minHeight: 44
        },
        avatar: {
          width: 28,
          height: 28,
          borderRadius: corner.pill,
          alignItems: 'center',
          justifyContent: 'center'
        },
        avatarText: {
          fontSize: textSize.ui,
          fontWeight: textWeight.semibold
        },
        linkMain: {
          flex: 1,
          minWidth: 0,
          gap: 2
        },
        linkName: {
          fontSize: textSize.body,
          fontWeight: textWeight.regular
        },
        linkExcerpt: {
          fontSize: textSize.small,
          lineHeight: 16
        },
        attachmentItem: {
          flexDirection: 'row',
          alignItems: 'center',
          gap: spacing.md,
          paddingVertical: spacing.sm,
          minHeight: 44
        },
        attachmentName: {
          flex: 1,
          minWidth: 0,
          fontSize: textSize.body
        },
        historyRow: {
          flexDirection: 'row',
          alignItems: 'center',
          gap: 8,
          paddingVertical: spacing.sm
        },
        deviceDot: {
          width: 8,
          height: 8,
          borderRadius: corner.control
        },
        historyMeta: {
          flex: 1,
          fontSize: textSize.ui
        },
        memberRow: {
          flexDirection: 'row',
          alignItems: 'center',
          gap: 8,
          paddingVertical: spacing.sm
        },
        memberName: {
          flex: 1,
          fontSize: textSize.body
        },
        seeAll: {
          fontSize: textSize.ui,
          fontWeight: textWeight.semibold,
          marginTop: spacing.sm
        },
        details: {
          gap: 8
        },
        detailLabel: {
          fontSize: textSize.small,
          marginTop: 4
        },
        detailValue: {
          fontSize: textSize.body,
          fontWeight: textWeight.regular
        },
        actionsRow: {
          flexDirection: 'row',
          borderTopWidth: StyleSheet.hairlineWidth,
          paddingHorizontal: 8,
          paddingBottom: 8
        },
        empty: {
          paddingVertical: 24,
          alignItems: 'center'
        },
        emptyText: {
          fontSize: textSize.body,
          textAlign: 'center'
        }
      }),
    []
  )
}
