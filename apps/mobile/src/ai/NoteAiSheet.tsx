import React, { useLayoutEffect, useRef, useState } from 'react'
import {
  ActivityIndicator,
  AppState,
  Keyboard,
  Platform,
  StyleSheet,
  Text,
  TextInput,
  ToastAndroid
} from 'react-native'
import * as Clipboard from 'expo-clipboard'
import { Check, ClipboardCopy, RotateCcw, Sparkles, X } from 'lucide-react-native'
import {
  AiError,
  aiActions,
  aiProviders,
  buildPrompt,
  checkResult,
  parseResult,
  splitAiFrontMatter,
  type AiAction
} from '@peernotes/shared/ai'
import { call } from '../api'
import { canWrite } from '../canWrite'
import { ActionPanel, ActionRow } from '../components/NoteActionsSheet'
import { folderTrail, indexFolderTree } from '../folderTree'
import { useNav } from '../nav'
import { useTheme } from '../theme'
import { radii, space, type } from '../theme/tokens'
import type { Folder, Note, Space } from '../types'
import type { useAiEditorBridge } from './editorBridge'
import { assertCurrent, availableActions, noteEdit, staleNote, textForAction, type NoteSnapshot } from './note'
import { hasAiConsent, recordAiConsent, runWriting, useWritingSettings, writingError, writingReady } from './settings'

type Choice = { action: AiAction; language?: string }
type Result = {
  text: string
  preview: string
  frontMatter: string
  folderId?: string
  missing: boolean
  newLinks: boolean
}
type Stage =
  | { kind: 'opening' }
  | { kind: 'actions' }
  | { kind: 'language' }
  | { kind: 'consent'; choice: Choice }
  | { kind: 'working' }
  | { kind: 'result'; choice: Choice; result: Result }
  | { kind: 'error'; message: string; retry?: Choice }

type Props = {
  spaceId: string
  noteId: string
  writable: boolean
  shared: boolean
  reading: boolean
  bridge: ReturnType<typeof useAiEditorBridge>
  currentTitle: () => string
  flushNote: () => Promise<boolean>
  onMetadata: (changes: { name?: string; folderId?: string }) => void
  onClose: () => void
}

export function NoteAiSheet({
  spaceId,
  noteId,
  writable,
  shared,
  reading,
  bridge,
  currentTitle,
  flushNote,
  onMetadata,
  onClose
}: Props) {
  const { colors } = useTheme()
  const nav = useNav()
  const [settings] = useWritingSettings()
  const [stage, setStage] = useState<Stage>({ kind: 'opening' })
  const [language, setLanguage] = useState('')
  const [applying, setApplying] = useState(false)
  const [feedback, setFeedback] = useState('')
  const [snapshot, setSnapshot] = useState<NoteSnapshot | null>(null)
  const lifetime = useRef<AbortController | null>(null)
  const working = useRef(false)
  const generating = useRef(false)
  const editable = useRef(writable)
  editable.current = writable
  const ids = { spaceId, noteId }

  const readNote = async (signal: AbortSignal) => {
    if (signal.aborted) return null
    const saved = await call<Note>('notes.get', ids)
    if (signal.aborted || saved.deleted) return null
    const editor = await bridge.snapshot(signal)
    if (!editor) return null
    return {
      ...editor,
      selection: reading ? { from: 0, to: 0, text: '' } : editor.selection,
      name: currentTitle(),
      folderId: saved.folderId,
      savedName: saved.name,
      savedBody: saved.body
    }
  }

  useLayoutEffect(() => {
    const controller = new AbortController()
    lifetime.current = controller
    const appState = AppState.addEventListener('change', (state) => {
      if (state === 'background' && generating.current && !controller.signal.aborted) {
        controller.abort()
        setStage({ kind: 'error', message: 'Request cancelled while the app was in the background.' })
      }
    })
    void (async () => {
      try {
        if (!(await writingReady(settings))) {
          if (!controller.signal.aborted) {
            onClose()
            nav.push('settings', { page: 'ai' })
          }
          return
        }
        if (controller.signal.aborted) return
        if (!(await flushNote())) throw new AiError('SERVER', 'The editor did not finish saving. Try again.')
        if (controller.signal.aborted) return
        const initial = await readNote(controller.signal)
        if (controller.signal.aborted) return
        if (!initial) throw new AiError('CANCELLED', 'The editor is still opening. Try again.')
        setSnapshot(initial)
        setStage({ kind: 'actions' })
      } catch (error) {
        if (!controller.signal.aborted) setStage({ kind: 'error', message: writingError(error) })
      }
    })()
    return () => {
      appState.remove()
      controller.abort()
    }
    // This sheet is keyed to the route and the WebView that supplied its snapshot.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const close = () => {
    if (applying) return
    lifetime.current?.abort()
    Keyboard.dismiss()
    onClose()
  }

  const run = async (choice: Choice, approved = false) => {
    const signal = lifetime.current?.signal
    if (!snapshot || !signal || signal.aborted || working.current) return
    working.current = true
    generating.current = true
    setFeedback('')
    setStage({ kind: 'working' })
    try {
      const { action } = choice
      const text = textForAction(snapshot, action)
      const folders = action === 'folder' ? await call<Folder[]>('folders.list', { spaceId }) : []
      if (signal.aborted) return
      const { byId } = indexFolderTree(folders)
      const offered = [...byId.values()]
        .filter((folder) => folder.folderId !== snapshot.folderId)
        .map((folder) => ({
          id: folder.folderId,
          name:
            folderTrail(byId, folder.folderId)
              .map((item) => item.name)
              .join(' › ') || folder.name
        }))
      if (action === 'folder' && offered.length === 0) throw new AiError('EMPTY', 'There are no other folders.')
      const input = { text, folders: offered, language: choice.language }
      if (shared && !hasAiConsent(spaceId, settings)) {
        if (approved) {
          await recordAiConsent(spaceId, settings)
        } else {
          const { persons } = await call<{ persons: { status: string; isMe?: boolean }[] }>('members.list', { spaceId })
          if (signal.aborted) return
          if (persons.some((person) => person.status === 'active' && !person.isMe)) {
            setStage({ kind: 'consent', choice })
            return
          }
        }
      }
      const before = await readNote(signal)
      if (signal.aborted) return
      assertCurrent(snapshot, before)
      const access = await call<{ folderIds: string[] }>('privacy.writing', { spaceId, noteId, text }).catch(() => null)
      if (!access)
        throw new AiError('SERVER', 'AI writing is unavailable for private notes or text containing internal links.')
      if (signal.aborted) return
      input.folders = offered.filter((f) => access.folderIds.includes(f.id))
      if (action === 'folder' && !input.folders.length)
        throw new AiError('EMPTY', 'There are no other available folders.')
      // A session refresh or provider retry can outlive a privacy change.
      const checkAccess = async () => {
        const current = await call<{ folderIds: string[] }>('privacy.writing', { spaceId, noteId, text }).catch(
          () => null
        )
        if (!current || input.folders.some((folder) => !current.folderIds.includes(folder.id)))
          throw new AiError('CANCELLED', 'AI access changed. Run it again.')
      }
      const response = await runWriting(settings, buildPrompt(action, input), signal, checkAccess)
      if (signal.aborted) return
      const after = await readNote(signal)
      if (signal.aborted) return
      assertCurrent(snapshot, after)
      const parsed = parseResult(action, response, input)
      const frontMatter = splitAiFrontMatter(text).frontMatter
      const checked = parsed !== null ? checkResult(text, parsed, action) : null
      const folderId = action === 'folder' ? (parsed ?? undefined) : undefined
      const preview =
        action === 'folder'
          ? (offered.find((folder) => folder.id === folderId)?.name ?? 'No folder suggested.')
          : (checked?.text.slice(action === 'title' ? 0 : frontMatter.length) ?? '')
      setStage({
        kind: 'result',
        choice,
        result: {
          text: checked?.text ?? '',
          preview,
          frontMatter,
          folderId,
          missing: !!checked?.missing.length,
          newLinks: !!checked?.newLinks.length
        }
      })
    } catch (error) {
      if (!signal.aborted) {
        const message = writingError(error)
        setStage({ kind: 'error', message, retry: message === staleNote ? undefined : choice })
      }
    } finally {
      generating.current = false
      working.current = false
    }
  }

  const apply = async (choice: Choice, result: Result) => {
    const signal = lifetime.current?.signal
    if (!signal || signal.aborted || !snapshot || !editable.current || working.current) return
    working.current = true
    setApplying(true)
    setFeedback('')
    const versionKey = JSON.stringify([spaceId, noteId])
    try {
      if (!(await flushNote())) throw new AiError('SERVER', 'The editor did not finish saving. Try again.')
      if (signal.aborted || !editable.current) return
      const spaces = await call<Space[]>('spaces.list')
      if (signal.aborted || !editable.current) return
      if (!canWrite(spaces.find((space) => space.spaceId === spaceId))) {
        throw new AiError('CANCELLED', 'This space is read-only.')
      }
      const ensureCurrent = async () => {
        const current = await readNote(signal)
        if (signal.aborted || !editable.current) return false
        assertCurrent(snapshot, current)
        if (current?.savedBody !== snapshot.text || current.savedName !== snapshot.name) {
          throw new AiError('CANCELLED', staleNote)
        }
        return true
      }
      if (!(await ensureCurrent())) return
      if (!versionedNotes.has(versionKey)) {
        await call('notes.saveVersion', { ...ids, label: 'Before AI writing' })
        versionedNotes.add(versionKey)
        if (!(await ensureCurrent())) return
      }
      if (choice.action === 'title') {
        await call('notes.rename', { ...ids, name: result.text })
        if (!signal.aborted) onMetadata({ name: result.text })
      } else if (choice.action === 'folder' && result.folderId) {
        await call('notes.move', { ...ids, folderId: result.folderId })
        if (!signal.aborted) onMetadata({ folderId: result.folderId })
      } else if (!(await bridge.apply(noteEdit(snapshot, choice.action, result.text, result.frontMatter), signal))) {
        throw new AiError('CANCELLED', staleNote)
      }
      if (!signal.aborted) {
        if (Platform.OS === 'android') ToastAndroid.show('Applied', ToastAndroid.SHORT)
        onClose()
      }
    } catch (error) {
      if (!signal.aborted) {
        const message = writingError(error)
        if (message === staleNote) setStage({ kind: 'error', message })
        else setFeedback(message)
      }
    } finally {
      working.current = false
      if (!signal.aborted) setApplying(false)
    }
  }

  const message = [styles.message, { color: colors.text }]
  return (
    <ActionPanel title="AI writing" closeLabel="Close AI writing" onClose={close}>
      {(stage.kind === 'opening' || stage.kind === 'working') && (
        <ActivityIndicator
          accessibilityLabel={stage.kind === 'opening' ? 'Opening AI writing' : 'Waiting for the provider'}
          color={colors.accent}
          style={styles.message}
        />
      )}
      {stage.kind === 'actions' &&
        snapshot &&
        availableActions(snapshot).map((action) => (
          <ActionRow
            key={action}
            label={aiActions[action].label}
            icon={Sparkles}
            onPress={() => {
              if (action === 'translate') setStage({ kind: 'language' })
              else void run({ action })
            }}
          />
        ))}
      {stage.kind === 'language' && (
        <>
          <TextInput
            accessibilityLabel="Target language"
            placeholder="Target language"
            placeholderTextColor={colors.textHint}
            value={language}
            onChangeText={setLanguage}
            maxLength={80}
            style={[styles.input, { color: colors.text, borderColor: colors.borderStrong }]}
          />
          <ActionRow
            label="Translate"
            icon={Sparkles}
            disabled={!language.trim()}
            onPress={() => {
              Keyboard.dismiss()
              void run({ action: 'translate', language })
            }}
          />
        </>
      )}
      {stage.kind === 'consent' && (
        <>
          <Text style={message}>
            {`Notes from this space will be sent to ${aiProviders[settings.provider].label}. Other people wrote some of this.`}
          </Text>
          <ActionRow label="Continue" icon={Check} onPress={() => void run(stage.choice, true)} />
        </>
      )}
      {stage.kind === 'result' && (
        <>
          {stage.result.missing && (
            <Text accessibilityRole="alert" style={message}>
              Some links, images, attachments, code or checkboxes changed or are missing.
            </Text>
          )}
          {stage.result.newLinks && (
            <Text accessibilityRole="alert" style={message}>
              This suggestion adds links. Review them before applying.
            </Text>
          )}
          <Text style={message} selectable>
            {stage.result.preview}
          </Text>
          {feedback !== '' && (
            <Text accessibilityLiveRegion="polite" style={message}>
              {feedback}
            </Text>
          )}
          {!writable && <Text style={message}>This space is read-only.</Text>}
          <ActionRow
            label={applying ? 'Applying…' : 'Apply'}
            icon={Check}
            disabled={!writable || applying || (stage.choice.action === 'folder' && !stage.result.folderId)}
            onPress={() => void apply(stage.choice, stage.result)}
          />
          <ActionRow
            label="Copy"
            icon={ClipboardCopy}
            disabled={applying}
            onPress={() => {
              void Clipboard.setStringAsync(stage.result.preview).then(
                (ok) => setFeedback(ok ? 'Copied' : 'Could not copy the suggestion.'),
                () => setFeedback('Could not copy the suggestion.')
              )
            }}
          />
          <ActionRow label="Try again" icon={RotateCcw} disabled={applying} onPress={() => void run(stage.choice)} />
        </>
      )}
      {stage.kind === 'error' && (
        <>
          <Text accessibilityRole="alert" style={message}>
            {stage.message}
          </Text>
          {stage.retry && (
            <ActionRow
              label="Try again"
              icon={RotateCcw}
              onPress={() => {
                if (stage.retry) void run(stage.retry)
              }}
            />
          )}
        </>
      )}
      <ActionRow label="Cancel" icon={X} disabled={applying} onPress={close} />
    </ActionPanel>
  )
}

const versionedNotes = new Set<string>()

const styles = StyleSheet.create({
  message: { fontSize: type.body, paddingHorizontal: space.lg, paddingVertical: space.sm },
  input: {
    fontSize: type.body,
    minHeight: space.xxxl,
    margin: space.lg,
    paddingHorizontal: space.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radii.control
  }
})
