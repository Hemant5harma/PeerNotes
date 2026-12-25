import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ActivityIndicator,
  Alert,
  AppState,
  DeviceEventEmitter,
  Keyboard,
  KeyboardAvoidingView,
  Linking,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  ToastAndroid,
  View,
  type StyleProp,
  type ViewStyle,
  useWindowDimensions
} from 'react-native'
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context'
import { WebView } from 'react-native-webview'
import type { WebViewMessageEvent } from 'react-native-webview'
import * as Clipboard from 'expo-clipboard'
import { File, Paths } from 'expo-file-system'
import * as b4a from 'b4a'
import * as ImagePicker from 'expo-image-picker'
import * as DocumentPicker from 'expo-document-picker'
import * as Haptics from 'expo-haptics'
import {
  ArrowLeft,
  Bold,
  BookOpen,
  CalendarDays,
  Camera,
  ChevronDown,
  ChevronUp,
  ClipboardPaste,
  CodeXml,
  Copy,
  Download,
  FileSymlink,
  GitFork,
  Folder as FolderIcon,
  Heading,
  Heading1,
  Heading2,
  Heading3,
  Heading4,
  Heading5,
  Heading6,
  Highlighter,
  Image,
  Indent,
  Italic,
  KeyboardOff,
  Laptop,
  LibraryBig,
  Link,
  List,
  ListChecks,
  ListOrdered,
  MessageSquareText,
  Minus,
  MoreVertical,
  Outdent,
  PanelRight,
  Paperclip,
  Pilcrow,
  Plus,
  Quote,
  Redo2,
  RotateCcw,
  Scan,
  Search,
  Share2,
  Sigma,
  SquareCode,
  SquarePen,
  Strikethrough,
  Table,
  Trash2,
  Undo2,
  X
} from 'lucide-react-native'

import { ApiError, call } from '../api'
import { canWrite } from '../canWrite'
import { spaceAccessMessage } from '@peernotes/shared/space-access'
import { useDrawingEditor } from '../drawing/useDrawingEditor'
import { insertImageFromClipboard } from '../editor/pasteImage'
import { createEditorRecovery, createRecoveryCheckpoint, editorRecoveryKey } from '../editor/recovery'
import {
  ActionPanel,
  ActionRow,
  DraftDestinationPicker,
  NoteActionsSheet,
  type NoteActionChanges,
  type NoteDestination
} from '../components/NoteActionsSheet'
import { NoteSheet } from '../components/NoteSheet'
import { NoteAiSheet } from '../ai/NoteAiSheet'
import { useAiEditorBridge } from '../ai/editorBridge'
import { TypographySheet, type NoteView } from '../components/TypographySheet'
import {
  barFor,
  formatPressed,
  keyboardOverflow,
  MOBILE_EDITOR_SHORTCUTS,
  readFormatState,
  textBlockStyle,
  type BarItemId,
  type EditorContext
} from '@peernotes/shared/format-toolbar'
import { extractHeadings } from '@peernotes/shared/note-info'
import {
  noteSaveReceipt,
  noteSyncState,
  SAVE_RECEIPT_DELAY_MS,
  type SaveStatus
} from '@peernotes/shared/note-save-receipt'
import { escapeLinkLabel } from '@peernotes/editor/src/html-to-markdown'
import type { EditorPosition } from '@peernotes/editor/position'
import editorHtml from '../generated/editorHtml'
import { deleteEmptyDraftAndClearPlace } from '../confirm'
import { shareAttachment } from '../components/noteinfo/useNoteInfo'
import { useBackendEvent } from '../hooks/useBackendEvent'
import { clearKeptPlace, getKeptPlace, keepPlace, loadKeptPlace, subscribeKeptPlace } from '../keptPlace'
import { registerFlush } from '../lifecycle'
import { saveLabels, syncLabel, syncText, userMessage } from '../labels'
import { useBackHandler, useBeforePop, useNav } from '../nav'
import { createNewNote, rememberNoteDestination } from '../newNote'
import { isHandwritten } from '@peernotes/shared/ink'
import Handwriting from '../ink/Handwriting'
import {
  listNoteAttachments,
  listNoteTitles,
  loadNoteImage,
  performImageAction,
  resolveNoteLink,
  type ImageAction,
  type ImageAttachment
} from '../noteActions'
import { getNotePreview, notePreviewWriter } from '../noteCache'
import { createSaveQueue } from '../saveQueue'
import { detailsPaneWidth, editorChromeLayer } from '../sheetState'
import {
  getEditorMode,
  getEditorPosition,
  getWrappedCodeLines,
  markScrollApplied,
  setCodeWrap,
  setEditorMode,
  setEditorPosition
} from '../screenMemory'
import { useSetting } from '../settings'
import { useAccountStatus } from '../account'
import { useTheme } from '../theme'
import type { Folder, Note, NoteSummary, Space } from '../types'

import { radii as corner, space as spacing, type as textSize, weight as textWeight } from '../theme/tokens'
type EditorParams = {
  spaceId?: string
  noteId?: string
  scrollTo?: number
  fromWikilink?: boolean
  focus?: 'body'
  draft?: boolean
  resume?: number
}

// The WebView batches local Yjs updates (50 ms / 50 ops, merged with
// Y.mergeUpdates) and RN sends each batch via notes.update. Yjs is not imported
// in RN (lib0 needs a webcrypto polyfill there). Before a flush the WebView is
// asked to emit its pending batch and acknowledge the flush. Slow devices
// can take longer than 400 ms to acknowledge.
const FLUSH_ACK_TIMEOUT_MS = 1000
const TITLE_SAVE_DELAY_MS = 800
const RENDERER_RESTART_WINDOW_MS = 60_000

function showUploadInProgress() {
  Alert.alert('Still adding to this note', 'Wait for your photos or files to finish before leaving.')
}

const TOOLBAR_HEIGHT = 49
const BAR_HEIGHT = 56
const NOTE_COLUMN_WIDTH = 680
// Breathing room the editor keeps around the caret when it scrolls.
const INSET_TOP = 8
const INSET_BOTTOM = 16
const WRITING_INSET_BOTTOM = 64
const SPACE_REFRESH_MS = 500
const SPACE_CONTENT_IDLE_MS = 1000
const SYNC_POLL_MS = 30_000

type SyncStatus = Parameters<typeof syncText>[0] & { spaceId: string }
type SyncSample = { state: SyncStatus['state']; saveRevision: number; text: string }

// Attachment reads/writes backing the image menu and pasted images (large
// images can take a while on a slow device).
const ATTACHMENT_TIMEOUT_MS = 120000
const DrawingModal = React.lazy(() => import('../drawing/DrawingModal'))

// Keep the title in the WebView's scroll surface and outside the Yjs document.
// The reading renderer replaces its children, so a direct-child observer
// restores the title when new Markdown is rendered.
const DOCUMENT_TITLE_SCRIPT = `
  if (!window.__pnDocumentTitle) {
    const post = (type, payload = {}) =>
      window.ReactNativeWebView.postMessage(JSON.stringify({ type, payload }));
    const heading = document.createElement('h1');
    const input = document.createElement('input');
    const title = document.createElement('div');
    title.className = 'pn-document-title';
    input.type = 'text';
    input.setAttribute('aria-label', 'Note title');
    input.placeholder = 'Untitled';
    heading.tabIndex = -1;
    let findOpen = false;
    let revision = 0;
    input.addEventListener('input', () => post('noteTitleInput', { title: input.value, revision: ++revision }));
    input.addEventListener('compositionstart', () => input.setAttribute('data-pn-composing', ''));
    input.addEventListener('compositionend', () => input.removeAttribute('data-pn-composing'));
    input.addEventListener('blur', () => post('noteTitleBlur'));
    input.addEventListener('focus', () => post('noteTitleFocused'));
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.defaultPrevented && !event.isComposing) input.blur();
    });
    const style = document.createElement('style');
    style.textContent = \`
      .pn-document-title {
        box-sizing: border-box;
        width: 100%;
        max-width: 72ch;
        margin-inline: auto;
        padding-block: ${spacing.xs}px;
        color: var(--pn-text);
        font: ${textWeight.semibold} ${textSize.display}px/36px var(--pn-writing-face, var(--pn-font, serif));
      }
      .pn-document-title h1, .pn-document-title input {
        display: block;
        box-sizing: border-box;
        width: 100%;
        margin: 0;
        padding: 0;
        border: 0;
        background: transparent;
        color: inherit;
        font: inherit;
        overflow-wrap: anywhere;
      }
      .pn-document-title input::placeholder { color: var(--pn-text-muted); }
      .pn-document-title input { min-height: ${spacing.xxxl}px; }
      .pn-document-title input:focus-visible {
        outline: 2px solid var(--pn-accent);
        border-radius: ${corner.control}px;
      }
      .cm-scroller.pn-has-title { position: relative; padding-top: var(--pn-title-height); }
      .cm-scroller > .pn-document-title { position: absolute; inset: 0 0 auto; }
    \`;
    document.head.appendChild(style);
    let scrollHost;
    const resize = new ResizeObserver(() => {
      if (scrollHost?.classList.contains('pn-has-title')) {
        scrollHost.style.setProperty('--pn-title-height', title.offsetHeight + 'px');
      }
    });
    resize.observe(title);
    const attach = () => {
      if (scrollHost && title.parentElement !== scrollHost) scrollHost.prepend(title);
    };
    const observer = new MutationObserver(attach);
    document.addEventListener('click', (event) => {
      if (event.target.closest?.('#editor-root') && document.querySelector('.peernotes-reading')) post('readingTap');
    }, true);
    document.addEventListener('keydown', (event) => {
      if (event.isComposing) return;
      let action;
      if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'f') {
        action = 'open';
      } else if (findOpen && event.key === 'Escape') {
        action = 'close';
      } else if (findOpen && event.key === 'Enter' && event.target.matches?.('.pn-document-title > .pn-find-current')) {
        action = event.shiftKey ? 'prev' : 'next';
      }
      if (action) {
        event.preventDefault();
        event.stopPropagation();
        post('findShortcut', { action });
      }
    }, true);
    window.__pnDocumentTitle = (state) => {
      findOpen = !!state.findOpen;
      const reading = state.mode === 'reading';
      const body = document.querySelector('.cm-content');
      body?.setAttribute('aria-label', state.mode === 'source' ? 'Markdown source' : 'Note body');
      const nextHost = document.querySelector(reading ? '.peernotes-reading' : '.cm-scroller');
      if (!nextHost) return false;
      if (scrollHost !== nextHost) {
        observer.disconnect();
        scrollHost?.classList.remove('pn-has-title');
        scrollHost = nextHost;
        if (reading) observer.observe(scrollHost, { childList: true });
        else scrollHost.classList.add('pn-has-title');
      }
      title.style.paddingInline = reading ? '' : state.marginsDp + 'px';
      input.spellcheck = state.spellCheck;
    input.readOnly = !!state.opening;
    input.tabIndex = state.opening ? -1 : 0;
      input.setAttribute('autocorrect', state.spellCheck ? 'on' : 'off');
      input.setAttribute('autocapitalize', state.spellCheck ? 'sentences' : 'none');
      // A host render can arrive after the next input event.
      if (state.revision >= revision) {
        revision = state.revision;
        if (input.value !== state.title) input.value = state.title;
        heading.textContent = state.title || 'Untitled';
      }
      const field = state.editable ? input : heading;
      if (field.parentElement !== title) title.replaceChildren(field);
      attach();
      if (!reading) scrollHost.style.setProperty('--pn-title-height', title.offsetHeight + 'px');
      if (state.focusTitle && state.editable && document.activeElement !== input) {
        input.focus();
        input.select();
      }
      return true;
    };
    window.__pnFocusNoteTitle = () => {
      if (input.isConnected) {
        input.focus();
        input.select();
      }
    };
  }
`

const appliedWikilinks = new WeakSet<EditorParams>()
const editorRouteViews = new WeakMap<object, NoteView>()

// v2 editor: the body is the shared CodeMirror editor in a WebView, bound to
// the note's Yjs document. The WebView emits incremental Yjs updates, batched
// for 50 ms and sent via notes.update; remote updates arrive as
// `note.remoteUpdate` events and are forwarded into the WebView. The title
// renames on blur; everything flushes on back/unmount (and on app background
// through registerFlush — see src/lifecycle.ts).
export default function Editor() {
  const nav = useNav()
  const { current: route } = nav
  const theme = useTheme()

  // Params are captured once at mount (see FolderNotes.tsx). The note is
  // always created before this screen is pushed, so noteId is present.
  const [params] = useState(() => (route.params ?? {}) as EditorParams)
  const spaceId = params.spaceId ?? ''
  const noteId = params.noteId ?? ''
  const focusBody = params.focus === 'body'
  const draft = params.draft === true
  const [defaultView] = useSetting<'live' | 'reading'>('editor.defaultView', 'live')

  const [note, setNote] = useState<Note | null>(null)
  const [loadedPreview, setLoadedPreview] = useState<ReturnType<typeof getNotePreview>>()
  const [loadIssue, setLoadIssue] = useState<{ reason: string | null } | null>(null)
  const [spaces, setSpaces] = useState<Space[] | null>(null)
  const [spaceError, setSpaceError] = useState<string | null>(null)
  const space = spaces?.find((item) => item.spaceId === spaceId)
  const [folders, setFolders] = useState<Folder[] | null>(null)
  const [sync, setSync] = useState<SyncSample | null>(null)
  const [syncDetailsOpen, setSyncDetailsOpen] = useState(false)
  const writable = canWrite(space)
  const [{ title, revision }, setTitle] = useState({ title: '', revision: 0 })
  // The screen unmounts under pushed screens (App.tsx renders only the top
  // route) and remounts on the way back, so the mode is remembered per note
  // in screenMemory — reading mode survives the image viewer and History.
  const [mode, setMode] = useState<NoteView>(() => {
    const routeView = editorRouteViews.get(route)
    if (routeView) return routeView
    if (typeof params.resume === 'number') return 'reading'
    if (focusBody || draft || (typeof params.scrollTo === 'number' && !params.fromWikilink)) return 'live'
    return getEditorMode<NoteView>(spaceId, noteId) ?? defaultView
  })
  const [keyboardTools] = useSetting<string[]>('editor.keyboardTools')
  const [webViewReady, setWebReady] = useState(false)
  // The WebView can report ready while notes.get is still resolving. Once
  // handwriting takes over, stop sending it text-editor metadata and settings.
  const webReady = webViewReady && !(note && isHandwritten(note.body))
  const [webOpened, setWebOpened] = useState(false)
  const [webVersion, setWebVersion] = useState(0)
  const [rendererRecovery, setRendererRecovery] = useState<{ reason: string | null } | null>(null)
  const [keyboardUp, setKeyboardUp] = useState(false)
  const [penDrawing] = useSetting<boolean>('beta.penDrawing', false)
  const drawingEnabled = Platform.OS === 'android' && penDrawing === true
  const [webImages] = useSetting<boolean>('privacy.webImages', false)
  const [originalImages] = useSetting<boolean>('editor.originalImages', false)
  const [spellCheck] = useSetting<boolean>('editor.spellCheck', true)
  const [showCursors] = useSetting<boolean>('editor.showCursors', true)
  const [font] = useSetting<'serif' | 'sans' | 'mono'>('appearance.writingFont', 'serif')
  const [sizeSp] = useSetting<number>('appearance.mobileTextSize', 17)
  const [lineHeight] = useSetting<number>('appearance.lineSpacing', 1.6)
  const [marginsDp] = useSetting<number>('appearance.margins', 16)
  const [typewriter] = useSetting<boolean>('editor.typewriterScrolling', false)
  const [focus] = useSetting<boolean>('editor.focusMode', false)
  const { status: account } = useAccountStatus()
  const windowSize = useWindowDimensions()
  const insets = useSafeAreaInsets()
  const [{ status, saveRevision }, setStatus] = useState<{ status: SaveStatus; saveRevision: number }>({
    status: 'clean',
    saveRevision: 0
  })
  const [showSaving, setShowSaving] = useState(false)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [toolSheet, setToolSheet] = useState<'insert' | 'formatting' | 'shortcuts' | null>(null)
  const restoreAccessoryFocus = useRef(false)
  const sheetItems = useRef<BarItemId[]>([])
  const [sheetOpen, setSheetOpen] = useState(false)
  const [aiOpen, setAiOpen] = useState<{ routeKey: number; webVersion: number } | null>(null)
  useEffect(() => setAiOpen(null), [route.key, webVersion])
  const detailsWidth = sheetOpen ? detailsPaneWidth(windowSize.width) : 0
  const [menuOpen, setMenuOpen] = useState(false)
  const [destinationOpen, setDestinationOpen] = useState(false)
  const [draftHasText, setDraftHasText] = useState(false)
  const [kept, setKept] = useState(getKeptPlace)
  const [imageMenu, setImageMenu] = useState<{
    hash: string
    pos?: number
    removePos?: number
    hasSize?: boolean
  } | null>(null)
  const [typographyOpen, setTypographyOpen] = useState(false)
  const [readingBarVisible, setReadingBarVisible] = useState(true)
  const [findQuery, setFindQuery] = useState<string | null>(null)
  const [findResult, setFindResult] = useState<{
    count: number
    index: number
    invalid?: boolean
    inTitle?: boolean
    bodyCount?: number
  }>({ count: 0, index: 0 })
  const [findOptions, setFindOptions] = useState({ caseSensitive: false, wholeWord: false, regex: false })
  const [replacement, setReplacement] = useState('')
  const findOpen = findQuery !== null
  const findInput = useRef<React.ComponentRef<typeof TextInput>>(null)
  const keyboardInput = useRef<React.ComponentRef<typeof TextInput>>(null)
  const [recents, setRecents] = useState<PlusItemId[]>([])
  const focusedNewRef = useRef(focusBody && editorRouteViews.has(route))
  const focusOnEditRef = useRef(false)
  const autoTitleRef = useRef(false)
  const movingDestinationRef = useRef(false)
  const restoreDestinationFocus = useRef(false)
  const keepRequestedRef = useRef(false)
  const [bodyFocused, setBodyFocused] = useState(false)
  const [titleFocused, setTitleFocused] = useState(false)
  const [context, setContext] = useState<EditorContext>({
    hasSelection: false,
    list: null,
    listDepth: 0,
    heading: 0,
    inCode: false,
    formatting: {},
    canUndo: false,
    canRedo: false
  })
  const contextRef = useRef(context)
  const draftHasTextRef = useRef(false)

  // Latest values/flags for the async save paths (kept out of state so the
  // debounce doesn't resubscribe on every keystroke).
  const titleRef = useRef('')
  const webRef = useRef<React.ElementRef<typeof WebView>>(null)
  const [saveQueue] = useState(createSaveQueue)
  const webVersionRef = useRef(0)
  const rendererLostRef = useRef(false)
  const rendererCrashesRef = useRef<number[]>([])
  const reloadingRef = useRef(false)
  const reloadAgainRef = useRef(false)
  const reloadPendingRef = useRef<string[]>([])
  const reloadReadyRef = useRef<{ reqId: number; finish: (ready: boolean) => void } | null>(null)
  const reloadErrorRef = useRef<string | null>(null)
  const mountedRef = useRef(true)
  // Remote updates waiting for the WebView to open its snapshot.
  const queuedRemoteRef = useRef<string[]>([])
  const openedRef = useRef(false)
  const scrollRouteRef = useRef<{ route: typeof route; webVersion: number } | null>(null)
  const noteRef = useRef<Note | null>(null)
  const titleDirtyRef = useRef(false)
  const pendingTitleRef = useRef<string | null>(null)
  const savingRef = useRef(0)
  const saveRevisionRef = useRef(0)
  const statusRef = useRef<SaveStatus>('clean')
  const scheduleSyncRef = useRef<() => void>(() => {})
  const errRef = useRef<string | null>(null)
  const saveErrorsRef = useRef<{ title: string | null; body: string | null; recovery: string | null }>({
    title: null,
    body: null,
    recovery: null
  })
  const reloadNoteRef = useRef<() => Promise<void>>(async () => {})
  const sendingRef = useRef<Promise<void> | null>(null)
  const renamingRef = useRef<Promise<boolean> | null>(null)
  const postToWebRef = useRef<(type: string, payload?: object) => void>(() => {})
  const flushRequestRef = useRef(0)
  const flushAckWaitersRef = useRef(new Map<number, (result: 'saved' | 'uploads') => void>())
  const leavingAfterSaveRef = useRef(false)
  const leavePendingRef = useRef(false)
  const uploadsRef = useRef(0)
  const photoRequestRef = useRef(0)
  const photoWaitersRef = useRef(new Map<number, (ok: boolean) => void>())

  const updateStatus = useCallback(() => {
    const next: SaveStatus =
      errRef.current !== null
        ? 'error'
        : savingRef.current > 0
          ? 'saving'
          : titleDirtyRef.current || saveQueue.hasUnsaved()
            ? 'dirty'
            : 'clean'
    if (statusRef.current !== next) {
      statusRef.current = next
      setStatus({ status: next, saveRevision: saveRevisionRef.current })
    }
  }, [saveQueue])

  const applyError = useCallback(
    (message: string | null) => {
      const { title, body, recovery } = saveErrorsRef.current
      const next = message ?? reloadErrorRef.current ?? body ?? title ?? recovery
      if (errRef.current !== next) {
        errRef.current = next
        setErrorMsg(next)
      }
      updateStatus()
    },
    [updateStatus]
  )

  const recoveryJournal = useMemo(() => {
    const key = editorRecoveryKey(spaceId, noteId)
    return createEditorRecovery([
      new File(Paths.document, `editor-recovery-${key}-0.json`),
      new File(Paths.document, `editor-recovery-${key}-1.json`)
    ])
  }, [spaceId, noteId])

  const recoveryCheckpoint = useMemo(
    () =>
      createRecoveryCheckpoint(() => {
        if (!mountedRef.current) return false
        try {
          recoveryJournal.write({ title: pendingTitleRef.current, updates: saveQueue.snapshot() })
          if (saveErrorsRef.current.recovery !== null) {
            saveErrorsRef.current.recovery = null
            applyError(null)
          }
          return true
        } catch (e) {
          saveErrorsRef.current.recovery = userMessage(e)
          applyError(null)
          return false
        }
      }),
    [recoveryJournal, saveQueue, applyError]
  )
  const { schedule: scheduleRecovery, flush: persistRecovery } = recoveryCheckpoint

  const loadNote = useCallback(async () => {
    if (spaceId === '' || noteId === '') return
    const rememberPreview = notePreviewWriter(spaceId, noteId)
    setLoadIssue(null)
    try {
      let n = await call<Note>('notes.get', { spaceId, noteId })
      if (!mountedRef.current || reloadingRef.current || noteRef.current !== null) return
      if (n.deleted) {
        rememberPreview()
        setLoadIssue({ reason: null })
        return
      }
      const recovery = recoveryJournal.read()
      const name = recovery.title ?? n.name
      setLoadedPreview(rememberPreview(name, isHandwritten(n.body) ? 'Handwritten note' : n.body))
      if (recovery.updates.length > 0 && !n.ydoc) {
        const { update } = await call<{ update: string }>('notes.diff', { spaceId, noteId, stateVector: 'AA==' })
        n = { ...n, ydoc: update }
      }
      if (!mountedRef.current || reloadingRef.current || noteRef.current !== null) return
      setLoadIssue(null)
      setNote(n)
      setTitle({ title: name, revision: 0 })
      noteRef.current = n
      titleRef.current = name
      autoTitleRef.current = recovery.title === null && draft && n.name === 'Untitled'
      const hasText = draft && n.body !== ''
      if (draftHasTextRef.current !== hasText) {
        draftHasTextRef.current = hasText
        setDraftHasText(hasText)
      }
      pendingTitleRef.current = recovery.title
      titleDirtyRef.current = recovery.title !== null
      savingRef.current = 0
      saveQueue.add(recovery.updates)
      reloadPendingRef.current = recovery.updates
      applyError(null)
    } catch (e) {
      if (!mountedRef.current || reloadingRef.current || noteRef.current !== null) return
      const missing = e instanceof ApiError && e.code === 'NOT_FOUND'
      if (missing) rememberPreview()
      setLoadIssue({ reason: missing ? null : userMessage(e) })
    }
  }, [spaceId, noteId, draft, applyError, recoveryJournal, saveQueue])

  useEffect(() => {
    void loadNote()
  }, [loadNote])

  useEffect(() => {
    const unsubscribe = subscribeKeptPlace(setKept)
    void loadKeptPlace().then(() => {
      if (mountedRef.current) setKept(getKeptPlace())
    })
    return unsubscribe
  }, [])

  const spaceRequest = useRef(0)
  const refreshSpace = useCallback(async () => {
    const request = ++spaceRequest.current
    try {
      const list = await call<Space[]>('spaces.list', {})
      if (mountedRef.current && request === spaceRequest.current) {
        setSpaces((previous) => (JSON.stringify(previous) === JSON.stringify(list) ? previous : list))
        setSpaceError(null)
      }
    } catch (e) {
      if (mountedRef.current && request === spaceRequest.current) {
        setSpaces(null)
        setSpaceError(userMessage(e))
      }
    }
  }, [])
  useEffect(() => void refreshSpace(), [refreshSpace])
  useBackendEvent('spaces.changed', refreshSpace)

  const refreshFolders = useCallback(async () => {
    try {
      const list = await call<Folder[]>('folders.list', { spaceId })
      if (mountedRef.current) setFolders(list.filter((folder) => !folder.deleted))
    } catch {
      if (mountedRef.current) setFolders((previous) => previous ?? [])
    }
  }, [spaceId])

  const pendingSave = status === 'dirty' || status === 'saving'
  useEffect(() => {
    if (!pendingSave) return
    const timer = setTimeout(() => setShowSaving(true), SAVE_RECEIPT_DELAY_MS)
    return () => {
      clearTimeout(timer)
      setShowSaving(false)
    }
  }, [pendingSave])

  useEffect(() => {
    if (!spaceId || !noteId) return
    let disposed = false
    let busy = false
    let queued = false
    let refreshTimer: ReturnType<typeof setTimeout> | null = null
    let pollTimer: ReturnType<typeof setInterval> | null = null
    const isActive = () => !disposed && AppState.currentState === 'active'
    const scheduleSync = () => {
      if (!isActive() || refreshTimer !== null) return
      refreshTimer = setTimeout(() => {
        refreshTimer = null
        void refreshSync()
      }, SPACE_REFRESH_MS)
    }
    const refreshSync = async () => {
      if (!isActive()) return
      if (busy) {
        queued = true
        return
      }
      busy = true
      // A request started before the last save acknowledged may describe the previous edit.
      const revision = saveRevisionRef.current
      try {
        const spaces = await call<SyncStatus[]>('sync.status')
        if (!isActive()) return
        const current = spaces.find((space) => space.spaceId === spaceId)
        const next = current && {
          state: current.state,
          saveRevision: current.state === 'up-to-date' ? revision : 0,
          text: syncText(current)
        }
        setSync((previous) =>
          previous?.state === next?.state &&
          previous?.saveRevision === next?.saveRevision &&
          previous?.text === next?.text
            ? previous
            : (next ?? null)
        )
      } catch {
        if (isActive()) setSync(null)
      } finally {
        busy = false
        if (queued) {
          queued = false
          scheduleSync()
        }
      }
    }
    const stopPolling = () => {
      if (pollTimer !== null) clearInterval(pollTimer)
      if (refreshTimer !== null) clearTimeout(refreshTimer)
      pollTimer = null
      refreshTimer = null
    }
    const updatePolling = () => {
      stopPolling()
      if (!isActive()) return
      void refreshSync()
      pollTimer = setInterval(() => void refreshSync(), SYNC_POLL_MS)
    }
    scheduleSyncRef.current = scheduleSync
    const listener = AppState.addEventListener('change', updatePolling)
    updatePolling()
    return () => {
      disposed = true
      listener.remove()
      stopPolling()
    }
  }, [spaceId, noteId])

  const scheduleSync = useCallback(() => scheduleSyncRef.current(), [])
  useBackendEvent('spaces.changed', scheduleSync)
  useBackendEvent('account.changed', scheduleSync)
  useBackendEvent('versions.changed', scheduleSync)

  const acknowledgeSave = useCallback(() => {
    saveRevisionRef.current++
    scheduleSync()
  }, [scheduleSync])

  useEffect(() => {
    if (spaceId) void refreshFolders()
  }, [spaceId, refreshFolders])

  const flushTitle = useCallback(async () => {
    while (renamingRef.current) {
      if (!(await renamingRef.current)) return
    }
    if (!titleDirtyRef.current) return
    const snapshot = titleRef.current
    titleDirtyRef.current = false
    savingRef.current += 1
    saveErrorsRef.current.title = null
    applyError(null)
    const run = (async () => {
      try {
        await call('notes.rename', { spaceId, noteId, name: snapshot })
        acknowledgeSave()
        if (pendingTitleRef.current === snapshot) pendingTitleRef.current = null
        savingRef.current -= 1
        applyError(null)
        if (mountedRef.current) scheduleRecovery()
        return true
      } catch (e) {
        titleDirtyRef.current = true
        savingRef.current -= 1
        saveErrorsRef.current.title = userMessage(e)
        applyError(null)
        return false
      }
    })().finally(() => {
      renamingRef.current = null
    })
    renamingRef.current = run
    await run
  }, [spaceId, noteId, acknowledgeSave, applyError, scheduleRecovery])

  const drainPending = useCallback(async () => {
    const canSend = () => !reloadingRef.current || rendererLostRef.current
    try {
      if (!canSend() || !saveQueue.hasPending()) return
      savingRef.current += 1
      saveErrorsRef.current.body = null
      applyError(null)
      try {
        while (canSend() && saveQueue.hasPending()) {
          await saveQueue.drain(
            (update) => call('notes.update', { spaceId, noteId, update }),
            () => {
              acknowledgeSave()
              if (mountedRef.current) scheduleRecovery()
            },
            canSend
          )
        }
      } catch (e) {
        saveErrorsRef.current.body = userMessage(e)
        persistRecovery()
      } finally {
        savingRef.current -= 1
        applyError(null)
      }
    } finally {
      sendingRef.current = null
    }
  }, [spaceId, noteId, acknowledgeSave, applyError, saveQueue, scheduleRecovery, persistRecovery])

  const sendPending = useCallback((): Promise<void> => {
    // One drain loop at a time; later calls join it (it re-checks the queue).
    if (sendingRef.current !== null) return sendingRef.current
    const run = Promise.resolve().then(drainPending)
    sendingRef.current = run
    return run
  }, [drainPending])

  const flushBody = useCallback(
    async (leave = false) => {
      persistRecovery()
      if (leave && uploadsRef.current > 0) return 'uploads'
      // Ask the WebView to emit anything it is still batching, then send.
      let result: 'saved' | 'uploads' | 'timeout' = 'saved'
      if (mountedRef.current && openedRef.current) {
        const reqId = ++flushRequestRef.current
        result = await new Promise<'saved' | 'uploads' | 'timeout'>((resolve) => {
          const timeout = setTimeout(() => {
            flushAckWaitersRef.current.delete(reqId)
            resolve('timeout')
          }, FLUSH_ACK_TIMEOUT_MS)
          flushAckWaitersRef.current.set(reqId, (ack) => {
            clearTimeout(timeout)
            flushAckWaitersRef.current.delete(reqId)
            resolve(ack)
          })
          postToWebRef.current('command', { name: 'flush', reqId, ...(leave && { arg: 'leave' }) })
        })
      }
      persistRecovery()
      if (result !== 'uploads') await sendPending()
      return result
    },
    [sendPending, persistRecovery]
  )

  const flush = useCallback(async () => {
    let result
    if (draft) {
      const renaming = renamingRef.current
      result = await flushBody()
      if (!renaming || (await renaming)) await flushTitle()
    } else {
      const [, bodyResult] = await Promise.all([flushTitle(), flushBody()])
      result = bodyResult
    }
    if (result === 'timeout') applyError('The editor did not finish saving. Try again.')
    else if (!titleDirtyRef.current && !saveQueue.hasUnsaved()) applyError(null)
    if (mountedRef.current) persistRecovery()
    else if (pendingTitleRef.current === null && !saveQueue.hasUnsaved()) recoveryJournal.clearIfCurrent()
    return result === 'saved'
  }, [draft, flushTitle, flushBody, applyError, persistRecovery, recoveryJournal, saveQueue])

  // Keep the latest flush handle for cleanup / background-flush subscribers.
  const flushRef = useRef(flush)
  flushRef.current = flush

  // Flush pending edits when the screen unmounts: on a pop, or when another
  // screen is pushed on top — App.tsx renders only the top route, so the
  // editor unmounts and remounts on the way back. The app-level handler in
  // App.tsx flushes via registerFlush before suspending the backend when the
  // app goes to the background.
  useEffect(() => {
    mountedRef.current = true
    const params = { spaceId, noteId }
    const photoWaiters = photoWaitersRef.current
    const opened = call('notes.open', params).catch((e) => {
      applyError(userMessage(e))
    })
    return () => {
      if (!leavingAfterSaveRef.current && noteRef.current !== null) persistRecovery()
      // A reopened editor may already be journaling new edits when this save finishes.
      mountedRef.current = false
      for (const finish of photoWaiters.values()) finish(false)
      reloadingRef.current = false
      reloadReadyRef.current?.finish(false)
      const flushed = leavingAfterSaveRef.current ? Promise.resolve() : flushRef.current()
      void Promise.all([opened, flushed])
        .finally(() => call('notes.close', params))
        .catch((e) => {
          applyError(userMessage(e))
        })
    }
  }, [spaceId, noteId, applyError, persistRecovery])

  useEffect(() => {
    return registerFlush(async () => {
      persistRecovery()
      if (!(await flushRef.current())) persistRecovery()
    })
  }, [persistRecovery])

  // Confirm any editor leave: flush the WebView, await the pending save, and
  // stay put when the save fails. Called from header/hardware/gesture back and
  // from in-editor navigation (wikilink, image viewer, history, etc.).
  const unlockLeave = useCallback(() => {
    leavingAfterSaveRef.current = false
    leavePendingRef.current = false
    postToWebRef.current('command', { name: 'cancelLeave' })
    if (reloadAgainRef.current) void reloadNoteRef.current()
  }, [])

  const confirmLeave = useCallback(async (): Promise<boolean> => {
    if (leavePendingRef.current || (reloadingRef.current && !rendererLostRef.current)) return false
    leavePendingRef.current = true
    try {
      for (;;) {
        const result = await flushBody(true)
        if (result === 'uploads') {
          showUploadInProgress()
          return false
        }
        await flushTitle()
        if (!mountedRef.current) return false
        if (result === 'saved' && pendingTitleRef.current === null && !saveQueue.hasUnsaved()) {
          persistRecovery()
          leavingAfterSaveRef.current = true
          return true
        }
        const action = await new Promise<'stay' | 'discard' | 'retry'>((resolve) => {
          Alert.alert('Not saved', 'Retry / Discard changes / Stay', [
            { text: 'Stay', style: 'cancel', onPress: () => resolve('stay') },
            { text: 'Discard', style: 'destructive', onPress: () => resolve('discard') },
            { text: 'Retry', onPress: () => resolve('retry') }
          ])
        })
        if (action === 'stay') return false
        if (action === 'discard') {
          saveQueue.discard()
          pendingTitleRef.current = null
          scheduleRecovery()
          persistRecovery()
          leavingAfterSaveRef.current = true
          return true
        }
      }
    } finally {
      if (!leavingAfterSaveRef.current) unlockLeave()
    }
  }, [flushBody, flushTitle, persistRecovery, saveQueue, scheduleRecovery, unlockLeave])

  const proposeLeave = useCallback(
    async (navigate: () => unknown): Promise<void> => {
      if (!(await confirmLeave())) return
      try {
        if ((await navigate()) === false) unlockLeave()
      } catch (e) {
        unlockLeave()
        throw e
      }
    },
    [confirmLeave, unlockLeave]
  )

  const beforePop = useCallback(async (): Promise<boolean> => {
    if (leavingAfterSaveRef.current) return true
    if (movingDestinationRef.current) return false
    return confirmLeave()
  }, [confirmLeave])

  useBeforePop(beforePop)

  // Pushing a link to this note keeps the keyed Editor mounted. Its next
  // navigation still needs to flush any edits made after the heading jump.
  useEffect(() => {
    if (leavingAfterSaveRef.current) unlockLeave()
  }, [route, unlockLeave])

  const onTitleChange = useCallback(
    (value: string, editRevision?: number) => {
      setTitle((previous) => ({ title: value, revision: editRevision ?? previous.revision }))
      titleRef.current = value
      pendingTitleRef.current = value
      titleDirtyRef.current = true
      applyError(null)
      scheduleRecovery()
    },
    [applyError, scheduleRecovery]
  )

  // Leaving also saves the title, but Android can close the app before that happens.
  useEffect(() => {
    if (!titleDirtyRef.current) return
    const timer = setTimeout(() => void flushTitle(), TITLE_SAVE_DELAY_MS)
    return () => clearTimeout(timer)
  }, [title, flushTitle])

  // --- WebView bridge ------------------------------------------------------
  const postToWeb = useCallback((type: string, payload: object = {}) => {
    const json = JSON.stringify({ type, payload })
    webRef.current?.injectJavaScript(`window.__pnReceive && window.__pnReceive(${JSON.stringify(json)});true;`)
    if (type === 'focus') keyboardInput.current?.focus()
  }, [])
  postToWebRef.current = postToWeb
  const aiBridge = useAiEditorBridge(postToWeb)
  const acceptAiReply = aiBridge.accept
  const editable = webOpened && writable && !destinationOpen && (!draft || folders !== null)
  const canDraw = drawingEnabled && editable && mode !== 'reading'
  const {
    session: drawing,
    open: openDrawing,
    offerEdit,
    reply: drawingReply,
    rememberImages,
    save: saveDrawing,
    close: closeDrawing
  } = useDrawingEditor(
    canDraw,
    postToWeb,
    async () => (await flush()) && !saveQueue.hasUnsaved() && errRef.current === null,
    webVersion
  )

  const openFind = useCallback(() => {
    if (findOpen) {
      findInput.current?.focus()
      return
    }
    restoreAccessoryFocus.current = false
    setToolSheet(null)
    setFindResult({ count: 0, index: 0 })
    setFindQuery('')
    setReplacement('')
    setFindOptions({ caseSensitive: false, wholeWord: false, regex: false })
  }, [findOpen])

  const closeFind = useCallback(() => {
    setFindQuery(null)
    setFindResult({ count: 0, index: 0 })
    setReadingBarVisible(true)
    Keyboard.dismiss()
    postToWeb('findClose', { restoreFocus: true })
  }, [postToWeb])

  useEffect(() => {
    if (!findOpen || Platform.OS !== 'android') return
    const subscription = DeviceEventEmitter.addListener('pnFindEscape', closeFind)
    return () => subscription.remove()
  }, [findOpen, closeFind])

  const findMatch = useCallback(
    (direction: 'next' | 'prev') => {
      if (findQuery !== null) postToWeb('find', { query: findQuery, direction, title, ...findOptions })
    },
    [findQuery, findOptions, postToWeb, title]
  )

  const RECENTS_FILE = 'plus-recents.json'
  const loadRecents = useCallback(async () => {
    try {
      const file = new File(Paths.document, RECENTS_FILE)
      if (!file.exists) return
      const text = await file.text()
      const parsed = JSON.parse(text) as unknown
      if (!Array.isArray(parsed)) return
      const valid = parsed.filter(
        (id): id is PlusItemId => typeof id === 'string' && INSERT_ITEM_IDS.includes(id as PlusItemId)
      )
      setRecents(valid.slice(0, 4))
    } catch {
      // Failing silently is safe: recents are a convenience, not user data.
    }
  }, [])
  const saveRecents = useCallback(async (next: PlusItemId[]) => {
    try {
      const file = new File(Paths.document, RECENTS_FILE)
      if (!file.exists) file.create()
      await file.write(JSON.stringify(next.slice(0, 4)))
    } catch {
      // Failing silently is safe: recents are a convenience, not user data.
    }
  }, [])

  useEffect(() => {
    void loadRecents()
  }, [loadRecents])

  const recordRecent = useCallback(
    (id: PlusItemId) => {
      setRecents((prev) => {
        const next = [id, ...prev.filter((x) => x !== id)].slice(0, 4)
        void saveRecents(next)
        return next
      })
    },
    [saveRecents]
  )

  const sendCommand = useCallback(
    (name: string, arg?: string) => {
      postToWeb('command', { name, arg })
    },
    [postToWeb]
  )

  const openToolSheet = (sheet: 'insert' | 'formatting' | 'shortcuts', fromAccessory = false) => {
    restoreAccessoryFocus.current = fromAccessory
    setToolSheet(sheet)
    Keyboard.dismiss()
    postToWeb('command', { name: 'blur' })
  }

  const closeToolSheet = useCallback(() => {
    setToolSheet(null)
    if (restoreAccessoryFocus.current) postToWeb('command', { name: 'focus' })
    restoreAccessoryFocus.current = false
  }, [postToWeb])

  const hideKeyboard = useCallback(() => {
    Keyboard.dismiss()
    postToWeb('command', { name: 'blur' })
  }, [postToWeb])

  const insertImageAssets = useCallback(async (assets: ImagePicker.ImagePickerAsset[]) => {
    const version = webVersionRef.current
    const failures: string[] = []
    for (const [index, asset] of assets.entries()) {
      const photoIndex = index + 1
      const description = `photo ${photoIndex} of ${assets.length}`
      let base64: string | null | undefined
      try {
        base64 = asset.base64 || (await new File(asset.uri).base64())
      } catch {
        base64 = null
      }
      if (!mountedRef.current) return
      if (!base64) {
        failures.push(`Couldn't read ${description}`)
        continue
      }
      if (version !== webVersionRef.current) {
        failures.push(`Couldn't add ${description}`)
        break
      }
      const reqId = ++photoRequestRef.current
      const added = await new Promise<boolean>((resolve) => {
        const finish = (ok: boolean) => {
          clearTimeout(timer)
          photoWaitersRef.current.delete(reqId)
          resolve(ok)
        }
        const timer = setTimeout(() => finish(false), ATTACHMENT_TIMEOUT_MS)
        photoWaitersRef.current.set(reqId, finish)
        postToWebRef.current('command', {
          name: 'insertImage',
          reqId,
          arg: JSON.stringify({
            name: asset.fileName ?? 'Image.jpg',
            mime: asset.mimeType ?? 'image/jpeg',
            base64,
            width: asset.width ?? 0,
            height: asset.height ?? 0,
            photoIndex,
            photoCount: assets.length
          })
        })
      })
      if (!added) failures.push(`Couldn't add ${description}`)
      if (!mountedRef.current) return
      if (version !== webVersionRef.current) break
    }
    if (failures.length > 0) Alert.alert(failures[0], failures.slice(1).join('\n') || undefined)
  }, [])

  const alertPermission = useCallback((feature: string) => {
    Alert.alert(
      `${feature} access needed`,
      `PeerNotes needs permission to use ${feature.toLowerCase()} for adding to notes.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Open settings',
          onPress: () => {
            void Linking.openSettings()
          }
        }
      ]
    )
  }, [])

  const withUpload = useCallback(async (upload: () => Promise<void>) => {
    if (leavePendingRef.current || reloadingRef.current) return
    uploadsRef.current += 1
    try {
      await upload()
    } finally {
      uploadsRef.current -= 1
    }
  }, [])

  const onPickPhoto = useCallback(
    () =>
      withUpload(async () => {
        const result = await ImagePicker.launchImageLibraryAsync({
          mediaTypes: ['images'],
          allowsMultipleSelection: true,
          selectionLimit: 10,
          quality: 1
        })
        if (!result.canceled) await insertImageAssets(result.assets)
      }),
    [insertImageAssets, withUpload]
  )

  const onCamera = useCallback(
    () =>
      withUpload(async () => {
        const response = await ImagePicker.requestCameraPermissionsAsync()
        if (response.status !== 'granted') {
          alertPermission('Camera')
          return
        }
        const result = await ImagePicker.launchCameraAsync({ base64: true })
        if (!result.canceled) await insertImageAssets(result.assets)
      }),
    [alertPermission, insertImageAssets, withUpload]
  )

  const onPickFile = useCallback(
    () =>
      withUpload(async () => {
        if (!spaceId) return
        const result = await DocumentPicker.getDocumentAsync({ multiple: false, copyToCacheDirectory: true })
        if (result.canceled || !result.assets || result.assets.length === 0) return
        const asset = result.assets[0]
        try {
          const base64 = await new File(asset.uri).base64()
          const name = asset.name || 'File'
          const mime = asset.mimeType || 'application/octet-stream'
          if (mime.startsWith('image/')) {
            postToWebRef.current('command', {
              name: 'insertImage',
              arg: JSON.stringify({ name, mime, base64, width: 0, height: 0 })
            })
          } else {
            // attachment.put returns { hash, alreadyStored } — the link needs the hash.
            const res = await call<{ hash: string }>(
              'attachment.put',
              {
                spaceId,
                name,
                mime,
                data: base64,
                width: undefined,
                height: undefined
              },
              { timeoutMs: 60000 }
            )
            postToWebRef.current('command', {
              name: 'insertText',
              arg: `[${escapeLinkLabel(name)}](attachment:${res.hash})`
            })
          }
        } catch (e) {
          Alert.alert('Couldn\u2019t add file', userMessage(e))
        }
      }),
    [spaceId, withUpload]
  )

  const onPasteImage = useCallback(
    () =>
      withUpload(async () => {
        const result = await insertImageFromClipboard(postToWebRef.current)
        if (result === 'failed') Alert.alert("Couldn't read the clipboard")
        else if (result === 'empty')
          Alert.alert('No image on the clipboard', 'Copy a photo first, then tap Paste image.')
      }),
    [withUpload]
  )

  const openWikilink = useCallback(
    (target: string) => {
      void proposeLeave(async () => {
        const source = noteRef.current
        if (!source) return false
        try {
          const destination = await resolveNoteLink(spaceId, source, target, undefined, async (name) => {
            if (!mountedRef.current) return false
            if (!writable) {
              const message = `There’s no note called “${name}”.`
              if (Platform.OS === 'android') ToastAndroid.show(message, ToastAndroid.SHORT)
              else Alert.alert(message)
              return false
            }
            const confirmed = await new Promise<boolean>((resolve) => {
              Alert.alert(`Create note “${name}”?`, undefined, [
                { text: 'Cancel', style: 'cancel', onPress: () => resolve(false) },
                { text: 'Create', onPress: () => resolve(true) }
              ])
            })
            return confirmed && mountedRef.current
          })
          if (!destination) return false
          await nav.push('editor', destination)
        } catch (e) {
          Alert.alert('Couldn’t open link', userMessage(e))
          return false
        }
      })
    },
    [spaceId, nav, proposeLeave, writable]
  )

  // External http(s) links leave the app — confirm first, since the WebView
  // has no way back into PeerNotes.
  const openLink = useCallback((href: string) => {
    if (!/^https?:\/\//i.test(href)) return
    Alert.alert('Open link', href, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Open',
        onPress: () => {
          void Linking.openURL(href)
        }
      }
    ])
  }, [])

  const runImageAction = useCallback(
    async (action: ImageAction, hash: string) => {
      let image: ImageAttachment
      try {
        image = await call<ImageAttachment>('attachment.get', { spaceId, hash }, { timeoutMs: ATTACHMENT_TIMEOUT_MS })
        if (!image?.mime?.startsWith('image/') || typeof image.data !== 'string') throw new Error()
      } catch {
        Alert.alert('Couldn’t load image')
        return
      }
      try {
        if (await performImageAction(action, image, hash)) Alert.alert('Image saved')
      } catch (e) {
        Alert.alert('Couldn’t ' + action.toLowerCase() + ' the image', userMessage(e))
      }
    },
    [spaceId]
  )

  const closeImageMenu = () => setImageMenu(null)
  const chooseImageAction = (action: () => void) => () => {
    closeImageMenu()
    action()
  }

  const onWebMessage = useCallback(
    (event: WebViewMessageEvent) => {
      let msg: {
        type?: string
        payload?: {
          updateB64?: string
          update?: string
          target?: string
          href?: string
          reqId?: number | string
          text?: string
          hash?: string
          dataUrl?: string | null
          x?: number
          y?: number
          pos?: number
          removePos?: number
          hasSize?: boolean
          name?: string
          mime?: string
          base64?: string
          width?: number
          height?: number
          error?: string
          count?: number
          index?: number
          invalid?: boolean
          inTitle?: boolean
          bodyCount?: number
          action?: string
          dir?: string
          title?: string
          revision?: number
          line?: number
          excerpt?: string
          hasText?: boolean
          firstLine?: string
          position?: EditorPosition
          wrapped?: boolean
          uploadsPending?: boolean
          tag?: string
          ok?: boolean
          value?: unknown
        }
      }
      try {
        msg = JSON.parse(event.nativeEvent.data)
      } catch {
        return
      }
      if (!msg || typeof msg !== 'object' || !mountedRef.current || webVersion !== webVersionRef.current) return
      if (msg.type === 'ready') {
        setBodyFocused(false)
        setTitleFocused(false)
        setWebReady(true)
      } else if (msg.type === 'loadMermaid') {
        // Imported here so a note without diagrams never loads the library.
        void import('../generated/mermaidJs').then(({ default: mermaidJs }) =>
          webRef.current?.injectJavaScript(mermaidJs)
        )
      } else if (!openedRef.current) {
        return
      } else if (msg.type === 'opened') {
        setWebOpened(true)
        void sendPending()
        void flushTitle()
      } else if (msg.type === 'aiEditorState' || msg.type === 'aiEditResult') {
        if (msg.payload) acceptAiReply(msg.type, msg.payload)
      } else if (msg.type === 'copyText') {
        const { reqId, text } = msg.payload ?? {}
        if (typeof reqId !== 'string' || typeof text !== 'string') return
        void Clipboard.setStringAsync(text).then(
          (ok) => postToWebRef.current('copyTextResult', { reqId, ok }),
          () => postToWebRef.current('copyTextResult', { reqId, ok: false })
        )
      } else if (msg.type === 'findResult') {
        const { count, index, invalid, inTitle, bodyCount } = msg.payload ?? {}
        if (findOpen && typeof count === 'number' && typeof index === 'number') {
          setFindResult({ count, index, invalid, inTitle, bodyCount })
        }
      } else if (msg.type === 'findShortcut') {
        const action = msg.payload?.action
        if (action === 'open') openFind()
        else if (findOpen && action === 'close') closeFind()
        else if (action === 'next' || action === 'prev') findMatch(action)
      } else if (msg.type === 'scrollDir' && mode === 'reading') {
        const dir = msg.payload?.dir
        if (dir === 'down' || dir === 'up') setReadingBarVisible(dir === 'up')
      } else if (msg.type === 'readingTap' && mode === 'reading') {
        setReadingBarVisible(true)
      } else if (msg.type === 'codeWrap') {
        const { line, wrapped } = msg.payload ?? {}
        if (typeof line === 'number' && Number.isSafeInteger(line) && line > 0 && typeof wrapped === 'boolean') {
          setCodeWrap(spaceId, noteId, line, wrapped)
        }
      } else if (msg.type === 'keptPosition' && keepRequestedRef.current) {
        keepRequestedRef.current = false
        const { line, excerpt } = msg.payload ?? {}
        if (typeof line === 'number' && Number.isInteger(line) && line > 0 && typeof excerpt === 'string') {
          keepPlace({ spaceId, noteId, title: titleRef.current || 'Untitled', line, excerpt })
          if (Platform.OS === 'android') ToastAndroid.show('Place kept', ToastAndroid.SHORT)
        }
      } else if (msg.type === 'draftState' && draft) {
        if (msg.payload?.hasText === true && !draftHasTextRef.current) {
          draftHasTextRef.current = true
          setDraftHasText(true)
        }
        const firstLine = msg.payload?.firstLine
        if (writable && autoTitleRef.current && typeof firstLine === 'string') {
          const name = firstLine || 'Untitled'
          if (name !== titleRef.current) onTitleChange(name)
        }
      } else if (
        msg.type === 'noteTitleInput' &&
        writable &&
        typeof msg.payload?.title === 'string' &&
        typeof msg.payload.revision === 'number'
      ) {
        autoTitleRef.current = false
        onTitleChange(msg.payload.title, msg.payload.revision)
      } else if (msg.type === 'noteTitleBlur') {
        setTitleFocused(false)
        setBodyFocused(false)
        void flushTitle()
      } else if (msg.type === 'openFind') {
        openFind()
      } else if (msg.type === 'noteTitleFocused') {
        setTitleFocused(true)
        setBodyFocused(false)
        focusedNewRef.current = true
      } else if (msg.type === 'reloadReady') {
        const waiter = reloadReadyRef.current
        if (waiter && waiter.reqId === msg.payload?.reqId) waiter.finish(msg.payload?.uploadsPending !== true)
      } else if (msg.type === 'context' && msg.payload && typeof msg.payload === 'object') {
        const p = msg.payload as Record<string, unknown>
        const list = p.list === 'bullet' || p.list === 'ordered' || p.list === 'task' ? p.list : null
        const heading = typeof p.heading === 'number' && p.heading >= 0 && p.heading <= 6 ? p.heading : 0
        setBodyFocused(p.bodyFocused === true)
        const next: EditorContext = {
          hasSelection: p.hasSelection === true,
          list,
          listDepth: typeof p.listDepth === 'number' ? p.listDepth : 0,
          heading: heading as 0 | 1 | 2 | 3 | 4 | 5 | 6,
          inCode: p.inCode === true,
          formatting: readFormatState(p.formatting),
          canUndo: p.canUndo === true,
          canRedo: p.canRedo === true
        }
        if (JSON.stringify(contextRef.current) !== JSON.stringify(next)) {
          contextRef.current = next
          setContext(next)
        }
      } else if (msg.type === 'localUpdate' && typeof msg.payload?.updateB64 === 'string') {
        saveQueue.add([msg.payload.updateB64])
        applyError(null)
        scheduleRecovery()
        void sendPending()
      } else if (msg.type === 'scrollPosition' && msg.payload?.position) {
        setEditorPosition(route, spaceId, noteId, msg.payload.position)
      } else if (msg.type === 'flushed') {
        const reqId = msg.payload?.reqId
        const acknowledge = typeof reqId === 'number' ? flushAckWaitersRef.current.get(reqId) : undefined
        if (!acknowledge) return
        const position = msg.payload?.position
        if (position) setEditorPosition(route, spaceId, noteId, position)
        acknowledge(msg.payload?.uploadsPending === true ? 'uploads' : 'saved')
      } else if (msg.type === 'pickPhoto' && writable && mode !== 'reading') {
        void onPickPhoto()
      } else if (msg.type === 'pickFile' && writable && mode !== 'reading') {
        void onPickFile()
      } else if (
        msg.type === 'noteHeadings' &&
        typeof msg.payload?.title === 'string' &&
        typeof msg.payload?.reqId === 'number'
      ) {
        const { reqId, title } = msg.payload
        void (async () => {
          let headings: string[] = []
          try {
            const all = await call<NoteSummary[]>('notes.list', { spaceId })
            const match = all.find((n) => !n.deleted && n.name?.toLowerCase() === title.toLowerCase())
            if (match) {
              const { body } = await call<Note>('notes.get', { spaceId, noteId: match.noteId })
              headings = extractHeadings(body).map((heading) => heading.text)
            }
          } catch {
            // The note may have been removed while completing the link.
          }
          postToWebRef.current('noteHeadingsResult', { reqId, headings })
        })()
      } else if (msg.type === 'openWikilink' && typeof msg.payload?.target === 'string') {
        void openWikilink(msg.payload.target)
      } else if (msg.type === 'openTag' && mode === 'reading' && typeof msg.payload?.tag === 'string') {
        const { tag } = msg.payload
        void proposeLeave(() => nav.push('search', { query: `#${tag}`, spaceId })).catch((error) => {
          Alert.alert('Couldn’t open search', userMessage(error))
        })
      } else if (msg.type === 'photoInserted' && typeof msg.payload?.reqId === 'number') {
        photoWaitersRef.current.get(msg.payload.reqId)?.(msg.payload.ok === true)
      } else if (msg.type === 'openLink' && typeof msg.payload?.href === 'string') {
        openLink(msg.payload.href)
      } else if (
        msg.type === 'resolveAttachment' &&
        typeof msg.payload?.reqId === 'number' &&
        typeof msg.payload?.hash === 'string'
      ) {
        const reqId = msg.payload.reqId
        void loadNoteImage(spaceId, msg.payload.hash).then((dataUrl) => {
          postToWebRef.current('attachmentData', { reqId, dataUrl })
        })
      } else if (msg.type === 'attachmentData' && typeof msg.payload?.reqId === 'number') {
        // Host→editor replies are handled by the WebView shell; this screen is not the requester.
      } else if (msg.type === 'openAttachment' && typeof msg.payload?.hash === 'string') {
        if (/^[a-f0-9]{64}$/i.test(msg.payload.hash)) void shareAttachment(spaceId, msg.payload.hash)
      } else if (msg.type === 'drawingReply') {
        drawingReply(msg.payload?.reqId, msg.payload?.value)
      } else if (msg.type === 'openImage' && typeof msg.payload?.hash === 'string') {
        const { hash, pos } = msg.payload
        const view = () => void proposeLeave(() => nav.push('imageViewer', { spaceId, hash }))
        if (!offerEdit(hash, pos, view)) view()
      } else if (msg.type === 'imageMenu' && typeof msg.payload?.hash === 'string') {
        setImageMenu({
          hash: msg.payload.hash,
          pos: typeof msg.payload.pos === 'number' ? msg.payload.pos : undefined,
          removePos: typeof msg.payload.removePos === 'number' ? msg.payload.removePos : undefined,
          hasSize: msg.payload.hasSize === true
        })
      } else if (msg.type === 'presence' && typeof msg.payload?.update === 'string') {
        void call('presence.publish', { spaceId, noteId, update: msg.payload.update }).catch(() => {})
      } else if (
        msg.type === 'insertImage' &&
        typeof msg.payload?.reqId === 'string' &&
        typeof msg.payload?.name === 'string' &&
        typeof msg.payload?.mime === 'string' &&
        typeof msg.payload?.base64 === 'string' &&
        typeof msg.payload?.width === 'number' &&
        typeof msg.payload?.height === 'number'
      ) {
        // The editor pasted/dropped an image: persist it as an
        // attachment and hand the content hash back so the editor can swap its
        // placeholder for the attachment reference.
        const { reqId, name, mime, base64, width, height } = msg.payload
        void (async () => {
          try {
            const res = await call<{ hash: string }>(
              'attachment.put',
              { spaceId, name, mime, data: base64, width, height },
              { timeoutMs: ATTACHMENT_TIMEOUT_MS }
            )
            postToWebRef.current('insertImageResult', { reqId, hash: res.hash })
          } catch (e) {
            postToWebRef.current('insertImageResult', { reqId, hash: null, error: userMessage(e) })
          }
        })()
      }
    },
    [
      applyError,
      saveQueue,
      scheduleRecovery,
      sendPending,
      openWikilink,
      openLink,
      onPickPhoto,
      onPickFile,
      spaceId,
      noteId,
      nav,
      proposeLeave,
      mode,
      draft,
      writable,
      onTitleChange,
      flushTitle,
      route,
      findOpen,
      openFind,
      closeFind,
      findMatch,
      webVersion,
      acceptAiReply,
      drawingReply,
      offerEdit
    ]
  )

  // Open the note in the editor once both the WebView and the note are ready.
  useEffect(() => {
    if (!webReady || note === null || openedRef.current) return
    openedRef.current = true
    const n = noteRef.current ?? note
    const wrappedCodeLines = getWrappedCodeLines(spaceId, noteId)
    const viewState = { ...(wrappedCodeLines.length && { wrappedCodeLines }), ...(draft && { draft }) }
    if (n.ydoc) {
      // Build the editor's Y.Doc from the backend's Yjs state so local edits
      // merge with the stored history instead of duplicating the text.
      postToWeb('open', { stateB64: n.ydoc, pendingUpdates: reloadPendingRef.current, ...viewState })
    } else {
      postToWeb('open', { textB64: b4a.toString(b4a.from(n.body, 'utf8'), 'base64'), ...viewState })
    }
    for (const u of queuedRemoteRef.current) postToWeb('applyRemote', { updateB64: u })
    queuedRemoteRef.current = []
    reloadPendingRef.current = []
    reloadingRef.current = false
    rendererLostRef.current = false
  }, [webReady, note, draft, spaceId, noteId, postToWeb])

  const reloadNote = useCallback(async () => {
    if (!mountedRef.current) return
    if (reloadingRef.current || leavePendingRef.current || (!openedRef.current && !rendererLostRef.current)) {
      reloadAgainRef.current = true
      return
    }
    reloadingRef.current = true
    reloadErrorRef.current = null
    const version = webVersionRef.current
    const recoveringRenderer = rendererLostRef.current
    if (openedRef.current) queuedRemoteRef.current = []
    // Preserve edits even if their journal acknowledgements arrive during reload.
    const retained = saveQueue.snapshot()
    try {
      if (!recoveringRenderer && uploadsRef.current > 0) {
        throw new Error('Wait for the attachment to finish, then retry reloading.')
      }
      if (openedRef.current) {
        const reqId = ++flushRequestRef.current
        const ready = await new Promise<boolean>((resolve) => {
          const finish = (acknowledged: boolean) => {
            clearTimeout(timeout)
            reloadReadyRef.current = null
            resolve(acknowledged)
          }
          const timeout = setTimeout(() => finish(false), FLUSH_ACK_TIMEOUT_MS)
          reloadReadyRef.current = { reqId, finish }
          postToWebRef.current('command', { name: 'prepareReload', reqId })
        })
        if (!ready) throw new Error('The editor could not reload. Try again.')
      }
      if (!mountedRef.current || version !== webVersionRef.current) return
      let n: Note
      do {
        reloadAgainRef.current = false
        const diff = await call<{ update: string }>('notes.diff', { spaceId, noteId, stateVector: 'AA==' })
        n = { ...(noteRef.current ?? (await call<Note>('notes.get', { spaceId, noteId }))), ydoc: diff.update }
        if (!mountedRef.current || version !== webVersionRef.current) return
      } while (reloadAgainRef.current)
      if (recoveringRenderer && leavePendingRef.current) {
        reloadingRef.current = false
        reloadAgainRef.current = true
        return
      }
      // A keyed remount creates a fresh Y.Doc, removing rejected live state.
      reloadPendingRef.current = [...new Set([...retained, ...saveQueue.snapshot()])]
      noteRef.current = n
      openedRef.current = false
      setWebReady(false)
      setWebOpened(false)
      setNote(n)
      if (recoveringRenderer) setRendererRecovery(null)
      else setWebVersion(++webVersionRef.current)
      applyError(null)
    } catch (e) {
      if (!mountedRef.current || version !== webVersionRef.current) return
      reloadingRef.current = false
      reloadAgainRef.current = false
      if (recoveringRenderer) setRendererRecovery({ reason: userMessage(e) })
      else postToWebRef.current('command', { name: 'cancelReload' })
      if (openedRef.current) {
        for (const updateB64 of queuedRemoteRef.current) postToWebRef.current('applyRemote', { updateB64 })
        queuedRemoteRef.current = []
      }
      if (!recoveringRenderer) reloadErrorRef.current = userMessage(e)
      applyError(null)
      void sendPending()
    }
  }, [spaceId, noteId, applyError, saveQueue, sendPending])
  reloadNoteRef.current = reloadNote

  const onRendererGone = useCallback(() => {
    if (!mountedRef.current || webVersion !== webVersionRef.current) return
    setWebVersion(++webVersionRef.current)
    const hadNote = noteRef.current !== null
    rendererLostRef.current = hadNote
    openedRef.current = false
    reloadingRef.current = false
    if (hadNote) reloadAgainRef.current = false
    reloadReadyRef.current?.finish(false)
    setWebReady(false)
    setWebOpened(false)
    setBodyFocused(false)
    setTitleFocused(false)
    setKeyboardUp(false)
    Keyboard.dismiss()
    if (hadNote) persistRecovery()
    for (const acknowledge of flushAckWaitersRef.current.values()) acknowledge('saved')
    for (const finish of photoWaitersRef.current.values()) finish(false)

    const now = Date.now()
    const recent = rendererCrashesRef.current.filter((time) => now - time < RENDERER_RESTART_WINDOW_MS)
    recent.push(now)
    rendererCrashesRef.current = recent
    if (recent.length >= 3) {
      setRendererRecovery({ reason: 'The editor keeps closing.' })
    } else if (hadNote) {
      setRendererRecovery({ reason: null })
      void reloadNote()
    }
    void sendPending()
    void flushTitle()
  }, [webVersion, persistRecovery, reloadNote, sendPending, flushTitle])

  const retryRenderer = useCallback(() => {
    rendererCrashesRef.current = []
    setRendererRecovery({ reason: null })
    if (noteRef.current !== null) void reloadNote()
  }, [reloadNote])

  useEffect(() => {
    if (webReady && openedRef.current && reloadAgainRef.current && !reloadingRef.current) void reloadNote()
  }, [webReady, note, reloadNote])

  const onReload = useCallback(
    (data: unknown) => {
      const d = data as { spaceId?: string; noteIds?: string[] } | undefined
      if (d?.spaceId !== spaceId || (d.noteIds && !d.noteIds.includes(noteId))) return
      void reloadNote()
    },
    [spaceId, noteId, reloadNote]
  )
  useBackendEvent('note.reload', (data) => {
    if (noteRef.current && isHandwritten(noteRef.current.body)) return
    if (!rendererLostRef.current || reloadingRef.current) onReload(data)
  })

  // Read the current route so a link to another heading in this same note can
  // push its own Back entry without remounting the editor.
  const scrollParams = route.params as EditorParams | undefined
  const scrollToLine = typeof scrollParams?.scrollTo === 'number' ? scrollParams.scrollTo : null
  const resume = typeof scrollParams?.resume === 'number' ? scrollParams.resume : null

  const onRemoteUpdate = useCallback(
    (data: unknown) => {
      const d = data as { spaceId?: string; noteId?: string; update?: string } | undefined
      if (!d || d.spaceId !== spaceId || d.noteId !== noteId || typeof d.update !== 'string') return
      if (noteRef.current && isHandwritten(noteRef.current.body)) return
      if (reloadingRef.current || !openedRef.current) queuedRemoteRef.current.push(d.update)
      else postToWeb('applyRemote', { updateB64: d.update })
    },
    [spaceId, noteId, postToWeb]
  )
  useBackendEvent('note.remoteUpdate', onRemoteUpdate)

  const onPresenceUpdate = useCallback(
    (data: unknown) => {
      const d = data as { spaceId?: string; noteId?: string; update?: string } | undefined
      if (!d || d.spaceId !== spaceId || d.noteId !== noteId || typeof d.update !== 'string') return
      postToWebRef.current('command', { name: 'applyPresence', arg: d.update })
    },
    [spaceId, noteId]
  )
  useBackendEvent('presence.update', onPresenceUpdate)

  // Full theme tokens + writing font for the editor (CSS variables, see build-html.mjs).
  const editorTheme = useMemo(
    () => ({
      'pn-font': theme.fonts.writing,
      'pn-mono': theme.fonts.mono,
      'pn-background': theme.colors.paper,
      'pn-foreground': theme.colors.text,
      'pn-surface': theme.colors.bgElevated,
      'pn-border': theme.colors.border,
      'pn-accent': theme.colors.primary,
      'pn-muted': theme.colors.textMuted,
      'pn-selection': theme.colors.selected,
      'pn-paper': theme.colors.paper,
      'pn-paper2': theme.colors.paper2,
      'pn-paper-hover': theme.colors.paperHover,
      'pn-text': theme.colors.text,
      'pn-text-muted': theme.colors.textMuted,
      'pn-text-hint': theme.colors.textHint,
      'pn-border-strong': theme.colors.borderStrong,
      'pn-primary': theme.colors.primary,
      'pn-primary-hover': theme.colors.primaryHover,
      'pn-on-primary': theme.colors.onPrimary,
      'pn-on-accent': theme.colors.onAccent,
      'pn-selected': theme.colors.selected,
      'pn-danger': theme.colors.danger,
      'pn-warning': theme.colors.warning,
      'pn-success': theme.colors.success,
      'pn-danger-soft': theme.colors.dangerSoft,
      'pn-warning-soft': theme.colors.warningSoft,
      'pn-success-soft': theme.colors.successSoft,
      'pn-scrim': theme.colors.scrim,
      'pn-shadow': theme.colors.shadow,
      'pn-bg': theme.colors.bg,
      'pn-bg-elevated': theme.colors.bgElevated,
      'pn-input-bg': theme.colors.inputBg,
      'pn-card': theme.colors.card
    }),
    [theme]
  )

  useEffect(() => {
    if (!webReady) return
    postToWeb('theme', editorTheme)
  }, [webReady, editorTheme, postToWeb])

  useEffect(() => {
    if (!webReady) return
    postToWeb('command', { name: `readonly:${editable ? 'false' : 'true'}` })
  }, [webReady, editable, postToWeb])

  // Send the editing/reading mode to the WebView whenever it changes.
  useEffect(() => {
    if (!webReady || !openedRef.current) return
    postToWeb('command', { name: `mode:${mode}` })
    if (focusOnEditRef.current) {
      focusOnEditRef.current = false
      postToWeb('focus')
    }
  }, [webReady, note, mode, postToWeb])

  const selectMode = useCallback(
    (view: NoteView, edit = false) => {
      hideKeyboard()
      focusOnEditRef.current = edit
      setTypographyOpen(false)
      setReadingBarVisible(true)
      setMode(view)
      setEditorMode(spaceId, noteId, view)
    },
    [hideKeyboard, spaceId, noteId]
  )

  useEffect(() => {
    if (webReady) postToWeb('typography', { font, sizeSp, lineHeight, marginsDp, typewriter, focus })
  }, [webReady, postToWeb, font, sizeSp, lineHeight, marginsDp, typewriter, focus])

  useEffect(() => {
    const show = Keyboard.addListener('keyboardDidShow', () => setKeyboardUp(true))
    const hide = Keyboard.addListener('keyboardDidHide', () => {
      setKeyboardUp(false)
    })
    return () => {
      show.remove()
      hide.remove()
    }
  }, [])

  useEffect(() => {
    if (!webReady) return
    // The keyboard and accessory already reduce the WebView's visible height.
    postToWeb('insets', { top: INSET_TOP, bottom: mode === 'reading' ? INSET_BOTTOM : WRITING_INSET_BOTTOM })
  }, [webReady, mode, postToWeb])

  // Show remote web images only when the person has allowed it (default off).
  useEffect(() => {
    if (!webReady) return
    postToWeb('webImages', { on: webImages === true })
  }, [webReady, webImages, postToWeb])

  // "Keep original image quality": whether the editor may downscale
  // large pasted/dropped images. Sent once the editor is ready and on change.
  useEffect(() => {
    if (!webReady) return
    postToWeb('originalImages', { on: originalImages === true })
  }, [webReady, originalImages, postToWeb])

  // Spell checking / autocorrect on the editor content.
  useEffect(() => {
    if (!webReady) return
    postToWebRef.current('command', { name: 'setSpellCheck', arg: spellCheck && mode !== 'source' ? 'true' : 'false' })
  }, [webReady, spellCheck, mode])

  // Live cursors: announce the local user and honour the device setting.
  useEffect(() => {
    if (!webReady || !account?.personId) return
    const name =
      account.displayName && account.deviceName
        ? `${account.displayName} (${account.deviceName})`
        : account.displayName || account.deviceName || ''
    postToWebRef.current('command', {
      name: 'setPresenceUser',
      arg: JSON.stringify({ name, personId: account.personId })
    })
  }, [webReady, account])

  useEffect(() => {
    if (!webReady) return
    postToWebRef.current('command', { name: 'setShowCursors', arg: showCursors === false ? 'false' : 'true' })
  }, [webReady, showCursors])

  // Titles of this space's notes for the [[ autocomplete.
  const sendTitles = useCallback(async () => {
    if (spaceId === '') return
    try {
      postToWebRef.current('noteTitles', { titles: await listNoteTitles(spaceId) })
    } catch {
      // autocomplete just stays as it was
    }
  }, [spaceId])

  const attachmentRequests = useRef({ sequence: 0 }).current
  const sendAttachments = useCallback(async () => {
    if (!spaceId) return
    const request = ++attachmentRequests.sequence
    try {
      const attachments = await listNoteAttachments(spaceId)
      if (request !== attachmentRequests.sequence) return
      if (drawingEnabled) rememberImages(attachments)
      postToWebRef.current('attachmentsChanged', { attachments })
    } catch {
      // Keep the last known attachment names while the space is unavailable.
    }
  }, [spaceId, attachmentRequests, drawingEnabled, rememberImages])

  useEffect(() => {
    if (!webReady) return
    void sendTitles()
    void sendAttachments()
    return () => {
      attachmentRequests.sequence++
    }
  }, [webReady, sendTitles, sendAttachments, attachmentRequests])

  const spaceTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const spaceContentTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const onSpaceChanged = useCallback(
    (data: unknown) => {
      const changedSpaceId = (data as { spaceId?: string } | undefined)?.spaceId
      // Permission changes use the same event as typing and cannot wait for a quiet spell.
      if ((changedSpaceId === spaceId || destinationOpen) && spaceTimer.current === null) {
        spaceTimer.current = setTimeout(() => {
          spaceTimer.current = null
          void refreshSpace()
        }, SPACE_REFRESH_MS)
      }
      if (changedSpaceId !== spaceId) return
      scheduleSync()
      if (spaceContentTimer.current !== null) clearTimeout(spaceContentTimer.current)
      spaceContentTimer.current = setTimeout(() => {
        spaceContentTimer.current = null
        if (webReady) {
          void sendTitles()
          void sendAttachments()
        }
        if (noteRef.current?.folderId) void refreshFolders()
      }, SPACE_CONTENT_IDLE_MS)
    },
    [spaceId, destinationOpen, webReady, scheduleSync, sendTitles, sendAttachments, refreshFolders, refreshSpace]
  )
  useBackendEvent('space.changed', onSpaceChanged)
  useEffect(
    () => () => {
      if (spaceTimer.current !== null) clearTimeout(spaceTimer.current)
      spaceTimer.current = null
      if (spaceContentTimer.current !== null) clearTimeout(spaceContentTimer.current)
    },
    [spaceId]
  )

  const goBack = useCallback(() => {
    void proposeLeave(() => nav.pop())
  }, [nav, proposeLeave])

  const retrySave = useCallback(() => {
    if (reloadErrorRef.current !== null) void reloadNote()
    else void flush()
  }, [flush, reloadNote])

  const applyNoteChanges = useCallback((_: NoteSummary, changes: NoteActionChanges) => {
    if (!noteRef.current) return
    const updated = { ...noteRef.current, ...changes }
    noteRef.current = updated
    if (mountedRef.current) setNote(updated)
  }, [])

  const flushForNoteAction = useCallback(async () => {
    if (!(await flush())) throw new Error('The editor did not finish saving.')
    if (errRef.current !== null || titleDirtyRef.current || saveQueue.hasUnsaved()) return false
    await call('notes.get', { spaceId, noteId, commitPending: true })
    return true
  }, [flush, spaceId, noteId, saveQueue])

  // Flush pending edits before Details loads the outline and metadata.
  const openSheet = useCallback(() => {
    Keyboard.dismiss()
    setMenuOpen(false)
    void flushForNoteAction()
      .then((saved) => {
        if (saved && mountedRef.current) setSheetOpen(true)
      })
      .catch((e) => Alert.alert('Couldn’t open details', userMessage(e)))
  }, [flushForNoteAction])

  const closeSheet = useCallback(() => {
    setSheetOpen(false)
  }, [])
  const jumpToLine = useCallback(
    (line: number) => {
      postToWeb('command', { name: 'scrollToLine', arg: String(line) })
    },
    [postToWeb]
  )

  const openMenu = useCallback(() => {
    hideKeyboard()
    setMenuOpen(true)
  }, [hideKeyboard])

  const openTypography = useCallback(() => {
    hideKeyboard()
    setTypographyOpen(true)
  }, [hideKeyboard])

  const closeTypography = useCallback(() => setTypographyOpen(false), [])

  const isKept = kept?.spaceId === spaceId && kept.noteId === noteId
  const toggleKeep = () => {
    if (isKept) clearKeptPlace(spaceId, noteId)
    else {
      keepRequestedRef.current = true
      sendCommand('getKeptPosition')
    }
  }

  const closeDestination = () => {
    if (movingDestinationRef.current) return
    restoreDestinationFocus.current = true
    setDestinationOpen(false)
    // Android ignores a keyboard request until the closing sheet's window is gone.
    setTimeout(() => keyboardInput.current?.focus(), 300)
  }

  const changeDestination = async (destination: NoteDestination) => {
    if (movingDestinationRef.current || leavePendingRef.current || reloadingRef.current || !noteRef.current) return
    movingDestinationRef.current = true
    const targetSpaceId = destination.spaceId
    const replacesDraft = targetSpaceId !== spaceId
    if (replacesDraft) leavePendingRef.current = true
    const { folderId } = destination
    let replacement: Awaited<ReturnType<typeof createNewNote>> | undefined
    let originalKept = false
    try {
      if (replacesDraft) {
        const result = await flushBody(true)
        if (result === 'uploads') {
          showUploadInProgress()
          return
        }
        if (result !== 'saved') throw new Error('The editor did not finish saving.')
        await flushTitle()
      } else if (!(await flush())) {
        return
      }
      if (errRef.current !== null || titleDirtyRef.current || saveQueue.hasUnsaved()) return
      const spaces = await call<Space[]>('spaces.list', {})
      if (
        !canWrite(spaces.find((item) => item.spaceId === spaceId)) ||
        !canWrite(spaces.find((item) => item.spaceId === targetSpaceId))
      ) {
        throw new Error('This space is read-only for you.')
      }
      if (targetSpaceId === spaceId) {
        if (folderId !== noteRef.current.folderId) {
          await call('notes.move', { spaceId, noteId, folderId })
          await rememberNoteDestination(spaceId, folderId)
          applyNoteChanges(noteRef.current, { folderId })
        }
      } else {
        const created = await createNewNote(targetSpaceId, folderId, 'note', { rememberDestination: false })
        replacement = created
        const notes = await call<NoteSummary[]>('notes.list', { spaceId: targetSpaceId, folderId })
        if (!notes.some((item) => item.noteId === created.noteId && item.folderId === folderId && !item.deleted)) {
          replacement = undefined
          throw new Error('The draft could not be created in that folder.')
        }
        const latest = await call<Note>('notes.get', { spaceId, noteId })
        if (latest.name !== 'Untitled' || !(await deleteEmptyDraftAndClearPlace(spaceId, noteId))) {
          originalKept = true
          throw new Error('The original draft was kept because it has edits.')
        }
        replacement = undefined
        await rememberNoteDestination(targetSpaceId, folderId)
        leavingAfterSaveRef.current = true
        await nav.replace('editor', created)
      }
      if (Platform.OS === 'android') ToastAndroid.show(`Destination set to ${destination.label}`, ToastAndroid.SHORT)
    } catch (e) {
      let message = originalKept ? 'The original draft was kept because it has edits.' : userMessage(e)
      if (replacement) {
        try {
          const { spaceId, noteId } = replacement
          if (!(await deleteEmptyDraftAndClearPlace(spaceId, noteId))) {
            message += `\n\nThe draft in ${destination.label} was also kept because it has edits.`
          }
        } catch {
          message += `\n\nThe draft in ${destination.label} may still be there.`
        }
      }
      Alert.alert('Couldn’t change destination', message)
    } finally {
      movingDestinationRef.current = false
      if (mountedRef.current) {
        if (replacesDraft && !leavingAfterSaveRef.current) unlockLeave()
        closeDestination()
      }
    }
  }

  useEffect(() => {
    if (!webReady || !openedRef.current || !note) return
    const state = {
      mode,
      editable,
      opening: !webOpened,
      spellCheck,
      marginsDp,
      title,
      revision,
      findOpen,
      focusTitle:
        editable &&
        !findOpen &&
        mode !== 'reading' &&
        !focusBody &&
        !focusedNewRef.current &&
        scrollToLine === null &&
        note.name === 'Untitled' &&
        note.body === ''
    }
    webRef.current?.injectJavaScript(
      '(function () {' + DOCUMENT_TITLE_SCRIPT + 'window.__pnDocumentTitle(' + JSON.stringify(state) + ');})();true;'
    )
    if (state.focusTitle) keyboardInput.current?.focus()
    if (editable && mode !== 'reading' && (restoreDestinationFocus.current || (focusBody && !focusedNewRef.current))) {
      restoreDestinationFocus.current = false
      focusedNewRef.current = true
      postToWeb('focus')
    }
  }, [
    webReady,
    webOpened,
    note,
    mode,
    editable,
    writable,
    destinationOpen,
    spellCheck,
    marginsDp,
    title,
    revision,
    findOpen,
    scrollToLine,
    focusBody,
    postToWeb
  ])

  useEffect(() => {
    if (webOpened && findQuery !== null) {
      postToWeb('find', { query: findQuery, direction: 'none', title, ...findOptions })
    }
  }, [webOpened, mode, findQuery, findOptions, title, postToWeb])

  useEffect(() => {
    if (webOpened) editorRouteViews.set(route, mode)
  }, [webOpened, route, mode])

  // Apply the jump after setting the WebView mode, wrapping and title so the
  // command scrolls the final reading or editing surface.
  useEffect(() => {
    if (
      !openedRef.current ||
      (scrollRouteRef.current?.route === route && scrollRouteRef.current.webVersion === webVersion)
    )
      return
    scrollRouteRef.current = { route, webVersion }
    const routePosition = getEditorPosition(spaceId, noteId, route)
    let jumped = false
    if (!routePosition && scrollParams && scrollToLine !== null) {
      const key = `${spaceId}:${noteId}:${scrollToLine}`
      const jump =
        resume !== null
          ? markScrollApplied(`${key}:${resume}`, route)
          : scrollParams.fromWikilink
            ? !appliedWikilinks.has(scrollParams)
            : markScrollApplied(key)
      if (jump) {
        if (scrollParams.fromWikilink) appliedWikilinks.add(scrollParams)
        postToWeb('command', { name: 'scrollToLine', arg: String(scrollToLine) })
        jumped = true
      }
    }
    if (!jumped) {
      const previous = routePosition ?? getEditorPosition(spaceId, noteId)
      if (previous) postToWeb('command', { name: 'restorePosition', arg: JSON.stringify(previous) })
    }
    if (!webOpened) {
      // Keep the preview over the WebView until the restored editor has drawn a frame.
      webRef.current?.injectJavaScript(`
        requestAnimationFrame(() => requestAnimationFrame(() => {
          if (document.querySelector('#editor-root .pn-document-title')) {
            window.ReactNativeWebView.postMessage(JSON.stringify({ type: 'opened' }));
          }
        }));true;
      `)
    }
  }, [webReady, webOpened, webVersion, note, scrollParams, scrollToLine, resume, route, spaceId, noteId, postToWeb])

  const focusTitle = useCallback(() => {
    webRef.current?.injectJavaScript('window.__pnFocusNoteTitle?.();true;')
    keyboardInput.current?.focus()
  }, [])

  const aiVisible = aiOpen !== null && aiOpen.routeKey === route.key && aiOpen.webVersion === webVersion && webOpened
  const menuVisible =
    aiVisible || menuOpen || imageMenu !== null || destinationOpen || toolSheet !== null || syncDetailsOpen
  const layer = editorChromeLayer({ sheetOpen, menuOpen: menuVisible })
  const hideEditor = menuVisible || (sheetOpen && detailsWidth === 0)
  const onHardwareBack = useCallback(() => {
    if (layer === 'sheet' || layer === 'menu' || typographyOpen) return false
    if (findQuery !== null) closeFind()
    else goBack()
    return true
  }, [layer, typographyOpen, findQuery, closeFind, goBack])
  useBackHandler(onHardwareBack)

  const folderNames = useMemo(() => new Map(folders?.map((folder) => [folder.folderId, folder])), [folders])
  const breadcrumb = [space?.name, folderPath(folderNames, note?.folderId)].filter(Boolean).join(' › ')
  const destinationLabel = space?.kind === 'shared' ? `${breadcrumb} · Shared` : breadcrumb
  const reading = mode === 'reading'
  const showDestination =
    note !== null && folders !== null && draft && !draftHasText && title === 'Untitled' && writable && !reading
  const receipt = noteSaveReceipt(status, showSaving, null)
  const saveLabel = status === 'clean' ? saveLabels.saved : receipt.saveLabel
  const syncState = noteSyncState(sync, status, saveRevision)
  const syncShort = syncState && receipt.state !== 'saving' ? syncLabel(syncState, space?.kind).short : null
  const syncDetails =
    syncState === null
      ? 'Check sync on your devices.'
      : sync && syncState === sync.state
        ? sync.text
        : syncText({ state: syncState })
  const receiptColor = receipt.state === 'error' ? theme.colors.danger : theme.colors.textMuted
  const findField = [styles.findInput, { color: theme.colors.text, borderColor: theme.colors.borderStrong }]
  const chooseInsert = (id: PlusItemId) => {
    setToolSheet(null)
    restoreAccessoryFocus.current = false
    if (INSERT_ITEM_IDS.includes(id)) recordRecent(id)
    const item: Tool = INSERT_TOOLS[id]
    if (id === 'photo') void onPickPhoto()
    else if (id === 'camera') void onCamera()
    else if (id === 'file') void onPickFile()
    else if (id === 'pasteImage') void onPasteImage()
    else if (item.command) sendCommand(item.command, item.arg)
  }
  const bodyToolsVisible = webOpened && bodyFocused && !titleFocused
  const toolbarWidth = windowSize.width - (insets.left ?? 0) - (insets.right ?? 0)
  const keyboardItems = barFor(bodyToolsVisible ? context : null, keyboardTools, Math.floor(toolbarWidth / 48))
  const textBlock = textBlockStyle(context.formatting)
  const chooseKeyboardTool = (id: BarItemId) => {
    if (id === 'plus') openToolSheet('insert', true)
    else if (id === 'more') {
      sheetItems.current = keyboardOverflow(keyboardItems, context)
      openToolSheet('formatting', true)
    } else if (id === 'photo') void onPickPhoto()
    else if (id === 'hide') hideKeyboard()
    else if (id === 'redo') redo()
    else {
      const command = KEYBOARD_TOOLS[id].command
      if (command) sendCommand(command)
    }
  }
  const toolDisabled = (id: BarItemId) =>
    (id === 'undo' && !context.canUndo && !context.canRedo) || (id === 'redo' && !context.canRedo)
  const redo = () => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {})
    sendCommand('redo')
    if (Platform.OS === 'android') ToastAndroid.show('Redo', ToastAndroid.SHORT)
  }

  const problem = loadIssue
    ? loadIssue.reason === null
      ? 'This note is no longer available.'
      : "Couldn't load this note"
    : rendererRecovery?.reason
      ? "Couldn't reopen the editor"
      : null
  const problemReason = loadIssue?.reason ?? rendererRecovery?.reason
  const preview = webOpened || problem ? undefined : (loadedPreview ?? getNotePreview(spaceId, noteId))
  const rememberedPosition =
    preview && (getEditorPosition(spaceId, noteId, route) ?? getEditorPosition(spaceId, noteId))
  const previewAtPosition = (scrollToLine ?? 1) > 1 || (rememberedPosition?.line ?? 1) > 1 || webVersion > 0
  const previewFont = font === 'sans' ? 'sans-serif' : font === 'mono' ? 'monospace' : 'serif'
  const previewSize = mode === 'source' ? textSize.ui : reading ? sizeSp + 1 : sizeSp
  const previewLeading = mode === 'source' ? 1.6 : reading ? lineHeight + 0.1 : lineHeight

  if (note && isHandwritten(note.body)) {
    const local = status === 'saving' || status === 'dirty' ? 'Saving…' : 'Saved here'
    const connection =
      sync?.state === 'offline' ? ' · Offline' : sync?.state === 'no-peers' ? ' · No devices online' : ''
    return (
      <Handwriting
        key={spaceId + noteId}
        spaceId={spaceId}
        noteId={noteId}
        body={note.body}
        inkCursor={note.inkCursor}
        title={title}
        writable={writable}
        status={local + connection}
        error={errorMsg}
        onTitle={onTitleChange}
        onBack={() => void nav.pop()}
        retry={retrySave}
        history={() => void nav.push('history', { spaceId, noteId })}
      />
    )
  }

  return (
    <SafeAreaView edges={['top', 'left', 'right']} style={[styles.container, { backgroundColor: theme.colors.paper }]}>
      <KeyboardAvoidingView
        style={[styles.container, { paddingBottom: keyboardUp ? 0 : insets.bottom, marginRight: detailsWidth }]}
        behavior="padding"
        importantForAccessibility={hideEditor ? 'no-hide-descendants' : 'auto'}
        accessibilityElementsHidden={hideEditor}
      >
        {findQuery !== null ? (
          <View style={{ borderBottomColor: theme.colors.border, borderBottomWidth: StyleSheet.hairlineWidth }}>
            <View style={styles.findRow}>
              <ChromeButton label="Close find" icon={ArrowLeft} onPress={closeFind} />
              <TextInput
                ref={findInput}
                nativeID="pn-note-find"
                style={findField}
                accessibilityRole="search"
                accessibilityLabel="Find in note"
                placeholder="Find in note"
                placeholderTextColor={theme.colors.textMuted}
                value={findQuery}
                onChangeText={(query) => {
                  setFindResult({ count: 0, index: 0 })
                  setFindQuery(query)
                }}
                onKeyPress={(event) => {
                  if (event.nativeEvent.key === 'Escape') closeFind()
                }}
                onSubmitEditing={() => findMatch('next')}
                submitBehavior="submit"
                autoFocus
                autoCapitalize="none"
                autoCorrect={false}
                returnKeyType="search"
              />
              <Text accessibilityLiveRegion="polite" style={[styles.matchCount, { color: theme.colors.textMuted }]}>
                {findResult.invalid
                  ? 'Invalid regex'
                  : findQuery !== '' &&
                    findResult.index + ' of ' + findResult.count + (findResult.inTitle ? ' · Title' : '')}
              </Text>
              <ChromeButton
                label="Previous match"
                icon={ChevronUp}
                onPress={() => findMatch('prev')}
                disabled={findResult.count === 0}
              />
              <ChromeButton
                label="Next match"
                icon={ChevronDown}
                onPress={() => findMatch('next')}
                disabled={findResult.count === 0}
              />
            </View>
            <View style={[styles.findRow, styles.findActions]}>
              {(
                [
                  ['caseSensitive', 'Aa', 'Match case'],
                  ['wholeWord', 'Word', 'Whole word'],
                  ['regex', '.*', 'Regular expression']
                ] as const
              ).map(([option, glyph, label]) => (
                <ChromeButton
                  key={option}
                  label={label}
                  glyph={glyph}
                  selected={findOptions[option]}
                  onPress={() => setFindOptions((old) => ({ ...old, [option]: !old[option] }))}
                />
              ))}
              {writable && reading && (
                <ChromeButton
                  label="Edit to replace"
                  showLabel
                  style={styles.replaceButton}
                  onPress={() => selectMode('live')}
                />
              )}
              {writable && !reading && findResult.bodyCount !== undefined && (
                <Text style={[styles.matchCount, { color: theme.colors.textMuted }]}>
                  Change title matches in the title field.
                </Text>
              )}
            </View>
            {writable && !reading && (
              <View style={[styles.findRow, styles.findActions]}>
                <TextInput
                  style={findField}
                  accessibilityLabel="Replace with"
                  placeholder="Replace with"
                  placeholderTextColor={theme.colors.textMuted}
                  value={replacement}
                  onChangeText={setReplacement}
                  autoCapitalize="none"
                  autoCorrect={false}
                />
                <ChromeButton
                  label="Replace"
                  showLabel
                  style={styles.replaceButton}
                  disabled={findResult.count === 0 || findResult.inTitle}
                  onPress={() => postToWeb('findReplace', { replacement, all: false })}
                />
                <ChromeButton
                  label="Replace all"
                  showLabel
                  style={styles.replaceButton}
                  disabled={!(findResult.bodyCount ?? findResult.count)}
                  onPress={() => postToWeb('findReplace', { replacement, all: true })}
                />
              </View>
            )}
          </View>
        ) : (
          <View style={[styles.header, { borderBottomColor: theme.colors.border }]}>
            <ChromeButton label="Back" icon={ArrowLeft} onPress={goBack} />
            <View style={styles.identity}>
              <Text style={[styles.breadcrumb, { color: theme.colors.text }]} numberOfLines={1} ellipsizeMode="head">
                {breadcrumb}
              </Text>
              {note !== null &&
                (receipt.state === 'error' ? (
                  <Pressable
                    style={styles.receipt}
                    onPress={retrySave}
                    accessibilityRole="button"
                    accessibilityLabel="Couldn't save. Retry saving"
                    accessibilityLiveRegion="polite"
                  >
                    <Text style={[styles.receiptText, { color: receiptColor }]} numberOfLines={2}>
                      {receipt.saveLabel}
                    </Text>
                  </Pressable>
                ) : (
                  <Pressable
                    style={styles.receipt}
                    onPress={() => {
                      hideKeyboard()
                      setSyncDetailsOpen(true)
                    }}
                    accessibilityRole="button"
                    accessibilityLabel={syncShort ? `${saveLabel}. ${syncShort}` : saveLabel}
                    accessibilityHint="Shows sync details"
                    accessibilityLiveRegion="polite"
                  >
                    <Text style={[styles.receiptText, { color: receiptColor }]} numberOfLines={1}>
                      {saveLabel}
                    </Text>
                    {syncShort && (
                      <Text style={[styles.receiptText, { color: receiptColor }]} numberOfLines={1}>
                        {syncShort}
                      </Text>
                    )}
                  </Pressable>
                ))}
            </View>
            {!reading && (
              <>
                <ChromeButton label="Find in note" icon={Search} onPress={openFind} disabled={!webOpened} />
                <ChromeButton
                  label="Read"
                  icon={BookOpen}
                  onPress={() => selectMode('reading')}
                  disabled={!webOpened}
                />
              </>
            )}
            <ChromeButton label="Typography" glyph="Aa" onPress={openTypography} disabled={!webOpened} />
            <ChromeButton
              label="More note actions"
              icon={MoreVertical}
              onPress={openMenu}
              disabled={!webOpened}
              expanded={menuOpen}
            />
          </View>
        )}

        {note !== null && rendererRecovery === null && (
          <>
            {!writable && spaces !== null && (
              <View style={[styles.banner, { backgroundColor: theme.colors.warningSoft }]}>
                <Text style={[styles.bannerText, { color: theme.colors.text }]} accessibilityLiveRegion="polite">
                  {spaceAccessMessage(space?.access)}
                </Text>
              </View>
            )}
            {errorMsg !== null && (
              <View style={[styles.banner, { backgroundColor: theme.colors.dangerSoft }]}>
                <Text style={[styles.bannerText, { color: theme.colors.danger }]} accessibilityRole="alert">
                  {errorMsg}
                </Text>
              </View>
            )}

            {showDestination && (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Change destination"
                accessibilityHint={destinationLabel}
                accessibilityState={{ expanded: destinationOpen }}
                style={styles.destinationTarget}
                onPress={() => {
                  hideKeyboard()
                  setDestinationOpen(true)
                }}
              >
                <View
                  style={[
                    styles.destination,
                    { backgroundColor: theme.colors.paper2, borderColor: theme.colors.borderStrong }
                  ]}
                >
                  <FolderIcon size={16} strokeWidth={ICON_STROKE} color={theme.colors.textMuted} />
                  <Text numberOfLines={1} style={[styles.destinationLabel, { color: theme.colors.text }]}>
                    {destinationLabel}
                  </Text>
                  <ChevronDown size={16} strokeWidth={ICON_STROKE} color={theme.colors.textMuted} />
                </View>
              </Pressable>
            )}
          </>
        )}

        <View style={styles.container}>
          {/* Android shows no keyboard for a page the user has not touched yet. This field opens it
              and hands it to the page, which already has its own caret in place. */}
          <TextInput
            ref={keyboardInput}
            style={styles.keyboardInput}
            onFocus={() => webRef.current?.requestFocus()}
            onEndEditing={({ nativeEvent: { text } }) => {
              // Keys pressed before the page took over still belong in the note.
              if (!text) return
              keyboardInput.current?.clear()
              postToWeb('command', { name: 'insertText', arg: text })
            }}
            accessibilityElementsHidden
            importantForAccessibility="no"
            caretHidden
          />
          {rendererRecovery === null && (
            <View
              style={styles.container}
              pointerEvents={webOpened ? 'auto' : 'none'}
              importantForAccessibility={webOpened ? 'auto' : 'no-hide-descendants'}
              accessibilityElementsHidden={!webOpened}
            >
              <WebView
                key={webVersion}
                ref={webRef}
                style={[styles.container, { backgroundColor: theme.colors.paper }]}
                source={EDITOR_SOURCE}
                originWhitelist={['*']}
                javaScriptEnabled
                domStorageEnabled={false}
                onMessage={onWebMessage}
                onRenderProcessGone={onRendererGone}
                onContentProcessDidTerminate={onRendererGone}
                keyboardDisplayRequiresUserAction={false}
                hideKeyboardAccessoryView
                automaticallyAdjustContentInsets={false}
                overScrollMode="never"
                setBuiltInZoomControls={false}
                scalesPageToFit={false}
                textZoom={Math.round(windowSize.fontScale * 100)}
              />
            </View>
          )}
          {!webOpened && (
            <View
              style={[StyleSheet.absoluteFill, { backgroundColor: theme.colors.paper }]}
              pointerEvents={problem ? 'auto' : 'none'}
            >
              {problem ? (
                <View style={styles.missing}>
                  <Text style={[styles.missingText, { color: theme.colors.text }]} accessibilityRole="alert">
                    {problem}
                  </Text>
                  {problemReason && (
                    <>
                      <Text style={[styles.missingText, { color: theme.colors.textMuted }]}>{problemReason}</Text>
                      <Pressable
                        style={[styles.missingButton, { borderColor: theme.colors.borderStrong }]}
                        onPress={loadIssue ? () => void loadNote() : retryRenderer}
                        accessibilityRole="button"
                        accessibilityLabel="Try again"
                      >
                        <Text style={[styles.missingText, { color: theme.colors.text }]}>Try again</Text>
                      </Pressable>
                    </>
                  )}
                  <Pressable
                    style={[styles.missingButton, { borderColor: theme.colors.borderStrong }]}
                    onPress={goBack}
                    accessibilityRole="button"
                    accessibilityLabel="Go back"
                  >
                    <Text style={[styles.missingText, { color: theme.colors.text }]}>Go back</Text>
                  </Pressable>
                </View>
              ) : preview ? (
                <View
                  accessibilityElementsHidden
                  importantForAccessibility="no-hide-descendants"
                  style={[
                    styles.openingPreview,
                    { paddingHorizontal: marginsDp, paddingTop: reading ? spacing.lg + spacing.xs : spacing.xl }
                  ]}
                >
                  <Text
                    numberOfLines={reading ? undefined : 1}
                    style={[
                      styles.openingTitle,
                      !reading && (spaces === null || writable) && styles.openingEditableTitle,
                      { color: theme.colors.text, fontFamily: previewFont }
                    ]}
                  >
                    {title || preview.title}
                  </Text>
                  {previewAtPosition ? (
                    <View style={[styles.openingLine, { backgroundColor: theme.colors.border }]} />
                  ) : (
                    <Text
                      style={{
                        color: theme.colors.text,
                        fontFamily: mode === 'source' ? 'monospace' : previewFont,
                        fontSize: previewSize,
                        lineHeight: previewSize * previewLeading,
                        marginTop: reading ? spacing.xs : spacing.lg + spacing.xs,
                        includeFontPadding: false
                      }}
                    >
                      {preview.text}
                    </Text>
                  )}
                </View>
              ) : !note && !draft && !focusBody ? (
                <View style={styles.missing}>
                  <ActivityIndicator size="large" color={theme.colors.accent} accessibilityLabel="Loading note" />
                </View>
              ) : null}
            </View>
          )}
        </View>

        {webOpened && (
          <>
            {writable && !reading && !findOpen && keyboardUp && !toolSheet && (
              <ScrollView
                horizontal
                keyboardShouldPersistTaps="always"
                showsHorizontalScrollIndicator={false}
                style={[styles.accessory, { borderColor: theme.colors.borderStrong }]}
                contentContainerStyle={styles.accessoryCells}
              >
                {keyboardItems.map((id) => {
                  const tool = KEYBOARD_TOOLS[id]
                  const level = id === 'heading' && typeof textBlock === 'number' ? textBlock : undefined
                  const label = level === undefined ? tool.label : level === 0 ? 'Paragraph' : `Heading ${level}`
                  const pressed = formatPressed(id, context.formatting)
                  return (
                    <ChromeButton
                      key={id}
                      label={pressed === 'mixed' ? `${label} (partially applied)` : label}
                      icon={level === undefined ? tool.icon : TEXT_BLOCK_ICONS[level]}
                      iconSize={22}
                      onPress={() => chooseKeyboardTool(id)}
                      onLongPress={id === 'undo' && context.canRedo ? redo : undefined}
                      disabled={toolDisabled(id)}
                      active={pressed === true}
                      accent={pressed === 'mixed'}
                      expanded={id === 'plus' || id === 'more' ? false : undefined}
                      selected={pressed === undefined ? undefined : pressed === true}
                      style={styles.accessoryButton}
                    />
                  )
                })}
              </ScrollView>
            )}

            {reading && readingBarVisible && findQuery === null && !keyboardUp && (
              <View style={[styles.readingBar, { borderTopColor: theme.colors.border }]}>
                <ChromeButton
                  label="Library"
                  icon={LibraryBig}
                  showLabel
                  style={styles.readingButton}
                  onPress={() => void proposeLeave(() => nav.push('home', { openLibrary: true, returnToNote: true }))}
                />
                <ChromeButton
                  label="Find in note"
                  icon={Search}
                  showLabel
                  style={styles.readingButton}
                  onPress={openFind}
                />
                <ChromeButton
                  label="Edit"
                  icon={SquarePen}
                  showLabel
                  style={styles.readingButton}
                  onPress={() => selectMode('live', true)}
                  accent
                  disabled={!writable}
                />
                <ChromeButton
                  label="Details"
                  icon={PanelRight}
                  showLabel
                  style={styles.readingButton}
                  onPress={openSheet}
                />
              </View>
            )}
          </>
        )}
      </KeyboardAvoidingView>

      {toolSheet === 'insert' && writable && (
        <ActionPanel title="Insert" closeLabel="Close Insert" onClose={closeToolSheet}>
          {recents.length > 0 && (
            <ScrollView
              horizontal
              keyboardShouldPersistTaps="handled"
              contentContainerStyle={[styles.recents, { borderBottomColor: theme.colors.border }]}
            >
              <Text style={[styles.receiptText, { color: theme.colors.textMuted }]}>Recent</Text>
              {recents.map((id) => (
                <Pressable
                  key={id}
                  style={styles.recentButton}
                  onPress={() => chooseInsert(id)}
                  accessibilityRole="button"
                  accessibilityLabel={`Recent: ${INSERT_TOOLS[id].label}`}
                >
                  <Text
                    style={[styles.recentLabel, { color: theme.colors.text, borderColor: theme.colors.borderStrong }]}
                  >
                    {INSERT_TOOLS[id].label}
                  </Text>
                </Pressable>
              ))}
            </ScrollView>
          )}
          <View style={styles.insertGrid}>
            {canDraw && (
              <ChromeButton
                label="Drawing"
                icon={SquarePen}
                showLabel
                style={styles.insertCell}
                onPress={() => {
                  restoreAccessoryFocus.current = false
                  closeToolSheet()
                  openDrawing()
                }}
              />
            )}
            {INSERT_ITEM_IDS.map((id) => (
              <ChromeButton
                key={id}
                label={INSERT_TOOLS[id].label}
                icon={INSERT_TOOLS[id].icon}
                showLabel
                onPress={() => chooseInsert(id)}
                style={styles.insertCell}
              />
            ))}
          </View>
        </ActionPanel>
      )}
      {toolSheet === 'formatting' && writable && (
        <ActionPanel title="More editor actions" closeLabel="Close editor actions" onClose={closeToolSheet}>
          {sheetItems.current.map((id) => {
            const { label, icon } = KEYBOARD_TOOLS[id]
            const pressed = formatPressed(id, context.formatting)
            return (
              <ActionRow
                key={id}
                label={label}
                accessibilityLabel={pressed === 'mixed' ? `${label} (partially applied)` : label}
                icon={icon}
                disabled={toolDisabled(id)}
                selected={pressed === true}
                onPress={() => {
                  restoreAccessoryFocus.current = false
                  setToolSheet(null)
                  chooseKeyboardTool(id)
                }}
              />
            )
          })}
          {EXTRA_INSERTS.map((id) => (
            <ActionRow
              key={id}
              label={INSERT_TOOLS[id].label}
              icon={INSERT_TOOLS[id].icon}
              onPress={() => chooseInsert(id)}
            />
          ))}
        </ActionPanel>
      )}
      {toolSheet === 'shortcuts' && (
        <ActionPanel title="Keyboard shortcuts" closeLabel="Close keyboard shortcuts" onClose={closeToolSheet}>
          {MOBILE_EDITOR_SHORTCUTS.map(({ label, keys }) => (
            <View key={keys} accessible accessibilityLabel={`${label}, ${keys}`} style={styles.shortcutRow}>
              <Text style={[styles.buttonLabel, { color: theme.colors.text }]}>{label}</Text>
              <Text style={[styles.buttonLabel, { color: theme.colors.textMuted }]}>{keys}</Text>
            </View>
          ))}
        </ActionPanel>
      )}
      <NoteActionsSheet
        spaceId={spaceId}
        note={menuOpen && note ? { ...note, name: title } : null}
        writable={writable}
        onClose={() => setMenuOpen(false)}
        onChanged={applyNoteChanges}
        onDetails={openSheet}
        onRename={focusTitle}
        onInsert={editable && !reading ? () => openToolSheet('insert') : undefined}
        onAiWriting={webOpened ? () => setAiOpen({ routeKey: route.key, webVersion }) : undefined}
        onKeyboardShortcuts={() => openToolSheet('shortcuts')}
        kept={isKept}
        onToggleKeep={webOpened ? toggleKeep : undefined}
        beforeRead={flushForNoteAction}
        beforeDelete={confirmLeave}
        onDeleted={() => void nav.pop()}
        onDeleteFailed={() => {
          leavingAfterSaveRef.current = false
        }}
      />
      {aiVisible && (
        <NoteAiSheet
          key={route.key + ':' + webVersion}
          spaceId={spaceId}
          noteId={noteId}
          writable={editable}
          shared={space?.kind !== 'personal'}
          reading={reading}
          bridge={aiBridge}
          currentTitle={() => titleRef.current}
          flushNote={flushForNoteAction}
          onMetadata={({ name, folderId }) => {
            if (name !== undefined) {
              autoTitleRef.current = false
              titleRef.current = name
              setTitle((previous) => ({ ...previous, title: name }))
            }
            const current = noteRef.current
            if (current)
              applyNoteChanges(current, {
                ...(name !== undefined && { name }),
                ...(folderId !== undefined && { folderId })
              })
          }}
          onClose={() => setAiOpen(null)}
        />
      )}
      {destinationOpen && (
        <DraftDestinationPicker
          spaces={spaces?.filter(canWrite) ?? null}
          error={spaceError}
          onClose={closeDestination}
          onPick={(target) => void changeDestination(target)}
        />
      )}
      {imageMenu && (
        <ActionPanel title="Image" closeLabel="Close image actions" onClose={closeImageMenu}>
          <ActionRow
            label="Copy"
            icon={Copy}
            onPress={chooseImageAction(() => void runImageAction('Copy', imageMenu.hash))}
          />
          <ActionRow
            label="Share"
            icon={Share2}
            onPress={chooseImageAction(() => void runImageAction('Share', imageMenu.hash))}
          />
          <ActionRow
            label="Save to device"
            icon={Download}
            onPress={chooseImageAction(() => void runImageAction('Save', imageMenu.hash))}
          />
          {writable && imageMenu.pos !== undefined && (
            <>
              <ActionRow
                label="Resize"
                icon={Scan}
                onPress={chooseImageAction(() =>
                  postToWeb('command', { name: 'startImageResize', arg: String(imageMenu.pos) })
                )}
              />
              {imageMenu.hasSize && (
                <ActionRow
                  label="Reset size"
                  icon={RotateCcw}
                  onPress={chooseImageAction(() =>
                    postToWeb('command', { name: 'resetImageSize', arg: String(imageMenu.pos) })
                  )}
                />
              )}
            </>
          )}
          {writable && imageMenu.removePos !== undefined && (
            <ActionRow
              label="Remove"
              icon={Trash2}
              danger
              onPress={chooseImageAction(() =>
                postToWeb('command', { name: 'removeImage', arg: imageMenu.hash, pos: imageMenu.removePos })
              )}
            />
          )}
          <ActionRow label="Cancel" icon={X} onPress={closeImageMenu} />
        </ActionPanel>
      )}
      {syncDetailsOpen && (
        <ActionPanel title="Sync status" closeLabel="Close sync status" onClose={() => setSyncDetailsOpen(false)}>
          <Text style={[styles.syncDetails, { color: theme.colors.text }]}>{syncDetails}</Text>
          <ActionRow
            label="Your devices"
            icon={Laptop}
            onPress={() => {
              setSyncDetailsOpen(false)
              void proposeLeave(() => nav.push('devices'))
            }}
          />
        </ActionPanel>
      )}
      {sheetOpen && (
        <NoteSheet
          open={sheetOpen}
          docked={detailsWidth > 0}
          spaceId={spaceId}
          noteId={noteId}
          onClose={closeSheet}
          onJumpToLine={jumpToLine}
        />
      )}
      {drawing && (
        <React.Suspense fallback={null}>
          <DrawingModal
            spaceId={spaceId}
            noteId={noteId}
            target={drawing.target}
            writable={canDraw}
            save={saveDrawing}
            close={closeDrawing}
          />
        </React.Suspense>
      )}
      <TypographySheet open={typographyOpen} onClose={closeTypography} view={mode} onViewChange={selectMode} />
    </SafeAreaView>
  )
}

type EditorIcon = typeof ArrowLeft
type Tool = { label: string; icon: EditorIcon; command?: string; arg?: string }

const TEXT_BLOCK_ICONS = [Pilcrow, Heading1, Heading2, Heading3, Heading4, Heading5, Heading6]

const KEYBOARD_TOOLS: Record<BarItemId, Tool> = {
  plus: { label: 'Insert', icon: Plus },
  more: { label: 'More editor actions', icon: MoreVertical },
  checklist: { label: 'Checklist', icon: ListChecks, command: 'checklist' },
  bullet: { label: 'Bullet list', icon: List, command: 'list' },
  heading: { label: 'Heading', icon: Heading, command: 'heading' },
  photo: { label: 'Photo', icon: Image },
  undo: { label: 'Undo', icon: Undo2, command: 'undo' },
  redo: { label: 'Redo', icon: Redo2, command: 'redo' },
  hide: { label: 'Hide keyboard', icon: KeyboardOff },
  outdent: { label: 'Outdent', icon: Outdent, command: 'outdent' },
  indent: { label: 'Indent', icon: Indent, command: 'indent' },
  numbered: { label: 'Numbered list', icon: ListOrdered, command: 'numbered' },
  bold: { label: 'Bold', icon: Bold, command: 'bold' },
  italic: { label: 'Italic', icon: Italic, command: 'italic' },
  highlight: { label: 'Highlight', icon: Highlighter, command: 'highlight' },
  link: { label: 'Link', icon: Link, command: 'link' },
  strike: { label: 'Strike', icon: Strikethrough, command: 'strike' },
  code: { label: 'Inline code', icon: CodeXml, command: 'code' },
  quote: { label: 'Quote', icon: Quote, command: 'quote' },
  codeblock: { label: 'Code block', icon: SquareCode, command: 'codeblock' }
}

const INSERT_TOOLS = {
  h1: { label: 'Heading 1', icon: Heading1, command: 'heading', arg: '1' },
  h2: { label: 'Heading 2', icon: Heading2, command: 'heading', arg: '2' },
  h3: { label: 'Heading 3', icon: Heading3, command: 'heading', arg: '3' },
  table: { label: 'Table', icon: Table, command: 'table' },
  divider: { label: 'Divider', icon: Minus, command: 'divider' },
  codeblock: { label: 'Code block', icon: SquareCode, command: 'codeblock' },
  callout: { label: 'Callout', icon: MessageSquareText, command: 'callout' },
  date: { label: 'Today', icon: CalendarDays, command: 'date' },
  linkNote: { label: 'Link to note', icon: FileSymlink, command: 'linkNote' },
  math: { label: 'Math', icon: Sigma, command: 'insertBlock', arg: 'math' },
  diagram: { label: 'Diagram', icon: GitFork, command: 'insertBlock', arg: 'mermaid' },
  photo: { label: 'Photos', icon: Image },
  camera: { label: 'Camera', icon: Camera },
  file: { label: 'File', icon: Paperclip },
  pasteImage: { label: 'Paste image', icon: ClipboardPaste }
} as const satisfies Record<string, Tool>
type PlusItemId = keyof typeof INSERT_TOOLS
const INSERT_ITEM_IDS: readonly PlusItemId[] = [
  'camera',
  'photo',
  'file',
  'pasteImage',
  'table',
  'linkNote',
  'codeblock',
  'math',
  'diagram'
]
const EXTRA_INSERTS = ['h1', 'h2', 'h3', 'divider', 'callout', 'date'] as const
const ICON_STROKE = 1.75
const EDITOR_SOURCE = { html: editorHtml }

function folderPath(folders: Map<string, Folder>, folderId?: string): string {
  const names: string[] = []
  const seen = new Set<string>()
  let id = folderId
  while (id && !seen.has(id)) {
    const folder = folders.get(id)
    if (!folder) break
    seen.add(id)
    names.unshift(folder.name)
    id = folder.parentId ?? undefined
  }
  return names.join(' › ')
}

function ChromeButton({
  label,
  icon: Icon,
  glyph,
  onPress,
  onLongPress,
  showLabel,
  accent,
  active,
  expanded,
  selected,
  disabled,
  iconSize = 20,
  style
}: {
  label: string
  icon?: EditorIcon
  glyph?: string
  onPress: () => void
  onLongPress?: () => void
  showLabel?: boolean
  accent?: boolean
  active?: boolean
  expanded?: boolean
  selected?: boolean
  disabled?: boolean
  iconSize?: number
  style?: StyleProp<ViewStyle>
}) {
  const theme = useTheme()
  const color = disabled ? theme.colors.textHint : accent ? theme.colors.accent : theme.colors.text
  return (
    <Pressable
      style={({ pressed }) => [
        styles.button,
        style,
        (pressed || active || selected) && { backgroundColor: theme.colors.selected }
      ]}
      onPress={onPress}
      onLongPress={onLongPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled, expanded: expanded ?? (selected === undefined ? active : undefined), selected }}
      accessibilityActions={onLongPress ? [{ name: 'redo', label: 'Redo' }] : undefined}
      onAccessibilityAction={(event) => {
        if (event.nativeEvent.actionName === 'redo') onLongPress?.()
      }}
    >
      {Icon && <Icon size={iconSize} strokeWidth={ICON_STROKE} color={color} />}
      {glyph && <Text style={[styles.glyph, { color }]}>{glyph}</Text>}
      {showLabel && (
        <Text
          style={[
            styles.buttonLabel,
            { color: accent || disabled ? color : theme.colors.textMuted },
            accent && styles.emphasis
          ]}
        >
          {label}
        </Text>
      )}
    </Pressable>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: BAR_HEIGHT,
    borderBottomWidth: StyleSheet.hairlineWidth
  },
  button: {
    minWidth: spacing.xxxl,
    minHeight: spacing.xxxl,
    alignItems: 'center',
    justifyContent: 'center'
  },
  glyph: { fontSize: textSize.title, fontWeight: textWeight.semibold },
  identity: { flex: 1, minWidth: 0, gap: spacing.tight },
  breadcrumb: { fontSize: textSize.ui, fontWeight: textWeight.semibold, lineHeight: 20 },
  destinationTarget: {
    alignSelf: 'flex-start',
    minHeight: spacing.xxxl,
    justifyContent: 'center',
    marginHorizontal: spacing.lg,
    maxWidth: '90%'
  },
  destination: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    padding: spacing.sm,
    borderRadius: corner.pill,
    borderWidth: StyleSheet.hairlineWidth
  },
  destinationLabel: { fontSize: textSize.ui, flexShrink: 1 },
  receipt: { minHeight: spacing.xxxl, justifyContent: 'center' },
  receiptText: { fontSize: textSize.small },
  syncDetails: { marginHorizontal: spacing.lg, marginVertical: spacing.md, fontSize: textSize.body },
  findRow: { flexDirection: 'row', alignItems: 'center' },
  findActions: { paddingHorizontal: spacing.sm, gap: spacing.xs },
  replaceButton: { paddingHorizontal: spacing.sm },
  findInput: {
    flex: 1,
    minWidth: 0,
    minHeight: spacing.xxxl,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: corner.control,
    fontSize: textSize.body
  },
  matchCount: { fontSize: textSize.small, marginHorizontal: spacing.sm, flexShrink: 1 },
  banner: {
    borderRadius: corner.card,
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.md,
    marginHorizontal: spacing.lg,
    marginTop: spacing.sm
  },
  bannerText: { fontSize: textSize.ui, lineHeight: 20 },
  missing: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: spacing.xl,
    gap: spacing.lg
  },
  keyboardInput: { position: 'absolute', width: 1, height: 1, padding: 0, opacity: 0 },
  missingText: { fontSize: textSize.body, textAlign: 'center' },
  openingPreview: { width: '100%', maxWidth: NOTE_COLUMN_WIDTH, alignSelf: 'center' },
  openingTitle: {
    fontSize: textSize.display,
    lineHeight: textSize.display + spacing.sm,
    fontWeight: textWeight.semibold,
    includeFontPadding: false
  },
  openingEditableTitle: { minHeight: spacing.xxxl },
  openingLine: { height: spacing.sm, width: '40%', marginTop: spacing.lg, borderRadius: corner.pill },
  missingButton: {
    minHeight: spacing.xxxl,
    justifyContent: 'center',
    borderWidth: 1,
    borderRadius: corner.control,
    paddingHorizontal: spacing.lg
  },
  readingBar: {
    flexDirection: 'row',
    minHeight: BAR_HEIGHT,
    borderTopWidth: StyleSheet.hairlineWidth
  },
  readingButton: { flex: 1, paddingVertical: spacing.xs, paddingHorizontal: spacing.xs, gap: spacing.tight },
  buttonLabel: { fontSize: textSize.small, textAlign: 'center' },
  emphasis: { fontWeight: textWeight.semibold },
  accessory: { height: TOOLBAR_HEIGHT, flexGrow: 0, flexShrink: 0, borderTopWidth: StyleSheet.hairlineWidth },
  accessoryCells: { flexGrow: 1, justifyContent: 'space-evenly' },
  accessoryButton: { flexGrow: 1, minHeight: 48, minWidth: 48, borderRadius: corner.control },
  recents: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: TOOLBAR_HEIGHT,
    borderBottomWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: spacing.md,
    gap: spacing.sm
  },
  recentButton: { minHeight: 48, minWidth: 48, justifyContent: 'center' },
  recentLabel: {
    fontSize: textSize.ui,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
    borderRadius: corner.control,
    borderWidth: StyleSheet.hairlineWidth
  },
  insertGrid: { flexDirection: 'row', flexWrap: 'wrap' },
  insertCell: { width: '33.333%', minHeight: 64, gap: spacing.xs, padding: spacing.xs },
  shortcutRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    minHeight: 48,
    paddingHorizontal: spacing.lg
  }
})
