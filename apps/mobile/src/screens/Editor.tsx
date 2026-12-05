import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ActivityIndicator,
  Alert,
  Keyboard,
  KeyboardAvoidingView,
  Linking,
  Platform,
  Pressable,
  ScrollView,
  Share,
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
import * as Clipboard from 'expo-clipboard'
import * as LegacyFileSystem from 'expo-file-system/legacy'
import * as Sharing from 'expo-sharing'

import { WebView } from 'react-native-webview'
import type { WebViewMessageEvent } from 'react-native-webview'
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
  Check,
  ChevronDown,
  ChevronUp,
  CircleAlert,
  ClipboardPaste,
  Copy,
  FileDown,
  FileSymlink,
  FolderInput,
  Heading,
  Heading1,
  Heading2,
  Heading3,
  Highlighter,
  History,
  Image,
  Indent,
  Info,
  Italic,
  KeyboardOff,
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
  Pin,
  Plus,
  Quote,
  Search,
  Share2,
  SquareCode,
  SquarePen,
  Strikethrough,
  Table,
  Trash2,
  Undo2,
  X
} from 'lucide-react-native'

import { call } from '../api'
import { insertImageFromClipboard } from '../editor/pasteImage'
import { type PlusItemId } from '../editor/PlusPanel'
import { NoteSheet } from '../components/NoteSheet'
import { TypographySheet } from '../components/TypographySheet'
import { confirmDeleteNote } from '../confirm'
import { barFor, type BarItemId, type EditorContext } from '@peernotes/shared/format-toolbar'
import editorHtml from '../generated/editorHtml'
import { useBackendEvent } from '../hooks/useBackendEvent'
import { registerFlush } from '../lifecycle'
import { saveLabels, userMessage } from '../labels'
import { useBackHandler, useBeforePop, useNav } from '../nav'
import { editorChromeLayer } from '../sheetState'
import { getEditorMode, markScrollApplied, setEditorMode } from '../screenMemory'
import { useSetting } from '../settings'
import { useAccountStatus } from '../account'
import { useTheme } from '../theme'
import type { Folder, Note, NoteSummary, Space, SyncStateName } from '../types'

import { radii as corner, space as spacing, type as textSize, weight as textWeight } from '../theme/tokens'
type EditorParams = {
  spaceId?: string
  noteId?: string
  scrollTo?: number
  focus?: 'body'
}

type SaveStatus = 'clean' | 'dirty' | 'saving' | 'error'

// The WebView batches local Yjs updates (50 ms / 50 ops, merged with
// Y.mergeUpdates) and RN sends each batch via notes.update. Yjs is not imported
// in RN (lib0 needs a webcrypto polyfill there). Before a flush the WebView is
// asked to emit its pending batch; we wait for the resulting `localUpdate`
// (or for the editor to settle if there was nothing pending), whichever first.
// 1000 ms: on a slow device the ack can take longer than 400 ms, and giving up
// early loses the last keystrokes when Android kills the app right after.
const FLUSH_ACK_TIMEOUT_MS = 1000

// Height of the smart keyboard bar above the keyboard / plus panel.
const TOOLBAR_HEIGHT = 48
const BAR_HEIGHT = 56
const DEFAULT_PANEL_HEIGHT = 304
// Breathing room the editor keeps around the caret when it scrolls.
const INSET_TOP = 8
const INSET_BOTTOM = 16
const WRITING_INSET_BOTTOM = 64
// Space titles are refreshed this long after the space changes.
const TITLES_DEBOUNCE_MS = 1000

// Attachment reads/writes backing the image menu and pasted images (large
// images can take a while on a slow device).
const ATTACHMENT_TIMEOUT_MS = 120000

// Suggested file extension for an image staged in the cache directory. Only
// the share sheet sees the file name — the MIME type carries the real type.
const IMAGE_EXTENSIONS: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/bmp': 'bmp',
  'image/svg+xml': 'svg',
  'image/heic': 'heic'
}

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
    input.addEventListener('input', () => post('noteTitleInput', { title: input.value }));
    input.addEventListener('blur', () => post('noteTitleBlur'));
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.isComposing) input.blur();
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
    window.__pnDocumentTitle = (state) => {
      const reading = state.mode === 'reading';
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
      input.setAttribute('autocorrect', state.spellCheck ? 'on' : 'off');
      input.setAttribute('autocapitalize', state.spellCheck ? 'sentences' : 'none');
      if (input.value !== state.title) input.value = state.title;
      heading.textContent = state.title || 'Untitled';
      const field = state.editable ? input : heading;
      if (field.parentElement !== title) title.replaceChildren(field);
      attach();
      if (!reading) scrollHost.style.setProperty('--pn-title-height', title.offsetHeight + 'px');
      if (state.focusTitle && state.editable) {
        input.focus();
        input.select();
        post('noteTitleFocused');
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

function imageExtension(mime: string): string {
  return IMAGE_EXTENSIONS[mime] ?? 'img'
}

// v2 editor: the body is the shared CodeMirror editor in a WebView, bound to
// the note's Yjs document. The WebView emits incremental Yjs updates, batched
// for 50 ms and sent via notes.update; remote updates arrive as
// `note.remoteUpdate` events and are forwarded into the WebView. The title
// renames on blur; everything flushes on back/unmount (and on app background
// through registerFlush — see src/lifecycle.ts).
export default function Editor() {
  const nav = useNav()
  const theme = useTheme()

  // Params are captured once at mount (see FolderNotes.tsx). The note is
  // always created before this screen is pushed, so noteId is present.
  const [params] = useState(() => (nav.current.params ?? {}) as EditorParams)
  const spaceId = params.spaceId ?? ''
  const noteId = params.noteId ?? ''
  const focusBody = params.focus === 'body'

  const [note, setNote] = useState<Note | null>(null)
  const [missing, setMissing] = useState(false)
  const [space, setSpace] = useState<Space | null>(null)
  const [folders, setFolders] = useState<Folder[]>([])
  const [onlyOnThisDevice, setOnlyOnThisDevice] = useState(false)
  const writable = space?.writable === true
  const [title, setTitle] = useState('')
  // The screen unmounts under pushed screens (App.tsx renders only the top
  // route) and remounts on the way back, so the mode is remembered per note
  // in screenMemory — reading mode survives the image viewer and History.
  const [mode, setMode] = useState<'live' | 'reading'>(
    () => getEditorMode<'live' | 'reading'>(spaceId, noteId) ?? 'live'
  )
  const [webReady, setWebReady] = useState(false)
  const [webVersion, setWebVersion] = useState(0)
  const [keyboardUp, setKeyboardUp] = useState(false)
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
  const [status, setStatus] = useState<SaveStatus>('clean')
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [plusOpen, setPlusOpen] = useState(false)
  const [sheetOpen, setSheetOpen] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [moveOpen, setMoveOpen] = useState(false)
  const [typographyOpen, setTypographyOpen] = useState(false)
  const [readingBarVisible, setReadingBarVisible] = useState(true)
  const [findQuery, setFindQuery] = useState<string | null>(null)
  const [findResult, setFindResult] = useState({ count: 0, index: 0 })
  const [recents, setRecents] = useState<PlusItemId[]>([])
  const lastKeyboardHeightRef = useRef(DEFAULT_PANEL_HEIGHT)
  const focusedNewRef = useRef(false)
  const [context, setContext] = useState<EditorContext>({
    hasSelection: false,
    list: null,
    listDepth: 0,
    heading: 0,
    inCode: false,
    canUndo: false,
    canRedo: false
  })

  // Latest values/flags for the async save paths (kept out of state so the
  // debounce doesn't resubscribe on every keystroke).
  const titleRef = useRef('')
  const webRef = useRef<React.ElementRef<typeof WebView>>(null)
  // Local incremental Yjs updates (base64) not yet accepted by the backend.
  const pendingUpdatesRef = useRef<string[]>([])
  const inflightUpdateRef = useRef<string | null>(null)
  const reloadingRef = useRef(false)
  const reloadAgainRef = useRef(false)
  const reloadPendingRef = useRef<string[]>([])
  const reloadReadyRef = useRef<(() => void) | null>(null)
  const mountedRef = useRef(true)
  // Remote updates that arrived before the note was opened in the WebView.
  const queuedRemoteRef = useRef<string[]>([])
  const openedRef = useRef(false)
  const noteRef = useRef<Note | null>(null)
  const titleDirtyRef = useRef(false)
  const bodyDirtyRef = useRef(false)
  const savingRef = useRef(0)
  const errRef = useRef<string | null>(null)
  const sendingRef = useRef<Promise<void> | null>(null)
  const postToWebRef = useRef<(type: string, payload?: object) => void>(() => {})
  const flushAckWaitersRef = useRef<Set<() => void>>(new Set())
  const leavingAfterSaveRef = useRef(false)

  const updateStatus = useCallback(() => {
    const next: SaveStatus =
      errRef.current !== null
        ? 'error'
        : savingRef.current > 0
          ? 'saving'
          : titleDirtyRef.current || bodyDirtyRef.current
            ? 'dirty'
            : 'clean'
    setStatus(next)
  }, [])

  const applyError = useCallback(
    (message: string | null) => {
      errRef.current = message
      setErrorMsg(message)
      updateStatus()
    },
    [updateStatus]
  )

  const loadNote = useCallback(async () => {
    if (spaceId === '' || noteId === '') return
    try {
      const n = await call<Note>('notes.get', { spaceId, noteId })
      if (!mountedRef.current || reloadingRef.current || noteRef.current !== null) return
      setNote(n)
      setTitle(n.name)
      noteRef.current = n
      titleRef.current = n.name
      titleDirtyRef.current = false
      bodyDirtyRef.current = false
      savingRef.current = 0
      pendingUpdatesRef.current = []
      applyError(null)
    } catch {
      if (!mountedRef.current || reloadingRef.current || noteRef.current !== null) return
      // The note vanished (deleted elsewhere) — offer a way back.
      setNote(null)
      setMissing(true)
    }
  }, [spaceId, noteId, applyError])

  useEffect(() => {
    void loadNote()
  }, [loadNote])

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const list = await call<Space[]>('spaces.list', {})
        const space = list.find((s) => s.spaceId === spaceId)
        if (!cancelled) setSpace(space ?? null)
      } catch {
        if (!cancelled) setSpace(null)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [spaceId])

  const refreshFolders = useCallback(async () => {
    try {
      const list = await call<Folder[]>('folders.list', { spaceId })
      if (mountedRef.current) setFolders(list.filter((folder) => !folder.deleted))
    } catch {
      // The breadcrumb can still show the space name.
    }
  }, [spaceId])

  const refreshSync = useCallback(async () => {
    try {
      const list = await call<{ spaceId: string; state: SyncStateName; activeOthers?: number }[]>('sync.status', {})
      const current = list.find((item) => item.spaceId === spaceId)
      if (mountedRef.current) setOnlyOnThisDevice(current?.state === 'solo' || current?.activeOthers === 0)
    } catch {
      if (mountedRef.current) setOnlyOnThisDevice(false)
    }
  }, [spaceId])

  useEffect(() => {
    if (!spaceId) return
    void refreshFolders()
    void refreshSync()
  }, [spaceId, refreshFolders, refreshSync])

  const flushTitle = useCallback(async () => {
    if (!titleDirtyRef.current) return
    const snapshot = titleRef.current
    titleDirtyRef.current = false
    savingRef.current += 1
    updateStatus()
    try {
      await call('notes.rename', { spaceId, noteId, name: snapshot })
      savingRef.current -= 1
      applyError(null)
    } catch (e) {
      titleDirtyRef.current = true
      savingRef.current -= 1
      applyError(userMessage(e))
    }
  }, [spaceId, noteId, updateStatus, applyError])

  const drainPending = useCallback(async () => {
    // Updates are sent in order; on failure the rest stay queued for a retry.
    while (!reloadingRef.current && pendingUpdatesRef.current.length > 0) {
      const update = pendingUpdatesRef.current.shift() as string
      inflightUpdateRef.current = update
      savingRef.current += 1
      updateStatus()
      try {
        await call('notes.update', { spaceId, noteId, update })
        inflightUpdateRef.current = null
        savingRef.current -= 1
        bodyDirtyRef.current = pendingUpdatesRef.current.length > 0
        applyError(null)
      } catch (e) {
        inflightUpdateRef.current = null
        pendingUpdatesRef.current.unshift(update)
        bodyDirtyRef.current = true
        savingRef.current -= 1
        applyError(userMessage(e))
        return
      }
    }
  }, [spaceId, noteId, updateStatus, applyError])

  const sendPending = useCallback((): Promise<void> => {
    // One drain loop at a time; later calls join it (it re-checks the queue).
    if (sendingRef.current !== null) return sendingRef.current
    const run = drainPending().finally(() => {
      sendingRef.current = null
    })
    sendingRef.current = run
    return run
  }, [drainPending])

  const flushBody = useCallback(async () => {
    // Ask the WebView to emit anything it is still batching, then send.
    if (openedRef.current) {
      postToWebRef.current('command', { name: 'flush' })
      await new Promise<void>((resolve) => {
        const timeout = setTimeout(() => {
          flushAckWaitersRef.current.delete(handler)
          resolve()
        }, FLUSH_ACK_TIMEOUT_MS)
        const handler = () => {
          clearTimeout(timeout)
          flushAckWaitersRef.current.delete(handler)
          resolve()
        }
        flushAckWaitersRef.current.add(handler)
      })
    }
    await sendPending()
  }, [sendPending])

  const flush = useCallback(async () => {
    await Promise.all([flushTitle(), flushBody()])
  }, [flushTitle, flushBody])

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
    const opened = call('notes.open', params).catch((e) => {
      applyError(userMessage(e))
    })
    return () => {
      mountedRef.current = false
      reloadingRef.current = false
      reloadReadyRef.current?.()
      reloadReadyRef.current = null
      const flushed = leavingAfterSaveRef.current ? Promise.resolve() : flushRef.current()
      void Promise.all([opened, flushed])
        .then(() => call('notes.close', params))
        .catch((e) => {
          applyError(userMessage(e))
        })
    }
  }, [spaceId, noteId, applyError])

  useEffect(() => {
    return registerFlush(() => flushRef.current())
  }, [])

  // Confirm any editor leave: flush the WebView, await the pending save, and
  // stay put when the save fails. Called from header/hardware/gesture back and
  // from in-editor navigation (wikilink, image viewer, history, etc.).
  const confirmLeave = useCallback(async (): Promise<boolean> => {
    await flushRef.current()
    if (errRef.current === null && !titleDirtyRef.current && !bodyDirtyRef.current) {
      leavingAfterSaveRef.current = true
      return true
    }
    return await new Promise<boolean>((resolve) => {
      Alert.alert('Not saved', 'Retry / Discard changes / Stay', [
        { text: 'Stay', style: 'cancel', onPress: () => resolve(false) },
        {
          text: 'Discard',
          style: 'destructive',
          onPress: () => {
            leavingAfterSaveRef.current = true
            resolve(true)
          }
        },
        {
          text: 'Retry',
          onPress: () => {
            void confirmLeave().then(resolve)
          }
        }
      ])
    })
  }, [])

  const proposeLeave = useCallback(
    async (navigate: () => unknown, keepsEditor = false): Promise<void> => {
      if (!(await confirmLeave())) return
      await navigate()
      if (!keepsEditor) return
      // A push (image viewer, history) unmounts this editor — App.tsx renders
      // only the top route — and it remounts when the user comes back. Clear the
      // flag so later edits are flushed again on the next leave / unmount.
      leavingAfterSaveRef.current = false
    },
    [confirmLeave]
  )

  const beforePop = useCallback(async (): Promise<boolean> => {
    if (leavingAfterSaveRef.current) return true
    return confirmLeave()
  }, [confirmLeave])

  useBeforePop(beforePop)

  const onTitleChange = useCallback(
    (value: string) => {
      setTitle(value)
      titleRef.current = value
      titleDirtyRef.current = true
      applyError(null)
    },
    [applyError]
  )

  // --- WebView bridge ------------------------------------------------------
  const postToWeb = useCallback((type: string, payload: object = {}) => {
    const json = JSON.stringify({ type, payload })
    webRef.current?.injectJavaScript(`window.__pnReceive && window.__pnReceive(${JSON.stringify(json)});true;`)
  }, [])
  postToWebRef.current = postToWeb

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

  const togglePlus = useCallback(() => {
    setPlusOpen((prev) => {
      if (!prev) Keyboard.dismiss()
      return !prev
    })
  }, [])

  const hideKeyboard = useCallback(() => {
    setPlusOpen(false)
    Keyboard.dismiss()
    postToWeb('command', { name: 'blur' })
  }, [postToWeb])

  const insertImageAsset = useCallback(async (asset: ImagePicker.ImagePickerAsset) => {
    let base64 = asset.base64
    if (!base64) {
      try {
        base64 = await new File(asset.uri).base64()
      } catch {
        return
      }
    }
    if (!base64) return
    const file = {
      name: asset.fileName ?? 'Image.jpg',
      mime: asset.mimeType ?? 'image/jpeg',
      base64,
      width: asset.width ?? 0,
      height: asset.height ?? 0
    }
    postToWebRef.current('command', { name: 'insertImage', arg: JSON.stringify(file) })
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

  const onPickPhoto = useCallback(async () => {
    const response = await ImagePicker.requestMediaLibraryPermissionsAsync()
    if (response.status !== 'granted') {
      alertPermission('Photo library')
      return
    }
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      allowsMultipleSelection: true,
      selectionLimit: 10,
      base64: true,
      quality: 1
    })
    if (result.canceled) return
    for (const asset of result.assets) {
      await insertImageAsset(asset)
    }
  }, [alertPermission, insertImageAsset])

  const onCamera = useCallback(async () => {
    const response = await ImagePicker.requestCameraPermissionsAsync()
    if (response.status !== 'granted') {
      alertPermission('Camera')
      return
    }
    const result = await ImagePicker.launchCameraAsync({ base64: true })
    if (result.canceled) return
    for (const asset of result.assets) {
      await insertImageAsset(asset)
    }
  }, [alertPermission, insertImageAsset])

  const onPickFile = useCallback(async () => {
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
        postToWebRef.current('command', { name: 'insertText', arg: `[${name}](attachment:${res.hash})` })
      }
    } catch (e) {
      Alert.alert('Couldn\u2019t add file', userMessage(e))
    }
  }, [spaceId])

  const onPasteImage = useCallback(async () => {
    const ok = await insertImageFromClipboard(postToWebRef.current, (message) => {
      Alert.alert(message)
    })
    if (!ok) {
      Alert.alert('No image on clipboard', 'Copy a photo first, then tap Paste image.')
    }
  }, [])

  // A tapped [[wikilink]] opens the target note, creating it in a sensible
  // folder when it doesn't exist yet (same behaviour as the desktop shell).
  const openWikilink = useCallback(
    (target: string) => {
      const name = (target.split('#')[0] ?? '').trim()
      if (!name) return
      void proposeLeave(async () => {
        try {
          const all = await call<NoteSummary[]>('notes.list', { spaceId })
          const match = all.find((n) => !n.deleted && (n.name || '').toLowerCase() === name.toLowerCase())
          if (match) {
            nav.replace('editor', { spaceId, noteId: match.noteId })
            return
          }
          // Missing target: create it in this note's folder, else the first
          // folder in the space, else a fresh "Notes" folder.
          let folderId = noteRef.current?.folderId
          if (!folderId) {
            const folders = await call<Folder[]>('folders.list', { spaceId })
            folderId = folders.find((f) => !f.deleted)?.folderId
          }
          if (!folderId) {
            const made = await call<{ folderId: string }>('folders.create', { spaceId, name: 'Notes' })
            folderId = made.folderId
          }
          const created = await call<{ noteId: string }>('notes.createText', {
            spaceId,
            folderId,
            name,
            text: ''
          })
          nav.replace('editor', { spaceId, noteId: created.noteId })
        } catch (e) {
          Alert.alert('Couldn\u2019t open link', userMessage(e))
        }
      })
    },
    [spaceId, nav, proposeLeave]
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

  // Long-press on an inline image : fetch the bytes once, then
  // hand them to the clipboard or the system share sheet.
  const fetchImageAttachment = useCallback(
    async (hash: string): Promise<{ mime: string; data: string } | null> => {
      try {
        const a = await call<{ mime: string; data: string }>(
          'attachment.get',
          { spaceId, hash },
          { timeoutMs: ATTACHMENT_TIMEOUT_MS }
        )
        if (typeof a?.mime !== 'string' || typeof a?.data !== 'string' || !a.mime.startsWith('image/')) return null
        return { mime: a.mime, data: a.data }
      } catch {
        return null
      }
    },
    [spaceId]
  )

  const runImageAction = useCallback(
    async (action: 'copy' | 'share' | 'save', hash: string) => {
      const att = await fetchImageAttachment(hash)
      if (att === null) {
        Alert.alert('Couldn\u2019t load image')
        return
      }
      try {
        if (action === 'copy') {
          // setImageAsync takes the raw base64 string, without a data: prefix.
          await Clipboard.setImageAsync(att.data)
          return
        }
        // Share / "Save to device": stage the bytes in the cache directory and
        // hand the file to the system sheet, which offers "Save to Files" etc.
        const cacheDir = LegacyFileSystem.cacheDirectory
        if (cacheDir === null) throw new Error('Cache directory is unavailable')
        const cacheFile = `${cacheDir}peernotes-image-${hash}.${imageExtension(att.mime)}`
        await LegacyFileSystem.writeAsStringAsync(cacheFile, att.data, { encoding: 'base64' })
        await Sharing.shareAsync(cacheFile, { mimeType: att.mime, UTI: att.mime })
        if (action === 'save') Alert.alert('Saved to device')
      } catch (e) {
        const what = action === 'copy' ? 'copy image' : action === 'share' ? 'share image' : 'save image'
        Alert.alert(`Couldn\u2019t ${what}`, userMessage(e))
      }
    },
    [fetchImageAttachment]
  )

  // "Remove from note" needs no bytes — the editor drops the reference itself.
  const showImageMenu = useCallback(
    (hash: string, detail?: { pos?: number; hasSize?: boolean }) => {
      const buttons: { text: string; onPress?: () => void; style?: 'destructive' | 'cancel' }[] = [
        {
          text: 'Copy',
          onPress: () => {
            void runImageAction('copy', hash)
          }
        },
        {
          text: 'Share',
          onPress: () => {
            void runImageAction('share', hash)
          }
        },
        {
          text: 'Save to device',
          onPress: () => {
            void runImageAction('save', hash)
          }
        }
      ]
      if (typeof detail?.pos === 'number') {
        const pos = detail.pos
        buttons.push({
          text: 'Resize',
          onPress: () => {
            postToWebRef.current('command', { name: 'startImageResize', arg: String(pos) })
          }
        })
        if (detail.hasSize === true) {
          buttons.push({
            text: 'Reset size',
            onPress: () => {
              postToWebRef.current('command', { name: 'resetImageSize', arg: String(pos) })
            }
          })
        }
      }
      if (writable) {
        buttons.push({
          text: 'Remove from note',
          style: 'destructive',
          onPress: () => {
            postToWebRef.current('command', { name: 'removeImage', arg: hash })
          }
        })
      }
      buttons.push({ text: 'Cancel', style: 'cancel' })
      Alert.alert('Image', '', buttons)
    },
    [runImageAction, writable]
  )

  const onWebMessage = useCallback(
    (event: WebViewMessageEvent) => {
      let msg: {
        type?: string
        payload?: {
          updateB64?: string
          update?: string
          target?: string
          href?: string
          reqId?: number
          hash?: string
          dataUrl?: string | null
          x?: number
          y?: number
          pos?: number
          hasSize?: boolean
          name?: string
          mime?: string
          base64?: string
          width?: number
          height?: number
          error?: string
          count?: number
          index?: number
          dir?: string
          title?: string
        }
      }
      try {
        msg = JSON.parse(event.nativeEvent.data)
      } catch {
        return
      }
      if (!msg || typeof msg !== 'object') return
      if (msg.type === 'ready') {
        setWebReady(true)
      } else if (msg.type === 'findResult') {
        const { count, index } = msg.payload ?? {}
        if (typeof count === 'number' && typeof index === 'number') setFindResult({ count, index })
      } else if (msg.type === 'scrollDir' && mode === 'reading') {
        const dir = msg.payload?.dir
        if (dir === 'down' || dir === 'up') setReadingBarVisible(dir === 'up')
      } else if (msg.type === 'readingTap' && mode === 'reading') {
        setReadingBarVisible(true)
      } else if (msg.type === 'noteTitleInput' && writable && typeof msg.payload?.title === 'string') {
        onTitleChange(msg.payload.title)
      } else if (msg.type === 'noteTitleBlur') {
        void flushTitle()
      } else if (msg.type === 'noteTitleFocused') {
        focusedNewRef.current = true
      } else if (msg.type === 'reloadReady') {
        reloadReadyRef.current?.()
        reloadReadyRef.current = null
      } else if (msg.type === 'context' && msg.payload && typeof msg.payload === 'object') {
        const p = msg.payload as Record<string, unknown>
        const list = p.list === 'bullet' || p.list === 'ordered' || p.list === 'task' ? p.list : null
        const heading = typeof p.heading === 'number' && p.heading >= 0 && p.heading <= 6 ? p.heading : 0
        setContext({
          hasSelection: p.hasSelection === true,
          list,
          listDepth: typeof p.listDepth === 'number' ? p.listDepth : 0,
          heading: heading as 0 | 1 | 2 | 3 | 4 | 5 | 6,
          inCode: p.inCode === true,
          canUndo: p.canUndo === true,
          canRedo: p.canRedo === true
        })
      } else if (msg.type === 'localUpdate' && typeof msg.payload?.updateB64 === 'string') {
        pendingUpdatesRef.current.push(msg.payload.updateB64)
        bodyDirtyRef.current = true
        applyError(null)
        void sendPending()
      } else if (msg.type === 'flushed') {
        const waiters = [...flushAckWaitersRef.current]
        flushAckWaitersRef.current.clear()
        for (const w of waiters) w()
      } else if (msg.type === 'openWikilink' && typeof msg.payload?.target === 'string') {
        void openWikilink(msg.payload.target)
      } else if (msg.type === 'openLink' && typeof msg.payload?.href === 'string') {
        openLink(msg.payload.href)
      } else if (
        msg.type === 'resolveAttachment' &&
        typeof msg.payload?.reqId === 'number' &&
        typeof msg.payload?.hash === 'string'
      ) {
        const reqId = msg.payload.reqId
        call<{ mime: string; data: string }>(
          'attachment.get',
          { spaceId, hash: msg.payload.hash },
          { timeoutMs: 60000 }
        ).then(
          (a) => {
            postToWebRef.current('attachmentData', {
              reqId,
              dataUrl: a.mime.startsWith('image/') ? `data:${a.mime};base64,${a.data}` : null
            })
          },
          () => {
            postToWebRef.current('attachmentData', { reqId, dataUrl: null })
          }
        )
      } else if (msg.type === 'attachmentData' && typeof msg.payload?.reqId === 'number') {
        // Host→editor replies are handled by the WebView shell; this screen is not the requester.
      } else if (msg.type === 'openImage' && typeof msg.payload?.hash === 'string') {
        const hash = msg.payload.hash
        void proposeLeave(() => nav.push('imageViewer', { spaceId, hash }), true)
      } else if (msg.type === 'imageMenu' && typeof msg.payload?.hash === 'string') {
        showImageMenu(msg.payload.hash, {
          pos: typeof msg.payload.pos === 'number' ? msg.payload.pos : undefined,
          hasSize: msg.payload.hasSize === true
        })
      } else if (msg.type === 'presence' && typeof msg.payload?.update === 'string') {
        void call('presence.publish', { spaceId, noteId, update: msg.payload.update }).catch(() => {})
      } else if (
        msg.type === 'insertImage' &&
        typeof msg.payload?.reqId === 'number' &&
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
      sendPending,
      openWikilink,
      openLink,
      showImageMenu,
      spaceId,
      noteId,
      nav,
      proposeLeave,
      mode,
      writable,
      onTitleChange,
      flushTitle
    ]
  )

  // Open the note in the editor once both the WebView and the note are ready.
  useEffect(() => {
    if (!webReady || note === null || openedRef.current) return
    openedRef.current = true
    const n = noteRef.current ?? note
    if (n.ydoc) {
      // Build the editor's Y.Doc from the backend's Yjs state so local edits
      // merge with the stored history instead of duplicating the text.
      postToWeb('open', { stateB64: n.ydoc, pendingUpdates: reloadPendingRef.current })
    } else {
      postToWeb('open', { textB64: b4a.toString(b4a.from(n.body, 'utf8'), 'base64') })
    }
    for (const u of queuedRemoteRef.current) postToWeb('applyRemote', { updateB64: u })
    queuedRemoteRef.current = []
    reloadPendingRef.current = []
    reloadingRef.current = false
    void sendPending()
  }, [webReady, note, postToWeb, sendPending])

  const reloadNote = useCallback(async () => {
    if (reloadingRef.current) {
      reloadAgainRef.current = true
      return
    }
    reloadingRef.current = true
    // Preserve edits even if their journal acknowledgements arrive during reload.
    const retained = [...pendingUpdatesRef.current]
    if (inflightUpdateRef.current) retained.push(inflightUpdateRef.current)
    try {
      if (openedRef.current) {
        await new Promise<void>((resolve) => {
          reloadReadyRef.current = resolve
          postToWebRef.current('command', { name: 'prepareReload' })
        })
      }
      if (!mountedRef.current) return
      let n: Note
      do {
        reloadAgainRef.current = false
        const diff = await call<{ update: string }>('notes.diff', { spaceId, noteId, stateVector: 'AA==' })
        n = { ...(noteRef.current ?? (await call<Note>('notes.get', { spaceId, noteId }))), ydoc: diff.update }
        if (!mountedRef.current) return
      } while (reloadAgainRef.current)
      // A keyed remount creates a fresh Y.Doc, removing rejected live state.
      reloadPendingRef.current = [...new Set([...retained, ...pendingUpdatesRef.current])]
      queuedRemoteRef.current = []
      noteRef.current = n
      openedRef.current = false
      setWebReady(false)
      setNote(n)
      setWebVersion((version) => version + 1)
    } catch (e) {
      if (!mountedRef.current) return
      reloadingRef.current = false
      postToWebRef.current('command', { name: `readonly:${!writable}` })
      applyError(userMessage(e))
      void sendPending()
    }
  }, [spaceId, noteId, writable, applyError, sendPending])

  useEffect(() => {
    if (webReady && openedRef.current && reloadAgainRef.current && !reloadingRef.current) void reloadNote()
  }, [webReady, reloadNote])

  const onReload = useCallback(
    (data: unknown) => {
      const d = data as { spaceId?: string; noteIds?: string[] } | undefined
      if (d?.spaceId !== spaceId || (d.noteIds && !d.noteIds.includes(noteId))) return
      void reloadNote()
    },
    [spaceId, noteId, reloadNote]
  )
  useBackendEvent('note.reload', onReload)

  // If the user opened this note from a heading link in the info panel, jump
  // to that line once the editor is ready. The jump fires only the first
  // time this (spaceId, noteId, scrollTo) is shown in this app run: the
  // editor unmounts under pushed screens (App.tsx renders only the top
  // route) and a remount must not yank the user back to that line.
  const scrollToLine = typeof params.scrollTo === 'number' ? params.scrollTo : null
  useEffect(() => {
    if (!openedRef.current || scrollToLine === null) return
    if (!markScrollApplied(`${spaceId}:${noteId}:${scrollToLine}`)) return
    postToWeb('command', { name: 'scrollToLine', arg: String(scrollToLine) })
  }, [webReady, scrollToLine, spaceId, noteId, postToWeb])

  const onRemoteUpdate = useCallback(
    (data: unknown) => {
      const d = data as { spaceId?: string; noteId?: string; update?: string } | undefined
      if (!d || d.spaceId !== spaceId || d.noteId !== noteId || typeof d.update !== 'string' || reloadingRef.current)
        return
      if (!openedRef.current) queuedRemoteRef.current.push(d.update)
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

  const editable = note !== null && writable
  useEffect(() => {
    if (!webReady) return
    postToWeb('command', { name: `readonly:${editable ? 'false' : 'true'}` })
  }, [webReady, editable, postToWeb])

  // Send the editing/reading mode to the WebView whenever it changes.
  useEffect(() => {
    if (!webReady) return
    postToWeb('command', { name: `mode:${mode}` })
  }, [webReady, mode, postToWeb])

  // Remember the mode per note for the next mount of this editor.
  useEffect(() => {
    setEditorMode(spaceId, noteId, mode)
  }, [spaceId, noteId, mode])

  const toggleMode = useCallback(() => {
    hideKeyboard()
    setReadingBarVisible(true)
    setMode((m) => (m === 'reading' ? 'live' : 'reading'))
  }, [hideKeyboard])

  useEffect(() => {
    if (webReady) postToWeb('typography', { font, sizeSp, lineHeight, marginsDp, typewriter, focus })
  }, [webReady, postToWeb, font, sizeSp, lineHeight, marginsDp, typewriter, focus])

  useEffect(() => {
    if (webReady && findQuery !== null) postToWeb('find', { query: findQuery, direction: 'none' })
  }, [webReady, findQuery, postToWeb])

  const closeFind = useCallback(() => {
    setFindQuery(null)
    setFindResult({ count: 0, index: 0 })
    setReadingBarVisible(true)
    Keyboard.dismiss()
    postToWeb('findClose')
  }, [postToWeb])

  useEffect(() => {
    const show = Keyboard.addListener('keyboardDidShow', (e) => {
      setKeyboardUp(true)
      setPlusOpen(false)
      if (e.endCoordinates?.height) lastKeyboardHeightRef.current = e.endCoordinates.height
    })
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
    // The keyboard, accessory and insert panel already reduce the WebView's visible height.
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
    postToWebRef.current('command', { name: 'setSpellCheck', arg: spellCheck === true ? 'true' : 'false' })
  }, [webReady, spellCheck])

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
      const all = await call<NoteSummary[]>('notes.list', { spaceId })
      const seen = new Set<string>()
      const titles: string[] = []
      for (const n of all) {
        const name = (n.name || '').trim()
        if (n.deleted || name === '' || seen.has(name.toLowerCase())) continue
        seen.add(name.toLowerCase())
        titles.push(name)
      }
      titles.sort((a, b) => a.localeCompare(b))
      postToWebRef.current('noteTitles', { titles })
    } catch {
      // autocomplete just stays as it was
    }
  }, [spaceId])

  useEffect(() => {
    if (webReady) void sendTitles()
  }, [webReady, sendTitles])

  const titlesTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const onSpaceChanged = useCallback(
    (data: unknown) => {
      const changedSpaceId = (data as { spaceId?: string } | undefined)?.spaceId
      if (changedSpaceId !== spaceId) return
      if (titlesTimer.current !== null) clearTimeout(titlesTimer.current)
      titlesTimer.current = setTimeout(() => {
        void sendTitles()
        void refreshFolders()
        void refreshSync()
      }, TITLES_DEBOUNCE_MS)
      postToWebRef.current('attachmentsChanged', {})
    },
    [spaceId, sendTitles, refreshFolders, refreshSync]
  )
  useBackendEvent('space.changed', onSpaceChanged)
  useEffect(
    () => () => {
      if (titlesTimer.current !== null) clearTimeout(titlesTimer.current)
    },
    []
  )

  const goBack = useCallback(() => {
    void proposeLeave(() => nav.pop())
  }, [nav, proposeLeave])

  const retrySave = useCallback(() => {
    void flush()
  }, [flush])

  const togglePin = useCallback(async () => {
    const current = noteRef.current
    if (!writable || current === null) return
    const pinned = !current.pinned
    try {
      await call('notes.pin', { spaceId, noteId, pinned })
      const updated = { ...(noteRef.current ?? current), pinned }
      noteRef.current = updated
      if (mountedRef.current) setNote(updated)
    } catch (e) {
      Alert.alert('Couldn\u2019t update pin', userMessage(e))
    }
  }, [writable, spaceId, noteId])

  const duplicateNote = useCallback(async () => {
    if (note === null) return
    try {
      await flush()
      const latest = await call<Note>('notes.get', { spaceId, noteId })
      await call('notes.createText', {
        spaceId,
        folderId: latest.folderId,
        name: `${latest.name} copy`,
        text: latest.body
      })
      Alert.alert('Duplicated', 'A copy was created in the same folder.')
    } catch (e) {
      Alert.alert('Couldn’t duplicate note', userMessage(e))
    }
  }, [note, flush, spaceId, noteId])

  // Open the "About this note" sheet: drop the keyboard and push pending edits
  // to the backend first so the sheet (outline, word count, history) is current.
  const openSheet = useCallback(() => {
    Keyboard.dismiss()
    setMenuOpen(false)
    void flush()
    setSheetOpen(true)
  }, [flush])

  const closeSheet = useCallback(() => {
    setSheetOpen(false)
  }, [])
  const afterSheetDelete = useCallback(() => {
    nav.pop()
  }, [nav])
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

  useEffect(() => {
    if (!webReady || !note) return
    const state = {
      mode,
      editable,
      spellCheck,
      marginsDp,
      title: titleRef.current,
      focusTitle:
        !focusBody && !focusedNewRef.current && scrollToLine === null && note.name === 'Untitled' && note.body === ''
    }
    webRef.current?.injectJavaScript(
      '(function () {' + DOCUMENT_TITLE_SCRIPT + 'window.__pnDocumentTitle(' + JSON.stringify(state) + ');})();true;'
    )
    if (focusBody && !focusedNewRef.current && editable && mode === 'live' && note.body === '') {
      focusedNewRef.current = true
      postToWeb('focus')
    }
  }, [webReady, note, mode, editable, spellCheck, marginsDp, scrollToLine, focusBody, postToWeb])

  const focusTitle = useCallback(() => {
    webRef.current?.injectJavaScript('window.__pnFocusNoteTitle?.();true;')
  }, [])

  const moveNote = useCallback(
    async (folderId: string) => {
      setMoveOpen(false)
      if (!writable || noteRef.current === null || noteRef.current.folderId === folderId) return
      try {
        await call('notes.move', { spaceId, noteId, folderId })
        const updated = { ...noteRef.current, folderId }
        noteRef.current = updated
        setNote(updated)
      } catch (e) {
        Alert.alert('Couldn’t move note', userMessage(e))
      }
    },
    [writable, spaceId, noteId]
  )

  const deleteNote = useCallback(() => {
    if (!writable) return
    confirmDeleteNote(
      titleRef.current || 'Untitled',
      () => {
        void proposeLeave(async () => {
          try {
            await call('notes.delete', { spaceId, noteId })
            await nav.pop()
          } catch (e) {
            leavingAfterSaveRef.current = false
            Alert.alert('Couldn’t delete note', userMessage(e))
          }
        })
      },
      true
    )
  }, [writable, spaceId, noteId, nav, proposeLeave])

  const shareNote = useCallback(
    async (exportMarkdown: boolean) => {
      try {
        await flush()
        if (errRef.current !== null) return
        const latest = await call<Note>('notes.get', { spaceId, noteId })
        const content = [latest.name, latest.body].join('\n\n')
        if (!exportMarkdown) {
          await Share.share({ message: content, title: latest.name })
          return
        }
        const file = new File(Paths.cache, 'export-' + noteId.slice(0, 8) + '.md')
        if (!file.exists) file.create()
        await file.write(content)
        await Sharing.shareAsync(file.uri, { mimeType: 'text/markdown', dialogTitle: latest.name })
      } catch (e) {
        Alert.alert(exportMarkdown ? 'Couldn’t export note' : 'Couldn’t share note', userMessage(e))
      }
    },
    [flush, spaceId, noteId]
  )

  const layer = editorChromeLayer({ sheetOpen, menuOpen: menuOpen || moveOpen })
  const onHardwareBack = useCallback(() => {
    if (layer === 'sheet' || typographyOpen) return false
    if (moveOpen) setMoveOpen(false)
    else if (layer === 'menu') setMenuOpen(false)
    else if (findQuery !== null) closeFind()
    else if (plusOpen) setPlusOpen(false)
    else goBack()
    return true
  }, [layer, typographyOpen, moveOpen, findQuery, closeFind, plusOpen, goBack])
  useBackHandler(onHardwareBack)

  const runMenuAction = (action: () => void) => () => {
    setMenuOpen(false)
    action()
  }

  const folderNames = useMemo(() => new Map(folders.map((folder) => [folder.folderId, folder])), [folders])
  const breadcrumb = [space?.name, folderPath(folderNames, note?.folderId)].filter(Boolean).join(' › ')
  const reading = mode === 'reading'
  const failed = status === 'error'
  const receiptLabel =
    status === 'clean'
      ? onlyOnThisDevice
        ? 'Only on this device'
        : 'Saved here'
      : status === 'dirty'
        ? saveLabels.editing
        : status === 'saving'
          ? saveLabels.saving
          : 'Save failed · Retry'
  const receiptColor = failed ? theme.colors.danger : theme.colors.textMuted
  const ReceiptIcon = failed ? CircleAlert : status === 'clean' ? Check : null
  const actionTile = [styles.actionTile, { backgroundColor: theme.colors.paper2 }]
  const openFind = () => setFindQuery('')
  const findMatch = (direction: 'next' | 'prev') => {
    if (findQuery !== null) postToWeb('find', { query: findQuery, direction })
  }
  const chooseInsert = (id: PlusItemId) => {
    recordRecent(id)
    const item = INSERT_TOOLS[id]
    if (id === 'photo') void onPickPhoto()
    else if (id === 'camera') void onCamera()
    else if (id === 'file') void onPickFile()
    else if (id === 'pasteImage') void onPasteImage()
    else if (item.command) sendCommand(item.command, item.arg)
  }
  const chooseKeyboardTool = (id: BarItemId) => {
    if (id === 'plus') togglePlus()
    else if (id === 'photo') void onPickPhoto()
    else if (id === 'hide') hideKeyboard()
    else {
      const command = KEYBOARD_TOOLS[id].command
      if (command) sendCommand(command)
    }
  }
  const redo = () => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {})
    sendCommand('redo')
    if (Platform.OS === 'android') ToastAndroid.show('Redo', ToastAndroid.SHORT)
  }

  return (
    <SafeAreaView edges={['top', 'left', 'right']} style={[styles.container, { backgroundColor: theme.colors.paper }]}>
      <KeyboardAvoidingView
        style={[styles.container, { paddingBottom: keyboardUp ? 0 : insets.bottom }]}
        behavior="padding"
        importantForAccessibility={menuOpen || moveOpen ? 'no-hide-descendants' : 'auto'}
        accessibilityElementsHidden={menuOpen || moveOpen}
      >
        {findQuery !== null ? (
          <View style={[styles.header, { borderBottomColor: theme.colors.border }]}>
            <ChromeButton label="Close find" icon={ArrowLeft} onPress={closeFind} />
            <TextInput
              style={[styles.findInput, { color: theme.colors.text, borderColor: theme.colors.borderStrong }]}
              accessibilityRole="search"
              accessibilityLabel="Find in note"
              placeholder="Find in note"
              placeholderTextColor={theme.colors.textMuted}
              value={findQuery}
              onChangeText={(query) => {
                setFindResult({ count: 0, index: 0 })
                setFindQuery(query)
              }}
              onSubmitEditing={() => findMatch('next')}
              submitBehavior="submit"
              autoFocus
              autoCapitalize="none"
              autoCorrect={false}
              returnKeyType="search"
            />
            <Text accessibilityLiveRegion="polite" style={[styles.matchCount, { color: theme.colors.textMuted }]}>
              {findQuery !== '' ? (findResult.count > 0 ? findResult.index + ' of ' + findResult.count : '0 of 0') : ''}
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
        ) : (
          <View style={[styles.header, { borderBottomColor: theme.colors.border }]}>
            <ChromeButton label="Back" icon={ArrowLeft} onPress={goBack} />
            <View style={styles.identity}>
              <Text style={[styles.breadcrumb, { color: theme.colors.text }]} numberOfLines={1} ellipsizeMode="head">
                {breadcrumb}
              </Text>
              {note !== null &&
                (failed ? (
                  <Pressable
                    style={[styles.receipt, styles.retryReceipt]}
                    onPress={retrySave}
                    accessibilityRole="button"
                    accessibilityLabel="Save failed. Retry saving"
                  >
                    <CircleAlert size={16} strokeWidth={ICON_STROKE} color={receiptColor} />
                    <Text style={[styles.receiptText, { color: receiptColor }]}>{receiptLabel}</Text>
                  </Pressable>
                ) : (
                  <View style={styles.receipt}>
                    {ReceiptIcon && <ReceiptIcon size={16} strokeWidth={ICON_STROKE} color={theme.colors.success} />}
                    <Text
                      accessibilityLiveRegion="polite"
                      style={[styles.receiptText, { color: receiptColor }]}
                      numberOfLines={1}
                    >
                      {receiptLabel}
                    </Text>
                  </View>
                ))}
            </View>
            {!reading && <ChromeButton label="Read" icon={BookOpen} onPress={toggleMode} disabled={note === null} />}
            <ChromeButton label="Typography" glyph="Aa" onPress={openTypography} disabled={note === null} />
            <ChromeButton
              label="More note actions"
              icon={MoreVertical}
              onPress={openMenu}
              disabled={note === null}
              expanded={menuOpen}
            />
          </View>
        )}

        {note === null ? (
          <View style={styles.missing}>
            {missing ? (
              <>
                <Text style={[styles.missingText, { color: theme.colors.textMuted }]}>
                  This note is no longer available.
                </Text>
                <Pressable
                  style={[styles.missingButton, { borderColor: theme.colors.borderStrong }]}
                  onPress={() => void nav.pop()}
                  accessibilityRole="button"
                  accessibilityLabel="Go back"
                >
                  <Text style={[styles.missingText, { color: theme.colors.text }]}>Go back</Text>
                </Pressable>
              </>
            ) : (
              <ActivityIndicator size="large" color={theme.colors.accent} accessibilityLabel="Loading note" />
            )}
          </View>
        ) : (
          <>
            {!writable && (
              <View style={[styles.banner, { backgroundColor: theme.colors.warningSoft }]}>
                <Text style={[styles.bannerText, { color: theme.colors.text }]}>
                  This space is read-only on this device.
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

            <WebView
              key={webVersion}
              ref={webRef}
              style={[styles.container, { backgroundColor: theme.colors.paper }]}
              source={EDITOR_SOURCE}
              originWhitelist={['*']}
              javaScriptEnabled
              domStorageEnabled={false}
              onMessage={onWebMessage}
              keyboardDisplayRequiresUserAction={false}
              hideKeyboardAccessoryView
              automaticallyAdjustContentInsets={false}
              overScrollMode="never"
              setBuiltInZoomControls={false}
              scalesPageToFit={false}
              textZoom={Math.round(windowSize.fontScale * 100)}
            />

            {writable && !reading && (keyboardUp || plusOpen) && (
              <ScrollView
                horizontal
                keyboardShouldPersistTaps="always"
                showsHorizontalScrollIndicator={false}
                style={[styles.accessory, { borderColor: theme.colors.borderStrong }]}
                contentContainerStyle={styles.accessoryCells}
              >
                {barFor(context).map((id) => (
                  <ChromeButton
                    key={id}
                    label={KEYBOARD_TOOLS[id].label}
                    icon={KEYBOARD_TOOLS[id].icon}
                    iconSize={22}
                    onPress={() => chooseKeyboardTool(id)}
                    onLongPress={id === 'undo' && context.canRedo ? redo : undefined}
                    disabled={id === 'undo' && !context.canUndo && !context.canRedo}
                    active={id === 'plus' && plusOpen}
                    style={styles.accessoryButton}
                  />
                ))}
              </ScrollView>
            )}

            {writable && !reading && plusOpen && !keyboardUp && (
              <ScrollView
                style={[
                  styles.insertPanel,
                  { height: lastKeyboardHeightRef.current, backgroundColor: theme.colors.paper2 }
                ]}
                keyboardShouldPersistTaps="always"
              >
                {recents.length > 0 && (
                  <ScrollView
                    horizontal
                    showsHorizontalScrollIndicator={false}
                    keyboardShouldPersistTaps="always"
                    contentContainerStyle={[styles.recents, { borderBottomColor: theme.colors.border }]}
                  >
                    <Text style={[styles.receiptText, { color: theme.colors.textMuted }]}>Recent</Text>
                    {recents.map((id) => (
                      <Pressable
                        key={id}
                        style={styles.recentButton}
                        onPress={() => chooseInsert(id)}
                        accessibilityRole="button"
                        accessibilityLabel={INSERT_TOOLS[id].label}
                      >
                        <Text
                          style={[
                            styles.recentLabel,
                            { color: theme.colors.text, borderColor: theme.colors.borderStrong }
                          ]}
                        >
                          {INSERT_TOOLS[id].label}
                        </Text>
                      </Pressable>
                    ))}
                  </ScrollView>
                )}
                <View style={styles.insertGrid}>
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
              </ScrollView>
            )}

            {reading && readingBarVisible && findQuery === null && !keyboardUp && (
              <View style={[styles.readingBar, { borderTopColor: theme.colors.border }]}>
                <ChromeButton
                  label="Library"
                  icon={LibraryBig}
                  showLabel
                  style={styles.readingButton}
                  onPress={() => void nav.reset('home', { openLibrary: true })}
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
                  onPress={toggleMode}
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

      {menuOpen && note !== null && (
        <ActionSheet title={title || 'Untitled'} bottomInset={insets.bottom} onClose={() => setMenuOpen(false)}>
          <View style={styles.actionTrio}>
            {writable && (
              <>
                <ChromeButton
                  label="Move"
                  icon={FolderInput}
                  iconSize={24}
                  showLabel
                  style={actionTile}
                  onPress={runMenuAction(() => setMoveOpen(true))}
                />
                <ChromeButton
                  label={note.pinned ? 'Unpin' : 'Pin'}
                  icon={Pin}
                  iconSize={24}
                  showLabel
                  style={actionTile}
                  onPress={runMenuAction(() => void togglePin())}
                />
              </>
            )}
            <ChromeButton
              label="Share a copy"
              icon={Share2}
              iconSize={24}
              showLabel
              style={actionTile}
              onPress={runMenuAction(() => void shareNote(false))}
            />
          </View>
          <MenuItem
            icon={History}
            label="Version history"
            onPress={runMenuAction(() => {
              void proposeLeave(() => nav.push('history', { spaceId, noteId }), true)
            })}
          />
          <MenuItem icon={Info} label="Note info" onPress={openSheet} />
          {writable && (
            <>
              <MenuItem icon={SquarePen} label="Rename" onPress={runMenuAction(focusTitle)} />
              <MenuItem icon={Copy} label="Duplicate" onPress={runMenuAction(() => void duplicateNote())} />
            </>
          )}
          <MenuItem icon={FileDown} label="Export Markdown" onPress={runMenuAction(() => void shareNote(true))} />
          {writable && <MenuItem icon={Trash2} label="Delete" onPress={runMenuAction(deleteNote)} danger />}
        </ActionSheet>
      )}
      {moveOpen && note !== null && (
        <ActionSheet title="Move note" bottomInset={insets.bottom} onClose={() => setMoveOpen(false)}>
          {folders
            .filter((folder) => folder.folderId !== note.folderId)
            .map((folder) => (
              <MenuItem
                key={folder.folderId}
                label={folderPath(folderNames, folder.folderId)}
                icon={FolderInput}
                onPress={() => void moveNote(folder.folderId)}
              />
            ))}
          {!folders.some((folder) => folder.folderId !== note.folderId) && (
            <Text style={[styles.emptyFolders, { color: theme.colors.textMuted }]}>No other folders.</Text>
          )}
        </ActionSheet>
      )}
      {sheetOpen && (
        <NoteSheet
          open={sheetOpen}
          spaceId={spaceId}
          noteId={noteId}
          onClose={closeSheet}
          onAfterDelete={afterSheetDelete}
          onJumpToLine={jumpToLine}
        />
      )}
      <TypographySheet open={typographyOpen} onClose={closeTypography} />
    </SafeAreaView>
  )
}

type EditorIcon = typeof ArrowLeft
type Tool = { label: string; icon: EditorIcon; command?: string; arg?: string }

const KEYBOARD_TOOLS: Record<BarItemId, Tool> = {
  plus: { label: 'More options', icon: Plus },
  checklist: { label: 'Checklist', icon: ListChecks, command: 'checklist' },
  bullet: { label: 'Bullet list', icon: List, command: 'list' },
  heading: { label: 'Heading', icon: Heading, command: 'heading' },
  photo: { label: 'Photo or file', icon: Image },
  undo: { label: 'Undo (long-press for redo)', icon: Undo2, command: 'undo' },
  hide: { label: 'Hide keyboard', icon: KeyboardOff },
  outdent: { label: 'Outdent', icon: Outdent, command: 'outdent' },
  indent: { label: 'Indent', icon: Indent, command: 'indent' },
  numbered: { label: 'Numbered list', icon: ListOrdered, command: 'numbered' },
  bold: { label: 'Bold', icon: Bold, command: 'bold' },
  italic: { label: 'Italic', icon: Italic, command: 'italic' },
  highlight: { label: 'Highlight', icon: Highlighter, command: 'highlight' },
  link: { label: 'Link', icon: Link, command: 'link' },
  strike: { label: 'Strike', icon: Strikethrough, command: 'strike' }
}

const INSERT_TOOLS: Record<PlusItemId, Tool> = {
  h1: { label: 'Heading 1', icon: Heading1, command: 'heading', arg: '1' },
  h2: { label: 'Heading 2', icon: Heading2, command: 'heading', arg: '2' },
  h3: { label: 'Heading 3', icon: Heading3, command: 'heading', arg: '3' },
  numbered: KEYBOARD_TOOLS.numbered,
  quote: { label: 'Quote', icon: Quote, command: 'quote' },
  table: { label: 'Table', icon: Table, command: 'table' },
  divider: { label: 'Divider', icon: Minus, command: 'divider' },
  codeblock: { label: 'Code block', icon: SquareCode, command: 'codeblock' },
  callout: { label: 'Callout', icon: MessageSquareText, command: 'callout' },
  date: { label: 'Today', icon: CalendarDays, command: 'date' },
  linkNote: { label: 'Link note', icon: FileSymlink, command: 'linkNote' },
  photo: { label: 'Photo', icon: Image },
  camera: { label: 'Camera', icon: Camera },
  file: { label: 'File', icon: Paperclip },
  pasteImage: { label: 'Paste image', icon: ClipboardPaste }
}
const INSERT_ITEM_IDS = Object.keys(INSERT_TOOLS) as PlusItemId[]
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
  disabled?: boolean
  iconSize?: number
  style?: StyleProp<ViewStyle>
}) {
  const theme = useTheme()
  const color = disabled ? theme.colors.textHint : accent ? theme.colors.accent : theme.colors.text
  return (
    <Pressable
      style={({ pressed }) => [styles.button, style, (pressed || active) && { backgroundColor: theme.colors.selected }]}
      onPress={onPress}
      onLongPress={onLongPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled, expanded: expanded ?? active }}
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

function ActionSheet({
  title,
  onClose,
  bottomInset,
  children
}: {
  title: string
  onClose: () => void
  bottomInset: number
  children: React.ReactNode
}) {
  const theme = useTheme()
  return (
    <View style={styles.menuLayer} accessibilityViewIsModal>
      <Pressable
        style={[StyleSheet.absoluteFill, { backgroundColor: theme.colors.scrim }]}
        accessibilityRole="button"
        accessibilityLabel="Close menu"
        onPress={onClose}
      />
      <View style={[styles.menu, { backgroundColor: theme.colors.paper, paddingBottom: bottomInset }]}>
        <View style={[styles.handle, { backgroundColor: theme.colors.borderStrong }]} />
        <View style={[styles.menuHeader, { borderBottomColor: theme.colors.border }]}>
          <Text style={[styles.menuTitle, { color: theme.colors.text }]} accessibilityRole="header">
            {title}
          </Text>
          <ChromeButton label="Close" icon={X} onPress={onClose} />
        </View>
        <ScrollView style={styles.actionScroll} keyboardShouldPersistTaps="handled">
          {children}
        </ScrollView>
      </View>
    </View>
  )
}

function MenuItem({
  label,
  icon: Icon,
  onPress,
  danger
}: {
  label: string
  icon: EditorIcon
  onPress: () => void
  danger?: boolean
}) {
  const theme = useTheme()
  return (
    <Pressable
      style={({ pressed }) => [
        styles.menuItem,
        danger && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.colors.border },
        pressed && { backgroundColor: theme.colors.selected }
      ]}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
    >
      <Icon size={20} strokeWidth={ICON_STROKE} color={danger ? theme.colors.danger : theme.colors.textMuted} />
      <Text style={[styles.menuItemText, { color: danger ? theme.colors.danger : theme.colors.text }]}>{label}</Text>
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
  receipt: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  receiptText: { fontSize: textSize.small, lineHeight: 16, flexShrink: 1 },
  retryReceipt: { minHeight: spacing.xxxl },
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
  missingText: { fontSize: textSize.body, textAlign: 'center' },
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
  accessoryButton: { flexGrow: 1, borderRadius: corner.control },
  insertPanel: { flexGrow: 0, maxHeight: '55%' },
  recents: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: TOOLBAR_HEIGHT,
    borderBottomWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: spacing.md,
    gap: spacing.sm
  },
  recentButton: { minHeight: spacing.xxxl, minWidth: spacing.xxxl, justifyContent: 'center' },
  recentLabel: {
    fontSize: textSize.ui,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
    borderRadius: corner.control,
    borderWidth: StyleSheet.hairlineWidth
  },
  insertGrid: { flexDirection: 'row', flexWrap: 'wrap' },
  insertCell: { width: '25%', minHeight: 64, gap: spacing.xs, padding: spacing.xs },
  menuLayer: { ...StyleSheet.absoluteFill, justifyContent: 'flex-end', zIndex: 40, elevation: 40 },
  menu: {
    maxHeight: '90%',
    overflow: 'hidden',
    borderTopLeftRadius: corner.dialog,
    borderTopRightRadius: corner.dialog
  },
  handle: {
    alignSelf: 'center',
    width: spacing.xxl,
    height: spacing.xs,
    borderRadius: corner.pill,
    marginTop: spacing.sm
  },
  menuHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: BAR_HEIGHT,
    paddingLeft: spacing.lg,
    borderBottomWidth: StyleSheet.hairlineWidth
  },
  menuTitle: { flex: 1, fontSize: textSize.title, fontWeight: textWeight.semibold },
  actionScroll: { flexGrow: 0 },
  actionTrio: { flexDirection: 'row', padding: spacing.md, gap: spacing.sm },
  actionTile: { flex: 1, minHeight: 64, borderRadius: corner.control, padding: spacing.xs, gap: spacing.xs },
  menuItem: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: spacing.xxxl,
    paddingHorizontal: spacing.lg,
    gap: spacing.md
  },
  menuItemText: { fontSize: textSize.body, flexShrink: 1 },
  emptyFolders: { fontSize: textSize.ui, padding: spacing.lg }
})
