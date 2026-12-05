import React, { useCallback, useMemo, useState } from 'react'
import { ScrollView, Text, TouchableOpacity, View } from 'react-native'
import type { PanResponderInstance } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { ChevronRight, ChevronsDown, ChevronsUp, Folder as FolderIcon, X } from 'lucide-react-native'

import { DETAILS_INITIAL_TAB, NOTE_INFO_TAB_LABELS, NOTE_INFO_TABS, type NoteInfoTab } from '../../sheetState'
import { useTheme } from '../../theme'
import { useNav } from '../../nav'
import { useNoteInfo } from './useNoteInfo'
import {
  AttachmentRow,
  DetailRow,
  Empty,
  FolderPicker,
  HistoryRow,
  InfoActions,
  LinkRow,
  OutlineRow,
  SectionTitle,
  TextButton,
  styles
} from './NoteInfoRows'

export interface NoteInfoPanelProps {
  spaceId: string
  noteId: string
  onClose?: () => void
  onAfterDelete?: () => void
  edges?: ('top' | 'right' | 'bottom' | 'left')[]
  openMode?: 'push' | 'replace'
  onJumpToLine?: (line: number) => void
  closeLabel?: string
  initialTab?: NoteInfoTab
  activeTab?: NoteInfoTab
  onChangeTab?: (tab: NoteInfoTab) => void
  pane?: boolean
  dragHandlers?: PanResponderInstance['panHandlers']
  expanded?: boolean
  onToggleExpand?: () => void
}

export function NoteInfoPanel({
  spaceId,
  noteId,
  onClose,
  onAfterDelete,
  edges = ['top', 'left', 'right'],
  openMode,
  onJumpToLine,
  closeLabel = 'Close details',
  initialTab = DETAILS_INITIAL_TAB,
  activeTab: controlledTab,
  onChangeTab,
  pane,
  dragHandlers,
  expanded,
  onToggleExpand
}: NoteInfoPanelProps) {
  const { colors } = useTheme()
  const nav = useNav()
  const [internalTab, setInternalTab] = useState(initialTab)
  const activeTab = controlledTab ?? internalTab
  const {
    note,
    space,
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

  const outgoing = useMemo(() => linkedNotes.filter((item) => item.direction === 'out'), [linkedNotes])
  const incoming = useMemo(() => linkedNotes.filter((item) => item.direction === 'in'), [linkedNotes])
  const firstOutlineLevel = useMemo(
    () => headings.reduce((min, heading) => Math.min(min, heading.level), 6),
    [headings]
  )
  const jump = useCallback(
    (line: number) => {
      if (onJumpToLine) onJumpToLine(line)
      else nav.replace('editor', { spaceId, noteId, scrollTo: line })
    },
    [nav, noteId, onJumpToLine, spaceId]
  )
  const openRevision = useCallback(
    (versionId: string) => {
      nav.push('revision', { spaceId, noteId, versionId })
    },
    [nav, noteId, spaceId]
  )

  const ExpandIcon = expanded ? ChevronsDown : ChevronsUp

  return (
    <SafeAreaView edges={edges} style={styles.root}>
      <View
        style={[styles.header, { borderColor: colors.border, backgroundColor: pane ? colors.paper2 : colors.paper }]}
        {...dragHandlers}
      >
        {pane ? null : <View style={[styles.handle, { backgroundColor: colors.borderStrong }]} />}
        <View style={[styles.headerRow, pane && styles.paneHeader]}>
          <Text accessibilityRole="header" style={[styles.title, { color: colors.text }]}>
            Details
          </Text>
          {onToggleExpand ? (
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel={expanded ? 'Collapse details' : 'Expand details'}
              accessibilityState={{ expanded: !!expanded }}
              style={styles.iconButton}
              onPress={onToggleExpand}
            >
              <ExpandIcon color={colors.text} size={20} />
            </TouchableOpacity>
          ) : null}
          {onClose ? (
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel={closeLabel}
              style={styles.iconButton}
              onPress={onClose}
            >
              <X color={colors.text} size={20} />
            </TouchableOpacity>
          ) : null}
        </View>
      </View>

      <View style={[styles.tabBar, { borderColor: colors.border }]} accessibilityRole="tablist">
        {NOTE_INFO_TABS.map((tab) => {
          const selected = activeTab === tab
          return (
            <TouchableOpacity
              key={tab}
              style={[styles.tab, { borderColor: selected ? colors.accent : colors.paper }]}
              accessibilityRole="tab"
              accessibilityLabel={NOTE_INFO_TAB_LABELS[tab]}
              accessibilityState={{ selected }}
              onPress={() => {
                setInternalTab(tab)
                onChangeTab?.(tab)
              }}
            >
              <Text
                style={[
                  styles.secondary,
                  { color: selected ? colors.text : colors.textMuted, textAlign: 'center' },
                  selected && styles.semibold
                ]}
              >
                {NOTE_INFO_TAB_LABELS[tab]}
              </Text>
            </TouchableOpacity>
          )
        })}
      </View>

      <ScrollView key={activeTab} style={styles.root} contentContainerStyle={styles.content}>
        {error ? (
          <Text accessibilityRole="alert" style={[styles.secondary, styles.message, { color: colors.danger }]}>
            {error}
          </Text>
        ) : null}
        {activeTab === 'outline' ? (
          headings.length ? (
            headings.map((heading) => (
              <OutlineRow
                key={heading.line}
                heading={heading}
                indent={heading.level - firstOutlineLevel}
                onPress={jump}
              />
            ))
          ) : (
            <Empty>No headings yet.</Empty>
          )
        ) : null}
        {activeTab === 'links' ? (
          <>
            {outgoing.length > 0 ? (
              <>
                <SectionTitle count={outgoing.length}>Links from this note</SectionTitle>
                {outgoing.map((item) => (
                  <LinkRow key={item.name} item={item} onPress={openWikilink} />
                ))}
              </>
            ) : null}
            {incoming.length > 0 ? (
              <>
                <SectionTitle count={incoming.length}>Mentioned in</SectionTitle>
                {incoming.map((item) => (
                  <LinkRow key={item.noteId ?? item.name} item={item} onPress={openWikilink} />
                ))}
              </>
            ) : null}
            {attachments.length > 0 ? (
              <>
                <SectionTitle>Photos and files</SectionTitle>
                {attachments.map((attachment) => (
                  <AttachmentRow
                    key={attachment.hash}
                    attachment={attachment}
                    onOpen={openAttachment}
                    onRemove={removeAttachment}
                    writable={writable}
                  />
                ))}
              </>
            ) : null}
            {linkedNotes.length === 0 && attachments.length === 0 ? <Empty>No links or attachments.</Empty> : null}
          </>
        ) : null}
        {activeTab === 'history' ? (
          history.length ? (
            <>
              {history.slice(0, 10).map((version) => (
                <HistoryRow key={version.versionId} version={version} onPress={openRevision} />
              ))}
              <TextButton label="See all" onPress={() => nav.push('history', { spaceId, noteId })} />
            </>
          ) : (
            <Empty>No history yet.</Empty>
          )
        ) : null}
        {activeTab === 'info' ? (
          <>
            <TouchableOpacity
              style={styles.row}
              disabled={!writable}
              accessibilityRole="button"
              accessibilityLabel={`Move note. Folder: ${folderPath}`}
              accessibilityState={{ disabled: !writable }}
              onPress={startFolderPicker}
            >
              <FolderIcon size={20} color={colors.textMuted} />
              <Text style={[styles.body, styles.grow, { color: colors.text }]}>{folderPath}</Text>
              {writable ? <ChevronRight size={16} color={colors.textMuted} /> : null}
            </TouchableOpacity>
            <DetailRow label="Words" value={wordCountValue} />
            <DetailRow label="Created" value={createdText} />
            <DetailRow label="Edited" value={lastEdit} />
            <DetailRow label="Last device" value={lastDevice} />
            {showMembers ? (
              <>
                <SectionTitle>Who has access</SectionTitle>
                {members.map((person) => (
                  <DetailRow
                    key={person.personId}
                    label={person.owner ? 'Owner' : person.role.charAt(0).toUpperCase() + person.role.slice(1)}
                    value={person.isMe ? 'You' : person.displayName || 'Unnamed'}
                    deviceId={person.personId}
                  />
                ))}
                <TextButton label="Share & members" onPress={() => nav.push('members', { spaceId })} />
              </>
            ) : null}
            {space?.kind === 'personal' ? (
              <>
                <SectionTitle>Who has access</SectionTitle>
                <DetailRow label="Personal" value="Only you" />
              </>
            ) : null}
            {attachments.length > 0 ? (
              <>
                <SectionTitle>Attachments</SectionTitle>
                {attachments.map((attachment) => (
                  <AttachmentRow
                    key={attachment.hash}
                    attachment={attachment}
                    onOpen={openAttachment}
                    onRemove={removeAttachment}
                    writable={writable}
                  />
                ))}
              </>
            ) : null}
            <InfoActions
              writable={writable}
              onShare={shareNote}
              onMove={startFolderPicker}
              onExport={exportNote}
              onDelete={() => deleteNote(onAfterDelete)}
            />
          </>
        ) : null}
      </ScrollView>

      {note && moveFoldersOpen ? (
        <FolderPicker
          folders={folders.filter((folder) => folder.folderId !== note.folderId)}
          onSelect={(folderId) => {
            void moveNote(folderId)
            setMoveFoldersOpen(false)
          }}
          onClose={() => setMoveFoldersOpen(false)}
        />
      ) : null}
    </SafeAreaView>
  )
}
