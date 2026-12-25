import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import {
  aiProviders,
  checkResult,
  parseResult,
  type AiAction,
  type AiFolder,
  type AiResultCheck
} from '@peernotes/shared/ai'
import { ApiError, call } from '../../api'
import type { NoteEditorHandle } from '../../components/NoteEditor'
import { useToasts } from '../../hooks/useToasts'
import type { Folder, Note, Person, Space } from '../../types'
import {
  aiReady,
  createWritingConsent,
  sameAiNote,
  taskList,
  writingActions,
  writingEdit,
  writingInput,
  writingSnapshotMatches,
  type AiInfo,
  type AiNoteTarget
} from './ai-writing'

export type WritingPane = 'main' | 'side'

type Source = {
  note: Note
  editor: React.RefObject<NoteEditorHandle | null>
  title: React.RefObject<HTMLInputElement | null>
}

type Options = {
  activePane: WritingPane
  sources: Record<WritingPane, Source | null>
  space: Space | null
  writable: boolean
  folders: Folder[]
  openSettings: () => void
  flush: () => Promise<void>
  hasUnsent: (noteId: string) => boolean
  rename: (spaceId: string, noteId: string, name: string) => Promise<void>
  refresh: (target: AiNoteTarget) => void
}

type Session = {
  target: AiNoteTarget
  pane: WritingPane
  action: AiAction
  info: AiInfo
  body: string
  name: string
  folderId: string
  input: ReturnType<typeof writingInput> & { folders?: AiFolder[]; language?: string }
  requestId?: string
  applying?: boolean
  changed: boolean
  unsubscribe: () => void
}

export type WritingView =
  | { phase: 'language' | 'consent' | 'waiting' }
  | { phase: 'error'; message: string }
  | { phase: 'result'; result: AiResultCheck | null; folderName?: string; applying?: boolean; message?: string }

const changedMessage = 'This note changed. Run it again.'
const genericError = 'Could not complete the request. Try again.'
const languageKey = 'peernotes.ai-writing.language'

function readLocal(key: string): string {
  try {
    return localStorage.getItem(key) ?? ''
  } catch {
    return ''
  }
}

function writeLocal(key: string, value: string) {
  try {
    localStorage.setItem(key, value)
  } catch {
    /* Keep using the in-memory value. */
  }
}

export function useAiWriting(options: Options) {
  const latest = useRef(options)
  useLayoutEffect(() => {
    latest.current = options
  })
  const pending = useRef(0)
  const live = useRef<Session | null>(null)
  const [dialog, setDialog] = useState<{ session: Session; view: WritingView } | null>(null)
  const [menu, setMenu] = useState<{ pane: WritingPane; actions: AiAction[] } | null>(null)
  const [language, setLanguage] = useState(() => readLocal(languageKey))
  const [consent] = useState(() => createWritingConsent(readLocal, writeLocal))
  const snapshots = useRef(new Set<string>())
  const { add: addToast } = useToasts()

  const targetFor = useCallback((pane: WritingPane): AiNoteTarget | null => {
    const { space, sources } = latest.current
    const source = sources[pane]
    return space && source ? { spaceId: space.spaceId, noteId: source.note.noteId } : null
  }, [])

  const stop = useCallback((update = true) => {
    pending.current++
    const session = live.current
    live.current = null
    if (session?.requestId) void call('ai.cancel', { requestId: session.requestId }).catch(() => {})
    session?.unsubscribe()
    if (update) {
      setDialog(null)
      setMenu(null)
    }
  }, [])

  const closeMenu = useCallback(() => {
    pending.current++
    setMenu(null)
  }, [])

  const activeTarget = options.sources[options.activePane]?.note.noteId
  const spaceId = options.space?.spaceId
  const previousTarget = useRef({ activeTarget, pane: options.activePane, spaceId })
  useLayoutEffect(() => {
    const session = live.current
    if (
      session &&
      (session.pane !== options.activePane || !sameAiNote(session.target, targetFor(options.activePane)))
    ) {
      stop()
    }
    const previous = previousTarget.current
    if (
      previous.pane === options.activePane &&
      (previous.activeTarget !== activeTarget || previous.spaceId !== spaceId)
    ) {
      closeMenu()
    } else {
      setMenu((current) => (current?.pane === options.activePane && activeTarget ? current : null))
    }
    previousTarget.current = { activeTarget, pane: options.activePane, spaceId }
  }, [activeTarget, spaceId, options.activePane, closeMenu, stop, targetFor])

  useLayoutEffect(() => () => stop(false), [stop])

  function editorFor(target: AiNoteTarget): NoteEditorHandle | undefined {
    for (const source of Object.values(latest.current.sources)) {
      const editor = source?.editor.current
      if (editor?.spaceId === target.spaceId && editor.noteId === target.noteId) return editor
    }
  }

  function isLive(session: Session) {
    return (
      live.current === session &&
      latest.current.activePane === session.pane &&
      sameAiNote(session.target, targetFor(session.pane))
    )
  }

  function show(session: Session, view: WritingView) {
    if (isLive(session)) setDialog({ session, view })
  }

  function close() {
    const target = live.current?.target
    stop()
    if (target)
      requestAnimationFrame(() => {
        if (sameAiNote(target, targetFor(latest.current.activePane))) editorFor(target)?.focus()
      })
  }

  function setup() {
    stop()
    latest.current.openSettings()
  }

  async function getInfo(pane: WritingPane, target: AiNoteTarget | null) {
    if (!target) return
    const ticket = ++pending.current
    try {
      const info = await call<AiInfo>('ai.info')
      if (ticket !== pending.current || latest.current.activePane !== pane || !sameAiNote(target, targetFor(pane)))
        return
      if (!aiReady(info)) setup()
      else return info
    } catch {
      if (ticket === pending.current) addToast({ message: 'Could not open AI writing.' })
    }
  }

  async function openMenu(pane: WritingPane) {
    const info = await getInfo(pane, targetFor(pane))
    const editor = latest.current.sources[pane]?.editor.current
    if (!info || !editor) return
    const selection = editor.getSelection()
    setMenu({ pane, actions: writingActions(!!selection && selection.from !== selection.to) })
  }

  function choose(pane: WritingPane, action: AiAction, language?: string) {
    const target = targetFor(pane)
    requestAnimationFrame(() => {
      if (sameAiNote(target, targetFor(pane))) void start(pane, action, language)
    })
  }

  async function start(pane: WritingPane, action: AiAction, chosenLanguage?: string) {
    stop()
    const target = targetFor(pane)
    const info = await getInfo(pane, target)
    const source = latest.current.sources[pane]
    const editor = source?.editor.current
    if (!info || !target || !source || !editor || editor.spaceId !== target.spaceId || editor.noteId !== target.noteId)
      return
    const selection = editor.getSelection() ?? { from: 0, to: 0, text: '' }
    if (!writingActions(selection.from !== selection.to).includes(action)) return
    const body = editor.getText()
    const input: Session['input'] = writingInput(body, selection, action)
    if (action === 'folder') {
      input.folders = latest.current.folders
        .filter((folder) => !folder.deleted && folder.folderId !== source.note.folderId)
        .map(({ folderId, name }) => ({ id: folderId, name }))
    }

    const session: Session = {
      target,
      pane,
      action,
      info,
      body,
      input,
      name: source.title.current?.value ?? source.note.name,
      folderId: source.note.folderId,
      changed: false,
      unsubscribe: editor.subscribeInfo((event) => {
        if (event === 'change') session.changed = true
      })
    }
    live.current = session

    if (!input.text.trim()) {
      show(session, { phase: 'error', message: 'Select or write some text first.' })
    } else if (action === 'folder' && !input.folders?.length) {
      show(session, { phase: 'result', result: null })
    } else if (action === 'translate' && !chosenLanguage) {
      show(session, { phase: 'language' })
    } else {
      await prepare(session, chosenLanguage)
    }
  }

  async function prepare(session: Session, chosenLanguage?: string) {
    if (!isLive(session)) return
    if (chosenLanguage) {
      session.input.language = chosenLanguage
      setLanguage(chosenLanguage)
      writeLocal(languageKey, chosenLanguage)
    }
    const space = latest.current.space
    if (space?.kind === 'shared' && !consent.has(session.target.spaceId, session.info)) {
      show(session, { phase: 'waiting' })
      try {
        const count =
          space.memberCount ??
          (
            await call<{ persons: Person[] }>('members.list', {
              spaceId: space.spaceId
            })
          ).persons.filter(({ status }) => status === 'active').length
        if (!isLive(session)) return
        if (count > 1) {
          show(session, { phase: 'consent' })
          return
        }
      } catch {
        show(session, { phase: 'error', message: 'Could not check who shares this space. Try again.' })
        return
      }
    }
    await send(session)
  }

  async function send(session: Session, accept = false) {
    if (!isLive(session) || session.requestId) return
    const requestId = crypto.randomUUID()
    session.requestId = requestId
    show(session, { phase: 'waiting' })
    try {
      const info = await call<AiInfo>('ai.info')
      if (!isLive(session)) return
      if (
        !aiReady(info) ||
        info.provider !== session.info.provider ||
        (info.provider === 'chatgpt' && info.chatgpt?.activeId !== session.info.chatgpt?.activeId) ||
        info.baseUrl !== session.info.baseUrl ||
        info.model !== session.info.model
      ) {
        show(session, { phase: 'error', message: 'AI writing settings changed. Try again.' })
        return
      }
      if (accept) consent.remember(session.target.spaceId, info)
      const { action, input } = session
      const { text, folders, language } = input
      const response = await call<string>('ai.run', {
        ...session.target,
        action,
        text,
        folders,
        language,
        requestId,
        ...(info.provider === 'chatgpt' && { account: info.chatgpt?.activeId })
      })
      if (!isLive(session)) return
      const parsed = parseResult(action, response, input)
      const folderName = action === 'folder' ? folders?.find(({ id }) => id === parsed)?.name : undefined
      const result = parsed === null ? null : checkResult(text, parsed, action)
      show(session, { phase: 'result', result, folderName })
    } catch (error) {
      show(session, { phase: 'error', message: error instanceof ApiError ? error.message : genericError })
    } finally {
      session.requestId = undefined
    }
  }

  function stillCurrent(session: Session) {
    const editor = editorFor(session.target)
    const source = latest.current.sources[session.pane]
    return (
      isLive(session) &&
      latest.current.writable &&
      writingSnapshotMatches(session, {
        body: editor?.getText(),
        name: source?.title.current?.value ?? source?.note.name,
        folderId: source?.note.folderId
      })
    )
  }

  async function apply(session: Session, view: Extract<WritingView, { phase: 'result' }>) {
    if (!view.result || session.applying || !isLive(session) || !latest.current.writable) return
    const { action, target, body, input } = session
    const value = action === 'tasks' ? taskList(view.result.text) : view.result.text
    if (!value) return
    if (!stillCurrent(session)) {
      show(session, { ...view, message: changedMessage })
      return
    }
    session.applying = true
    show(session, { ...view, applying: true, message: undefined })
    const id = target.spaceId + ':' + target.noteId
    let versionFailed = false
    try {
      // Read the persisted note after flushing. A remote edit may already be
      // saved even if its editor update has not been delivered yet.
      let saved: Note | undefined
      try {
        await latest.current.flush()
        if (!latest.current.hasUnsent(target.noteId)) {
          saved = await call<Note>('notes.get', { ...target, commitPending: true })
        }
      } catch {
        // The live editor still guards the local edit if the snapshot fails.
      }
      if (saved && (saved.deleted || !writingSnapshotMatches(session, saved))) {
        show(session, { ...view, message: changedMessage })
        return
      }
      if (!snapshots.current.has(id)) {
        versionFailed = !saved
        if (saved && stillCurrent(session)) {
          try {
            await call('notes.saveVersion', { ...target, label: 'Before AI writing' })
            snapshots.current.add(id)
          } catch {
            versionFailed = true
          }
        }
      }
      if (!stillCurrent(session)) {
        show(session, { ...view, message: changedMessage })
        return
      }

      let undo: () => Promise<void>
      if (action === 'title' || action === 'folder') {
        if (!saved) {
          show(session, { ...view, message: 'Could not check the saved note. Try again.' })
          return
        }
        const rename = action === 'title'
        if (!rename && !latest.current.folders.some((folder) => !folder.deleted && folder.folderId === value)) {
          show(session, { ...view, message: 'This folder is no longer available. Run it again.' })
          return
        }
        const change = (next: string) =>
          rename
            ? latest.current.rename(target.spaceId, target.noteId, next)
            : call('notes.move', { ...target, folderId: next })
        await change(value)
        latest.current.refresh(target)
        undo = async () => {
          const note = await call<Note>('notes.get', target)
          if (note.deleted || (rename ? note.name : note.folderId) !== value) throw new Error(changedMessage)
          await change(rename ? session.name : session.folderId)
          latest.current.refresh(target)
        }
      } else {
        const edit = writingEdit(body, input, action, value)
        const editor = editorFor(target)
        if (!editor?.applyAiEdit(edit)) {
          show(session, { ...view, message: changedMessage })
          return
        }
        editor.flush()
        undo = async () => {
          const original = editorFor(target)
          if (!original) {
            await call('notes.updateText', { ...target, text: edit.expected, expectedText: edit.insert })
            return
          }
          if (
            original.getText() !== edit.insert ||
            !original.applyAiEdit({ from: 0, to: edit.insert.length, expected: edit.insert, insert: edit.expected })
          ) {
            throw new Error(changedMessage)
          }
          original.flush()
        }
      }
      if (isLive(session)) close()
      addToast({
        message: versionFailed ? 'Applied. Could not save a version.' : 'Applied to the note.',
        durationMs: 6000,
        action: {
          label: 'Undo',
          onClick: () => {
            void undo().catch((error: unknown) =>
              addToast({
                message:
                  error instanceof Error &&
                  (error.message === changedMessage || (error instanceof ApiError && error.code === 'CONFLICT'))
                    ? changedMessage
                    : 'Could not undo this change.'
              })
            )
          }
        }
      })
    } catch {
      show(session, { ...view, message: 'Could not apply this change. Try again.' })
    } finally {
      session.applying = false
    }
  }

  return {
    menu,
    openMenu,
    closeMenu,
    choose,
    start,
    dialog,
    close,
    language,
    apply,
    providerName: dialog ? aiProviders[dialog.session.info.provider].label : '',
    translate: (value: string) => {
      if (dialog) void prepare(dialog.session, value)
    },
    accept: () => {
      if (dialog) void send(dialog.session, true)
    },
    retry: () => {
      if (dialog) void start(dialog.session.pane, dialog.session.action, dialog.session.input.language)
    }
  }
}
