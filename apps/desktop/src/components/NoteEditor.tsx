import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent
} from 'react'
import { ChevronDown, ChevronUp, X } from 'lucide-react'
import * as Y from 'yjs'
import * as b4a from 'b4a'
import {
  applyFormat,
  createEditor,
  fileToImageFile,
  EditorHandle,
  EditorMode,
  MAX_ATTACHMENT_BYTES,
  runFormatCommand,
  splitWikilinkTarget,
  type AiEdit,
  type EditorContext,
  type EditorSelection,
  type EditorPosition,
  type EmbedAttachment,
  type FormatCommand,
  type FormatKind,
  type FindDirection,
  type FindOptions,
  type FindResult,
  type WritingFocus,
  type WritingStatistics
} from '@peernotes/editor'
import { extractHeadings } from '@peernotes/shared/note-info'
import { isMacPlatform } from '../commands'
import { loadNotePosition, saveNotePosition } from '../note-position'
import { useSetting } from '../settings-runtime'
import type { Note, NoteSummary } from '../types'
import { ApiError, call, onEvent } from '../api'
import { useToasts } from '../hooks/useToasts'
import { Preview } from './Preview'
import { Modal } from './Modal'
import { imageDownloadName } from './image-file-name'

async function insertEditorImage(editor: EditorHandle, file: File): Promise<void> {
  editor.insertImageFile(await fileToImageFile(file))
}

type NoteInfoEvent = 'change' | 'position'

export interface NoteEditorHandle {
  readonly noteId: string
  readonly spaceId?: string
  /** Apply a remote Yjs update (base64). */
  applyRemoteUpdate(updateB64: string): void
  encodeStateVector(): string
  reload(stateB64: string, pendingUpdates: string[]): void
  /** Apply a remote awareness update (base64). */
  applyPresence(update: string): void
  /** Current editor text. */
  getText(): string
  getSelection(): EditorSelection | undefined
  applyAiEdit(edit: AiEdit): boolean
  getOutlineLine(): number
  subscribeInfo(listener: (event: NoteInfoEvent) => void): () => void
  /** Flush any pending debounced onChange so the host can save immediately. */
  flush(): void
  /** Focus the editor. */
  focus(): void
  openFind(): void
  /** True when keyboard focus is inside the editor. */
  hasFocus(): boolean
  /** Toggle a Markdown format (bold, heading, task, ...) on the selection. */
  format(kind: FormatKind): void
  /** Run an editor formatting command (including ones not in FormatKind, e.g. insertText). */
  run(command: string, arg?: string): void
  /** Insert an image file through the editor's own path (scaling, dimensions, upload). */
  insertImage(file: File): Promise<void>
  /** Move the caret to the start of the given 1-based line and scroll it into view. */
  scrollToLine(line: number): void
}

export interface NoteWritingStats extends WritingStatistics {
  noteId: string
  spaceId?: string
}

interface NoteEditorProps {
  title: string
  titleInputRef: React.RefObject<HTMLInputElement | null>
  initialText: string
  /**
   * Base64 Yjs state of the note from the backend (`notes.get` → `ydoc`). The
   * editor's Y.Doc MUST be built from this (not from plain text) so local
   * edits merge with the backend's history instead of duplicating it.
   * `initialText` is only a fallback when the backend sent no state.
   */
  initialState?: string
  /**
   * Id of the note this editor instance was created for. Bound once at
   * creation: every save is reported with THIS id, never the id of whichever
   * note happens to be selected when the debounce fires.
   */
  noteId: string
  /**
   * Called ~50 ms after local edits (and synchronously on flush / unmount)
   * with a base64 incremental Yjs update plus the bound note and space ids.
   */
  onChange: (updateB64: string, noteId: string, spaceId?: string) => void | Promise<void>
  mode?: EditorMode
  focusOnMount?: boolean
  /** Find keys are window-wide: in split view only the pane in use answers them. */
  shortcuts?: boolean
  disabled?: boolean
  /** Called when the user Ctrl/Cmd+clicks a `[[wikilink]]`. `target` may include `#heading`. */
  onOpenWikilink?: (target: string) => void
  /** Called when the user Ctrl/Cmd+clicks an external `[link](url)`. */
  onOpenLink?: (href: string) => void
  /**
   * Note titles offered by the `[[` autocomplete (titles of the notes in the
   * current space). Called each time the menu opens.
   * App.tsx passes the titles of every note in the open space.
   */
  getNoteTitles?: () => Promise<string[]> | string[]
  /**
   * Space id for resolving `attachment:<hash>` references. When omitted the
   * editor shows placeholders but never attempts to load them.
   */
  spaceId?: string
  /** Called when the editor's cursor context (list, heading, code, selection, undo/redo) changes. */
  onContext?: (ctx: EditorContext) => void
  onWritingStats?: (stats: NoteWritingStats) => void
  /** Account display name for remote cursor labels. */
  displayName?: string
  /** Stable person id used to pick the cursor colour and identify this user. */
  personId?: string
}

const SAVE_DEBOUNCE_MS = 50
/** Transaction origin for updates that came from the backend (never echoed). */
const REMOTE_ORIGIN = Symbol('peernotes-remote')

function loadDoc(state: string, pending: Uint8Array[] = []): Y.Doc {
  const doc = new Y.Doc()
  Y.applyUpdate(doc, b4a.from(state, 'base64'), REMOTE_ORIGIN)
  for (const update of pending) Y.applyUpdate(doc, update, REMOTE_ORIGIN)
  return doc
}

export const NoteEditor = forwardRef<NoteEditorHandle, NoteEditorProps>(function NoteEditor(
  {
    noteId,
    title,
    titleInputRef,
    initialText,
    initialState,
    onChange,
    mode = 'live',
    focusOnMount = true,
    shortcuts = true,
    disabled = false,
    onOpenWikilink,
    onOpenLink,
    getNoteTitles,
    spaceId,
    onContext,
    onWritingStats,
    displayName,
    personId
  },
  ref
) {
  const parentRef = useRef<HTMLDivElement>(null)
  const imageTriggerRef = useRef<HTMLElement | null>(null)
  const explicitBodyEditRef = useRef(false)
  const editorRef = useRef<EditorHandle | null>(null)
  const initialTextRef = useRef(initialText)
  const infoListeners = useRef(new Set<(event: NoteInfoEvent) => void>())
  const outlineLineRef = useRef(0)
  const attachmentsRef = useRef(new Map<string, EmbedAttachment>())
  const [openAttachment, setOpenAttachment] = useState<{ hash: string; file?: boolean } | null>(null)
  const [openImageData, setOpenImageData] = useState<{ name: string; mime: string; data: string } | null>(null)
  const [imageMenu, setImageMenu] = useState<{
    hash: string
    x: number
    y: number
    pos?: number
    hasSize?: boolean
  } | null>(null)
  const [imageMenuData, setImageMenuData] = useState<{ name: string; mime: string; data: string } | null>(null)
  const errorLoggedRef = useRef(false)
  const { add: addToast } = useToasts()
  const [spellCheck] = useSetting<boolean>('editor.spellCheck')
  const [focusMode] = useSetting<boolean>('editor.focusMode')
  const [focusUnit] = useSetting<WritingFocus>('editor.focusUnit')
  const [typewriter] = useSetting<boolean>('editor.typewriterScrolling')
  const [originalImages] = useSetting<boolean>('editor.originalImages')
  const [showCursors] = useSetting<boolean>('editor.showCursors')
  // Settings -> Privacy -> "Show images from web links" (off by default).
  const [webImages] = useSetting<boolean>('privacy.webImages')
  const webImagesRef = useRef(webImages === true)
  const originalImagesRef = useRef(originalImages === true)
  webImagesRef.current = webImages === true
  originalImagesRef.current = originalImages === true
  const getNoteTitlesRef = useRef(getNoteTitles)
  getNoteTitlesRef.current = getNoteTitles
  const modeRef = useRef(mode)
  modeRef.current = mode
  const disabledRef = useRef(disabled)
  disabledRef.current = disabled
  const spellCheckRef = useRef(spellCheck)
  spellCheckRef.current = spellCheck
  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange
  // Keep link callbacks fresh without re-subscribing the DOM listener.
  const onOpenWikilinkRef = useRef(onOpenWikilink)
  onOpenWikilinkRef.current = onOpenWikilink
  const onOpenLinkRef = useRef(onOpenLink)
  onOpenLinkRef.current = onOpenLink
  // The insert-image / context-menu callbacks read the space through a ref so
  // they always see the current value without re-creating the editor.
  const spaceIdRef = useRef(spaceId)
  spaceIdRef.current = spaceId
  // Keep the context callback fresh without recreating the editor.
  const onContextRef = useRef(onContext)
  onContextRef.current = onContext
  const onWritingStatsRef = useRef(onWritingStats)
  onWritingStatsRef.current = onWritingStats
  const showCursorsRef = useRef(showCursors !== false)
  showCursorsRef.current = showCursors !== false
  const displayNameRef = useRef(displayName)
  displayNameRef.current = displayName
  const personIdRef = useRef(personId)
  personIdRef.current = personId

  // Local (non-remote) Yjs updates not yet handed to onChange.
  const pendingRef = useRef<Uint8Array[]>([])
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  // Captured at creation; the parent keys this component by note id.
  const boundRef = useRef({ noteId, spaceId })
  const savesRef = useRef(new Set<Promise<unknown>>())
  const reloadSeedRef = useRef<{ state: string; pending: Uint8Array[]; rebuilding: boolean } | null>(null)
  const reloadPositionRef = useRef<{ position: EditorPosition; focused: boolean; fallback?: Uint8Array } | null>(null)
  const reloadTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [documentVersion, setDocumentVersion] = useState(0)
  const [findOpen, setFindOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [replacement, setReplacement] = useState('')
  const [showReplace, setShowReplace] = useState(false)
  const [findOptions, setFindOptions] = useState<FindOptions>({})
  const [findResult, setFindResult] = useState<FindResult>({ count: 0, index: 0 })
  const queryInput = useRef<HTMLInputElement>(null)

  const openFind = useCallback((replace = false) => {
    setFindOpen(true)
    if (replace) setShowReplace(true)
    queryInput.current?.focus()
    queryInput.current?.select()
  }, [])

  const closeFind = useCallback(() => {
    setFindOpen(false)
    editorRef.current?.closeFind(true)
  }, [])

  const moveFind = useCallback(
    (direction: FindDirection) => {
      if (document.activeElement === titleInputRef.current) queryInput.current?.focus()
      editorRef.current?.find(query, direction, findOptions, title)
    },
    [query, findOptions, title, titleInputRef]
  )

  useLayoutEffect(() => {
    const { spaceId, noteId } = boundRef.current
    if (!spaceId) return
    const savePosition = () => {
      const editor = editorRef.current
      if (editor) saveNotePosition(spaceId, noteId, editor.getPosition())
    }
    window.addEventListener('beforeunload', savePosition)
    return () => {
      window.removeEventListener('beforeunload', savePosition)
      // Read the viewport before React detaches it on a note or tab change.
      savePosition()
    }
  }, [])

  useEffect(() => {
    const bound = boundRef.current
    if (!bound.spaceId) return
    const params = { spaceId: bound.spaceId, noteId: bound.noteId }
    const opened = call('notes.open', params).catch(() => {
      addToast({ message: 'Couldn’t start live editing.' })
    })
    let closed = false
    const close = () => {
      if (closed) return
      closed = true
      emitPending()
      void Promise.all([opened, ...savesRef.current])
        .then(() => call('notes.close', params))
        .catch(() => {
          addToast({ message: 'Couldn’t finish saving the closed note.' })
        })
    }
    window.addEventListener('beforeunload', close)
    return () => {
      if (reloadTimerRef.current !== null) clearTimeout(reloadTimerRef.current)
      window.removeEventListener('beforeunload', close)
      close()
    }
    // The parent mounts one editor for the selected tab; other tabs have no doc.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    if (!parentRef.current) return
    const parent = parentRef.current
    const timer = timerRef
    const pending = pendingRef

    // Build the Y.Doc from the backend's Yjs state when available.
    const seed = reloadSeedRef.current
    const state = seed?.state ?? initialState
    let hostDoc = state ? loadDoc(state, seed?.pending) : null
    const reloadPosition = reloadPositionRef.current
    const fallback = reloadPosition?.fallback
    // A newer snapshot can replace the seed while React is scheduling the rebuild.
    if (
      hostDoc &&
      fallback &&
      hostDoc.getText('md').length === 0 &&
      !Y.snapshotContainsUpdate(Y.snapshot(hostDoc), fallback)
    ) {
      hostDoc.destroy()
      hostDoc = new Y.Doc()
      Y.applyUpdate(hostDoc, fallback, REMOTE_ORIGIN)
    }
    reloadSeedRef.current = null

    async function storeFile(file: File): Promise<string | null> {
      if (file.size > MAX_ATTACHMENT_BYTES) {
        addToast({ message: `${file.name} exceeds the 25 MB attachment limit.` })
        return null
      }
      try {
        const { hash } = await call<{ hash: string }>('attachment.put', {
          spaceId,
          name: file.name,
          mime: file.type || 'application/octet-stream',
          data: b4a.toString(b4a.from(await file.arrayBuffer()), 'base64')
        })
        return hash
      } catch {
        addToast({ message: 'Couldn’t add the file.' })
        return null
      }
    }

    function pickFile(imageOnly: boolean) {
      const input = document.createElement('input')
      input.type = 'file'
      if (imageOnly) input.accept = 'image/*'
      input.addEventListener(
        'change',
        () => {
          const file = input.files?.[0]
          if (!file || disabledRef.current || modeRef.current === 'reading') return
          void (async () => {
            try {
              if (imageOnly || file.type.startsWith('image/')) {
                await insertEditorImage(editor, file)
                return
              }
              const hash = await storeFile(file)
              if (!hash || editorRef.current !== editor || disabledRef.current || modeRef.current === 'reading') return
              const label = file.name.replace(/[\\[\]]/g, '\\$&')
              runFormatCommand(editor.view, 'insertText', '[' + label + '](attachment:' + hash + ')')
            } catch {
              addToast({ message: 'Couldn’t add the file.' })
            }
          })()
        },
        { once: true }
      )
      input.click()
    }

    const editor: EditorHandle = createEditor({
      parent: parentRef.current,
      doc: hostDoc,
      initialText,
      options: {
        mode: modeRef.current,
        allowBodyClear: (transaction) =>
          explicitBodyEditRef.current ||
          (!!parentRef.current?.contains(document.activeElement) &&
            (modeRef.current === 'reading'
              ? transaction.isUserEvent('delete.upload')
              : transaction.isUserEvent('delete') ||
                transaction.isUserEvent('input') ||
                transaction.isUserEvent('move.drop'))),
        onFindResult: (result) => setFindResult(result),
        findTitleElement: () => titleInputRef.current,
        webImages: webImagesRef.current,
        originalImages: originalImagesRef.current,
        spellCheck: spellCheckRef.current,
        // Read through a ref so the prop can change without recreating the editor.
        getNoteTitles: () => getNoteTitlesRef.current?.() ?? [],
        getNoteHeadings: spaceId
          ? async (title, currentText) => {
              const all = await call<NoteSummary[]>('notes.list', { spaceId })
              const match = all.find((n) => !n.deleted && n.name?.toLowerCase() === title.toLowerCase())
              if (!match) return []
              const body =
                match.noteId === noteId
                  ? currentText
                  : (await call<Note>('notes.get', { spaceId, noteId: match.noteId })).body
              return extractHeadings(body).map((heading) => heading.text)
            }
          : undefined,
        onPickImage: spaceId ? () => pickFile(true) : undefined,
        onPickAttachment: spaceId ? () => pickFile(false) : undefined,
        loadWikilinkPreview: spaceId
          ? async (target) => {
              const page = splitWikilinkTarget(target).page.trim().toLowerCase()
              let destination = noteId
              if (page) {
                const notes = await call<NoteSummary[]>('notes.list', { spaceId })
                const match = notes.find((note) => !note.deleted && note.name?.toLowerCase() === page)
                if (!match) return null
                destination = match.noteId
              }
              const note = await call<Note>('notes.get', { spaceId, noteId: destination })
              return {
                title: note.name || 'Untitled',
                body: destination === noteId ? editor.getText() : note.body
              }
            }
          : undefined,
        onContext: (ctx) => onContextRef.current?.(ctx),
        onWritingStats: (stats) => onWritingStatsRef.current?.({ ...stats, ...boundRef.current }),
        onInsertAttachment: spaceId ? storeFile : undefined,
        onOutlinePositionChange: (line) => {
          if (outlineLineRef.current === line) return
          outlineLineRef.current = line
          for (const listen of infoListeners.current) listen('position')
        },
        resolveAttachmentName: (name) => attachmentsRef.current.get(name),
        resolveAttachment: spaceId
          ? async (hash) => {
              try {
                const a = await call<{ name: string; mime: string; data: string }>('attachment.get', { spaceId, hash })
                return a.mime.startsWith('image/') ? `data:${a.mime};base64,${a.data}` : null
              } catch (e) {
                if (e instanceof ApiError && e.code === 'NOT_FOUND') return null
                if (!errorLoggedRef.current) {
                  errorLoggedRef.current = true
                  addToast({ message: 'Some images in this note could not be loaded.' })
                }
                return null
              }
            }
          : undefined,
        // Pasted/dropped images: persist as an attachment, return the hash the
        // editor writes into the document. Errors are toasted and rethrown so
        // the editor can turn them into the failure chip.
        onInsertImage: spaceId
          ? async (file) => {
              try {
                const r = await call<{ hash: string }>('attachment.put', {
                  spaceId: spaceIdRef.current,
                  name: file.name,
                  mime: file.mime,
                  data: file.base64,
                  width: file.width,
                  height: file.height
                })
                return r.hash
              } catch (e) {
                addToast({ message: 'Couldn’t add image.' })
                throw e
              }
            }
          : undefined,
        onPresence: (update) => {
          const bound = boundRef.current
          if (!bound.spaceId) return
          call('presence.publish', { spaceId: bound.spaceId, noteId: bound.noteId, update }).catch((e) => {
            // Presence is best-effort; noisy failures are not surfaced to the user.
            console.debug('presence.publish failed', e)
          })
        }
      }
    })
    const doc = editor.getYDoc()
    const text = doc.getText('md')
    const onTextChange = () => {
      for (const listen of infoListeners.current) listen('change')
    }
    text.observe(onTextChange)

    // Collect only local updates; remote ones carry REMOTE_ORIGIN.
    const onDocUpdate = (update: Uint8Array, origin: unknown) => {
      if (origin === REMOTE_ORIGIN) return
      pending.current.push(update)
      reloadSeedRef.current?.pending.push(update)
      if (timer.current) return
      timer.current = setTimeout(emitPending, SAVE_DEBOUNCE_MS)
    }
    doc.on('update', onDocUpdate)

    editorRef.current = editor
    onTextChange()
    reloadPositionRef.current = null
    const position = reloadPosition?.position ?? (spaceId && loadNotePosition(spaceId, noteId))
    if (position) editor.restorePosition(position)
    if (reloadPosition) {
      if (reloadPosition.focused) editor.focus()
    } else if (focusOnMount) editor.focus()

    // The editor dispatches bubbling CustomEvents on its own DOM for link
    // interactions (Ctrl/Cmd+click in Live mode; plain clicks in Reading mode).
    const onWikilink = (e: Event) => {
      const detail = (e as CustomEvent<{ target?: string }>).detail
      if (detail && typeof detail.target === 'string') onOpenWikilinkRef.current?.(detail.target)
    }
    const onLink = (e: Event) => {
      const detail = (e as CustomEvent<{ href?: string }>).detail
      if (detail && typeof detail.href === 'string') onOpenLinkRef.current?.(detail.href)
    }
    // The editor dispatches 'peernotes:open-image' on click/enter and
    // 'peernotes:image-menu' on right-click / touch long-press (detail.menu is
    // true). One handler covers both names: menu requests open the image
    // context menu, plain ones open the full-screen viewer.
    const onImageEvent = (e: Event) => {
      const detail = (
        e as CustomEvent<{
          hash?: string
          trigger?: HTMLElement
          menu?: boolean
          x?: number
          y?: number
          pos?: number
          hasSize?: boolean
        }>
      ).detail
      if (!detail || typeof detail.hash !== 'string') return
      if (detail.menu === true) {
        // Touch long-press sends no coordinates; centre the menu instead.
        const x = typeof detail.x === 'number' ? detail.x : window.innerWidth / 2
        const y = typeof detail.y === 'number' ? detail.y : window.innerHeight / 2
        setImageMenu({ hash: detail.hash, x, y, pos: detail.pos, hasSize: detail.hasSize === true })
        return
      }
      imageTriggerRef.current = detail.trigger ?? (e.target instanceof HTMLButtonElement ? e.target : null)
      setOpenAttachment({ hash: detail.hash })
    }
    const onAttachmentEvent = (e: Event) => {
      const detail = (e as CustomEvent<{ hash?: string }>).detail
      if (detail && typeof detail.hash === 'string') setOpenAttachment({ hash: detail.hash, file: true })
    }
    parentRef.current.addEventListener('peernotes:open-wikilink', onWikilink)
    parentRef.current.addEventListener('peernotes:open-link', onLink)
    parentRef.current.addEventListener('peernotes:open-image', onImageEvent)
    parentRef.current.addEventListener('peernotes:open-attachment', onAttachmentEvent)
    parentRef.current.addEventListener('peernotes:image-menu', onImageEvent)

    if (disabledRef.current) {
      editor.setReadOnly(true)
      editor.view.contentDOM.contentEditable = 'false'
    }
    editor.setSpellCheck(spellCheckRef.current === true)
    editor.setShowCursors(showCursorsRef.current)
    editor.setPresenceUser(displayNameRef.current ?? '', personIdRef.current ?? '')

    return () => {
      parentRef.current?.removeEventListener('peernotes:open-wikilink', onWikilink)
      parentRef.current?.removeEventListener('peernotes:open-link', onLink)
      parentRef.current?.removeEventListener('peernotes:open-image', onImageEvent)
      parentRef.current?.removeEventListener('peernotes:open-attachment', onAttachmentEvent)
      // eslint-disable-next-line react-hooks/exhaustive-deps -- Cleanup follows the live ref, which can be cleared on unmount.
      parentRef.current?.removeEventListener('peernotes:image-menu', onImageEvent)
      // Flush, never discard: the last keystrokes must reach the backend.
      if (reloadSeedRef.current) {
        reloadSeedRef.current.pending.push(...pending.current)
        reloadPositionRef.current = {
          position: editor.getPosition(),
          focused: parent.contains(document.activeElement),
          fallback: text.length > 0 ? Y.encodeStateAsUpdate(doc) : undefined
        }
      }
      emitPending()
      doc.off('update', onDocUpdate)
      text.unobserve(onTextChange)
      editor.destroy()
      if (hostDoc) hostDoc.destroy()
      editorRef.current = null
    }
    // The parent keys the editor by noteId, so initialText is stable for the
    // lifetime of this component. Mode and disabled updates are handled below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [documentVersion])

  useEffect(() => {
    editorRef.current?.setMode(mode)
  }, [mode])

  useEffect(() => {
    editorRef.current?.setWritingModes(focusMode ? focusUnit : null, typewriter)
  }, [documentVersion, focusMode, focusUnit, typewriter])

  useEffect(() => {
    if (!findOpen) return
    queryInput.current?.focus()
    queryInput.current?.select()
  }, [findOpen])

  useEffect(() => {
    if (findOpen) editorRef.current?.find(query, 'none', findOptions, title)
  }, [findOpen, query, findOptions, title, documentVersion])

  useEffect(() => {
    if (!shortcuts) return
    function onKey(event: KeyboardEvent) {
      if (event.isComposing || document.querySelector('[role="dialog"], [role="alertdialog"]')) return
      const mac = isMacPlatform()
      const mod = mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey
      const key = event.key.toLowerCase()
      const find = mod && key === 'f' && !event.shiftKey && !event.altKey
      const replace =
        mod &&
        !event.shiftKey &&
        (mac ? event.altKey && (key === 'f' || event.code === 'KeyF') : key === 'h' && !event.altKey)
      if (find || replace) openFind(replace && !disabled)
      else if (
        (key === 'f3' && !event.ctrlKey && !event.metaKey && !event.altKey) ||
        (mod && key === 'g' && !event.altKey)
      ) {
        if (findOpen) moveFind(event.shiftKey ? 'prev' : 'next')
        else openFind()
      } else if (
        findOpen &&
        key === 'enter' &&
        (event.target === queryInput.current || (event.target === titleInputRef.current && findResult.inTitle))
      )
        moveFind(event.shiftKey ? 'prev' : 'next')
      else return
      event.preventDefault()
      event.stopPropagation()
    }
    // Completion and table menus get Escape before Find.
    function onEscape(event: KeyboardEvent) {
      if (!findOpen || event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return
      if (document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"]')) return
      event.preventDefault()
      closeFind()
    }
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('keydown', onEscape)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('keydown', onEscape)
    }
  }, [shortcuts, findOpen, disabled, openFind, closeFind, moveFind, findResult.inTitle, titleInputRef])

  useEffect(() => {
    editorRef.current?.setSpellCheck(spellCheck === true)
  }, [spellCheck])

  useEffect(() => {
    if (!openAttachment || !spaceId) return
    let cancelled = false
    const { hash, file } = openAttachment
    const label = file ? 'file' : 'image'
    void call<{ name: string; mime: string; data: string }>('attachment.get', { spaceId, hash }).then(
      (a) => {
        if (cancelled) return
        if (!file && !a.mime.startsWith('image/')) {
          setOpenAttachment(null)
          return
        }
        setOpenImageData({ name: a.name ?? (file ? 'Attachment' : 'Image'), mime: a.mime, data: a.data })
      },
      (e) => {
        if (cancelled) return
        // Clear the hash so the next click on the same image tries again.
        setOpenAttachment(null)
        setOpenImageData(null)
        if (e instanceof ApiError && e.code === 'NOT_FOUND') {
          addToast({ message: `This ${label} is still syncing. Try again in a moment.` })
          return
        }
        if (!errorLoggedRef.current) {
          errorLoggedRef.current = true
          addToast({ message: `This ${label} could not be loaded.` })
        }
      }
    )
    return () => {
      cancelled = true
    }
  }, [openAttachment, spaceId, addToast])

  const closeImage = () => {
    setOpenAttachment(null)
    setOpenImageData(null)
  }

  const closeImageMenu = () => {
    setImageMenu(null)
    setImageMenuData(null)
  }

  // Keyboard: the menu takes focus when it opens, arrows move between items,
  // Esc closes it and hands focus back to the note.
  const imageMenuRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (imageMenu) imageMenuRef.current?.focus()
  }, [imageMenu])

  const onImageMenuKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      closeImageMenu()
      editorRef.current?.focus()
      return
    }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    e.preventDefault()
    const items = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'))
    if (items.length === 0) return
    const current = items.indexOf(document.activeElement as HTMLButtonElement)
    const next = e.key === 'ArrowDown' ? (current + 1) % items.length : current <= 0 ? items.length - 1 : current - 1
    items[next].focus()
  }

  const loadImageData = async (hash: string): Promise<{ name: string; mime: string; data: string } | null> => {
    if (!spaceId) return null
    try {
      const a = await call<{ name: string; mime: string; data: string }>('attachment.get', { spaceId, hash })
      return a.mime.startsWith('image/') ? { name: a.name ?? 'Image', mime: a.mime, data: a.data } : null
    } catch {
      if (!errorLoggedRef.current) {
        errorLoggedRef.current = true
        addToast({ message: 'This image could not be loaded.' })
      }
      return null
    }
  }

  const copyImage = async () => {
    const data = imageMenuData
    if (!data) return
    const dataUrl = `data:${data.mime};base64,${data.data}`
    try {
      const bytes = b4a.from(data.data, 'base64')
      const blob = new Blob([bytes.buffer as ArrayBuffer], { type: data.mime })
      await navigator.clipboard.write([new ClipboardItem({ [data.mime]: blob })])
      addToast({ message: 'Image copied.' })
    } catch {
      // The Clipboard API refused the blob (unsupported type, missing focus,
      // ...): fall back to copying the data URL as plain text.
      try {
        await navigator.clipboard.writeText(dataUrl)
        addToast({ message: 'Copied image as data URL.' })
      } catch {
        addToast({ message: 'Couldn’t copy image.' })
      }
    }
    closeImageMenu()
  }

  const saveImage = () => {
    const data = imageMenuData
    if (!data) return
    try {
      const fileName = imageDownloadName(data.name, data.mime)
      if (!fileName) throw new Error('not a known image type')
      const bytes = b4a.from(data.data, 'base64')
      const blob = new Blob([bytes.buffer as ArrayBuffer], { type: data.mime })
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = fileName
      document.body.appendChild(link)
      link.click()
      link.remove()
      URL.revokeObjectURL(url)
    } catch {
      addToast({ message: 'Couldn’t save image.' })
    }
    closeImageMenu()
  }

  function editBody(event: ReactMouseEvent<HTMLButtonElement>, action: (editor: EditorHandle) => void) {
    const editor = editorRef.current
    if (!editor) return
    event.currentTarget.focus({ preventScroll: true })
    explicitBodyEditRef.current = document.activeElement === event.currentTarget
    try {
      action(editor)
    } finally {
      explicitBodyEditRef.current = false
    }
  }

  const removeImage = (event: ReactMouseEvent<HTMLButtonElement>) => {
    if (!imageMenu) return
    editBody(event, (editor) => editor.removeAttachment(imageMenu.hash))
    closeImageMenu()
  }

  const resetImageSize = () => {
    if (!imageMenu || typeof imageMenu.pos !== 'number') return
    editorRef.current?.resetImageSize(imageMenu.pos)
    closeImageMenu()
  }

  // Fetch the attachment behind the context menu as the menu opens; cancelled
  // when it closes or re-opens. Copy / Save stay disabled until it arrives.
  useEffect(() => {
    if (!imageMenu) return
    let cancelled = false
    setImageMenuData(null)
    void loadImageData(imageMenu.hash).then((data) => {
      if (!cancelled) setImageMenuData(data)
    })
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- Recreating loadImageData each render must not restart the open menu fetch.
  }, [imageMenu, spaceId, addToast])

  useEffect(() => {
    if (!spaceId) return
    let request = 0
    let timer: ReturnType<typeof setTimeout> | undefined
    const loadAttachments = () => {
      const current = ++request
      void call<EmbedAttachment[]>('attachments.list', { spaceId })
        .then((files) => {
          if (current !== request) return
          attachmentsRef.current = new Map(files.filter((file) => !file.deleted).map((file) => [file.name, file]))
          editorRef.current?.refreshEmbeds()
        })
        .catch(() => {})
    }
    loadAttachments()
    const off = onEvent((name, data) => {
      if (name === 'space.changed' && (data as { spaceId?: string })?.spaceId === spaceId) {
        editorRef.current?.refreshAttachments()
        request++
        clearTimeout(timer)
        timer = setTimeout(loadAttachments, 250)
      }
    })
    return () => {
      off()
      clearTimeout(timer)
      request++
      attachmentsRef.current.clear()
    }
  }, [spaceId])

  useEffect(() => {
    if (!spaceId || !noteId) return
    return onEvent((name, data) => {
      if (name !== 'presence.update') return
      const d = data as { spaceId?: string; noteId?: string; update?: string } | undefined
      if (!d || d.spaceId !== spaceId || d.noteId !== noteId) return
      if (typeof d.update === 'string') editorRef.current?.applyPresence(d.update)
    })
  }, [spaceId, noteId])

  useEffect(() => {
    if (!personId) return
    editorRef.current?.setPresenceUser(displayName ?? '', personId)
  }, [displayName, personId])

  useEffect(() => {
    editorRef.current?.setWebImages(webImages === true)
  }, [webImages])

  useEffect(() => {
    editorRef.current?.setOriginalImages(originalImages === true)
  }, [originalImages])

  useEffect(() => {
    editorRef.current?.setShowCursors(showCursors !== false)
  }, [showCursors])

  useEffect(() => {
    const view = editorRef.current?.view
    if (view) {
      editorRef.current?.setReadOnly(disabled)
      view.contentDOM.contentEditable = disabled ? 'false' : 'true'
    }
  }, [disabled])

  useImperativeHandle(
    ref,
    () => ({
      noteId: boundRef.current.noteId,
      spaceId: boundRef.current.spaceId,

      encodeStateVector() {
        const doc = editorRef.current?.getYDoc()
        return doc ? b4a.toString(Y.encodeStateVector(doc), 'base64') : ''
      },

      reload(stateB64, pendingUpdates) {
        const previous = reloadSeedRef.current
        const seed = {
          state: stateB64,
          pending: [...(previous?.pending ?? []), ...pendingUpdates.map((u) => b4a.from(u, 'base64'))],
          rebuilding: previous?.rebuilding ?? false
        }
        reloadSeedRef.current = seed
        if (seed.rebuilding) return
        if (reloadTimerRef.current !== null) clearTimeout(reloadTimerRef.current)
        const reconcile = () => {
          reloadTimerRef.current = null
          const editor = editorRef.current
          if (editor?.view.compositionStarted) {
            reloadTimerRef.current = setTimeout(reconcile, 20)
            return
          }
          if (editor) {
            const refreshed = loadDoc(seed.state, [...seed.pending, ...pendingRef.current])
            const keptEditor = editor.mergeReloadState(refreshed, REMOTE_ORIGIN)
            // A blank snapshot without compatible history cannot establish a deletion.
            const incomplete = refreshed.getText('md').length === 0 && editor.getYDoc().getText('md').length > 0
            refreshed.destroy()
            if (keptEditor || incomplete) {
              reloadSeedRef.current = null
              emitPending()
              return
            }
          }
          seed.rebuilding = true
          setDocumentVersion((version) => version + 1)
        }
        reconcile()
      },

      applyRemoteUpdate(updateB64) {
        const handle = editorRef.current
        if (!handle) return
        const update = b4a.from(updateB64, 'base64')
        handle.applyRemoteUpdate(update, REMOTE_ORIGIN)
      },

      applyPresence(update) {
        editorRef.current?.applyPresence(update)
      },

      getText() {
        return editorRef.current?.getText() ?? initialTextRef.current
      },

      getSelection() {
        return modeRef.current === 'reading' ? undefined : editorRef.current?.getSelection()
      },

      applyAiEdit(edit) {
        return !disabledRef.current && (editorRef.current?.applyAiEdit(edit) ?? false)
      },

      getOutlineLine() {
        return outlineLineRef.current
      },

      subscribeInfo(listener) {
        const listeners = infoListeners.current
        listeners.add(listener)
        return () => {
          listeners.delete(listener)
        }
      },

      flush: emitPending,

      focus() {
        editorRef.current?.focus()
      },

      openFind: () => openFind(),

      hasFocus() {
        const parent = parentRef.current
        return !!parent && parent.contains(document.activeElement)
      },

      format(kind) {
        const handle = editorRef.current
        if (!handle || disabledRef.current || modeRef.current === 'reading') return
        handle.view.focus()
        applyFormat(handle.view, kind)
      },

      run(command, arg) {
        const handle = editorRef.current
        if (!handle || disabledRef.current || modeRef.current === 'reading') return
        handle.view.focus()
        runFormatCommand(handle.view, command as FormatCommand, arg)
      },

      async insertImage(file) {
        const handle = editorRef.current
        if (!handle || disabledRef.current || modeRef.current === 'reading') return
        const image = await fileToImageFile(file)
        if (editorRef.current === handle) handle.insertImageFile(image)
      },

      scrollToLine(line) {
        editorRef.current?.scrollToLine(line)
      }
    }),
    [openFind]
  )

  /** Merge pending local updates into one delta and send it. */
  function emitPending() {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current)
      timerRef.current = null
    }
    const list = pendingRef.current
    if (list.length === 0) return
    pendingRef.current = []
    const merged = list.length === 1 ? list[0] : Y.mergeUpdates(list)
    const result = onChangeRef.current(
      b4a.toString(merged, 'base64'),
      boundRef.current.noteId,
      boundRef.current.spaceId
    )
    const saving = Promise.resolve(result)
    savesRef.current.add(saving)
    void saving.finally(() => savesRef.current.delete(saving))
  }

  // Keep the menu fully inside the viewport even when opened near an edge.
  const menuLeft = imageMenu ? Math.max(8, Math.min(imageMenu.x, window.innerWidth - 200)) : 0
  const menuTop = imageMenu ? Math.max(8, Math.min(imageMenu.y, window.innerHeight - 150)) : 0

  return (
    <>
      {findOpen && (
        <section className="note-find" aria-label="Find in note">
          <div className="note-find-row">
            <input
              ref={queryInput}
              type="search"
              aria-label="Find in note"
              placeholder="Find in note"
              spellCheck={false}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            <span role="status">
              {findResult.invalid
                ? 'Invalid regex'
                : query && findResult.index + ' of ' + findResult.count + (findResult.inTitle ? ' · Title' : '')}
            </span>
            <button
              type="button"
              className="button-ghost toolbar-button"
              aria-label="Previous match"
              title="Previous match (Shift+F3)"
              disabled={!findResult.count}
              onClick={() => moveFind('prev')}
            >
              <ChevronUp size={16} />
            </button>
            <button
              type="button"
              className="button-ghost toolbar-button"
              aria-label="Next match"
              title="Next match (F3)"
              disabled={!findResult.count}
              onClick={() => moveFind('next')}
            >
              <ChevronDown size={16} />
            </button>
            <button type="button" className="button-ghost toolbar-button" aria-label="Close find" onClick={closeFind}>
              <X size={16} />
            </button>
          </div>
          <div className="note-find-row">
            {(
              [
                ['caseSensitive', 'Aa', 'Match case'],
                ['wholeWord', 'Word', 'Whole word'],
                ['regex', '.*', 'Regular expression']
              ] as const
            ).map(([option, glyph, label]) => (
              <button
                key={option}
                type="button"
                className="button-ghost"
                title={label}
                aria-label={label}
                aria-pressed={!!findOptions[option]}
                onClick={() => setFindOptions((old) => ({ ...old, [option]: !old[option] }))}
              >
                {glyph}
              </button>
            ))}
            {!disabled && (
              <button
                type="button"
                className="button-ghost"
                aria-expanded={showReplace}
                onClick={() => setShowReplace(!showReplace)}
              >
                Replace
              </button>
            )}
          </div>
          {!disabled && showReplace && (
            <>
              <div className="note-find-row">
                <input
                  aria-label="Replace with"
                  placeholder="Replace with"
                  value={replacement}
                  disabled={mode === 'reading'}
                  onChange={(event) => setReplacement(event.target.value)}
                />
                <button
                  type="button"
                  className="button-secondary"
                  disabled={mode === 'reading' || !findResult.count || findResult.inTitle}
                  onClick={(event) => editBody(event, (editor) => editor.replaceFind(replacement, false))}
                >
                  Replace
                </button>
                <button
                  type="button"
                  className="button-secondary"
                  disabled={mode === 'reading' || !(findResult.bodyCount ?? findResult.count)}
                  onClick={(event) => editBody(event, (editor) => editor.replaceFind(replacement, true))}
                >
                  Replace all
                </button>
              </div>
              {mode === 'reading' ? (
                <span>Switch to Edit to replace text.</span>
              ) : findResult.bodyCount !== undefined ? (
                <span>Change title matches in the title field.</span>
              ) : null}
            </>
          )}
        </section>
      )}
      <div ref={parentRef} className={`note-editor-cm${typewriter && mode !== 'reading' ? ' pn-typewriter' : ''}`} />
      {openImageData && openAttachment?.file ? (
        <Modal
          title={openImageData.name}
          onClose={closeImage}
          wide={openImageData.mime === 'application/pdf'}
          actions={
            <a
              className="button-primary"
              href={`data:application/octet-stream;base64,${openImageData.data}`}
              download={openImageData.name}
            >
              Save file
            </a>
          }
        >
          <Preview attachment={openImageData} />
        </Modal>
      ) : openImageData ? (
        <Modal title={openImageData.name} onClose={closeImage} returnFocusTo={imageTriggerRef.current}>
          <img
            className="note-image-viewer"
            src={`data:${openImageData.mime};base64,${openImageData.data}`}
            alt={openImageData.name}
          />
        </Modal>
      ) : null}
      {imageMenu ? (
        <>
          <div
            style={{
              position: 'fixed',
              inset: 0,
              zIndex: 180
            }}
            onClick={closeImageMenu}
            onContextMenu={(e) => {
              e.preventDefault()
              closeImageMenu()
            }}
            aria-hidden="true"
          />
          <div
            ref={imageMenuRef}
            className="context-menu-content"
            role="menu"
            aria-label="Image options"
            tabIndex={-1}
            onKeyDown={onImageMenuKeyDown}
            style={{
              position: 'fixed',
              left: menuLeft,
              top: menuTop,
              zIndex: 181
            }}
          >
            <button
              type="button"
              className="context-menu-item"
              role="menuitem"
              onClick={copyImage}
              disabled={imageMenuData === null}
            >
              Copy image
            </button>
            <button
              type="button"
              className="context-menu-item"
              role="menuitem"
              onClick={saveImage}
              disabled={imageMenuData === null}
            >
              Save to device
            </button>
            {imageMenu?.hasSize && !disabled ? (
              <button type="button" className="context-menu-item" role="menuitem" onClick={resetImageSize}>
                Reset size
              </button>
            ) : null}
            {disabled ? null : (
              <button
                type="button"
                className="context-menu-item context-menu-item-danger"
                role="menuitem"
                onClick={removeImage}
              >
                Remove from note
              </button>
            )}
          </div>
        </>
      ) : null}
    </>
  )
})
