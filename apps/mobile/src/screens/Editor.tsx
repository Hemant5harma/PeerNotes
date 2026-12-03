import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ActivityIndicator,
  Alert,
  Dimensions,
  Keyboard,
  KeyboardAvoidingView,
  Linking,
  Platform,
  StatusBar,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
  useWindowDimensions
} from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import * as Clipboard from 'expo-clipboard'
import * as LegacyFileSystem from 'expo-file-system/legacy'
import * as Sharing from 'expo-sharing'

import { WebView } from 'react-native-webview'
import type { WebViewMessageEvent } from 'react-native-webview'
import { File, Paths } from 'expo-file-system'
import * as b4a from 'b4a'
import * as ImagePicker from 'expo-image-picker'
import * as DocumentPicker from 'expo-document-picker'
import { Info, MoreVertical, Pencil, BookOpen } from 'lucide-react-native'

import { call } from '../api'
import { insertImageFromClipboard } from '../editor/pasteImage'
import { KeyboardBar } from '../editor/KeyboardBar'
import { PlusPanel, PLUS_ITEM_IDS, type PlusItemId } from '../editor/PlusPanel'
import { NoteSheet } from '../components/NoteSheet'
import { barFor, type EditorContext } from '@peernotes/shared/format-toolbar'
import editorHtml from '../generated/editorHtml'
import { useBackendEvent } from '../hooks/useBackendEvent'
import { registerFlush } from '../lifecycle'
import { saveLabels, userMessage } from '../labels'
import { useBackHandler, useBeforePop, useNav } from '../nav'
import { editorChromeLayer } from '../sheetState'
import { getEditorMode, markScrollApplied, setEditorMode } from '../screenMemory'
import { useSetting } from '../settings'
import { useAccountStatus } from '../account'
import { formatTime } from '../format'
import { useTheme } from '../theme'
import type { Folder, Note, NoteSummary, Space } from '../types'

import { radii as corner, space as spacing, type as textSize, weight as textWeight } from '../theme/tokens'
type EditorProps = Record<string, unknown>

type EditorParams = {
  spaceId?: string
  noteId?: string
  scrollTo?: number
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
// Breathing room the editor keeps around the caret when it scrolls.
const INSET_TOP = 8
const INSET_BOTTOM = 16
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

function imageExtension(mime: string): string {
  return IMAGE_EXTENSIONS[mime] ?? 'img'
}

// v2 editor: the body is the shared CodeMirror editor in a WebView, bound to
// the note's Yjs document. The WebView emits incremental Yjs updates, batched
// for 50 ms and sent via notes.update; remote updates arrive as
// `note.remoteUpdate` events and are forwarded into the WebView. The title
// renames on blur; everything flushes on back/unmount (and on app background
// through registerFlush — see src/lifecycle.ts).
export default function Editor(_props: EditorProps) {
  const nav = useNav()
  const theme = useTheme()
  const styles = useStyles()

  // Params are captured once at mount (see FolderNotes.tsx). The note is
  // always created before this screen is pushed, so noteId is present.
  const [params] = useState(() => (nav.current.params ?? {}) as EditorParams)
  const spaceId = params.spaceId ?? ''
  const noteId = params.noteId ?? ''

  const [note, setNote] = useState<Note | null>(null)
  const [missing, setMissing] = useState(false)
  const [writable, setWritable] = useState(false)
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
  const [keyboardHeight, setKeyboardHeight] = useState(0)
  const [webImages] = useSetting<boolean>('privacy.webImages', false)
  const [originalImages] = useSetting<boolean>('editor.originalImages', false)
  const [spellCheck] = useSetting<boolean>('editor.spellCheck', true)
  const [showCursors] = useSetting<boolean>('editor.showCursors', true)
  const { status: account } = useAccountStatus()
  const windowSize = useWindowDimensions()
  const [status, setStatus] = useState<SaveStatus>('clean')
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [plusOpen, setPlusOpen] = useState(false)
  const [sheetOpen, setSheetOpen] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [recents, setRecents] = useState<PlusItemId[]>([])
  const lastKeyboardHeightRef = useRef(260)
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
        if (!cancelled) setWritable(space?.writable ?? false)
      } catch {
        if (!cancelled) setWritable(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [spaceId])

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

  const proposeLeave = useCallback(async (navigate: () => unknown, keepsEditor = false): Promise<void> => {
    if (!(await confirmLeave())) return
    await navigate()
    if (!keepsEditor) return
    // A push (image viewer, history) unmounts this editor — App.tsx renders
    // only the top route — and it remounts when the user comes back. Clear the
    // flag so later edits are flushed again on the next leave / unmount.
    leavingAfterSaveRef.current = false
  }, [])

  const beforePop = useCallback(async (): Promise<boolean> => {
    if (leavingAfterSaveRef.current) return true
    return confirmLeave()
  }, [])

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
        (id): id is PlusItemId => typeof id === 'string' && PLUS_ITEM_IDS.includes(id as PlusItemId)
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

  // Close the + panel as soon as the keyboard reappears (user tapped the note).
  useEffect(() => {
    if (keyboardUp && plusOpen) setPlusOpen(false)
  }, [keyboardUp])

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
        }
      }
      try {
        msg = JSON.parse(event.nativeEvent.data)
      } catch {
        return
      }
      if (msg.type === 'ready') {
        setWebReady(true)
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
    [applyError, sendPending, openWikilink, openLink, showImageMenu, spaceId, noteId, nav, proposeLeave]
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
  }, [scrollToLine, spaceId, noteId, postToWeb])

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
    setMode((m) => (m === 'reading' ? 'live' : 'reading'))
  }, [])

  useEffect(() => {
    const show = Keyboard.addListener('keyboardDidShow', (e) => {
      setKeyboardUp(true)
      setKeyboardHeight(e.endCoordinates?.height ?? 0)
      if (e.endCoordinates?.height) lastKeyboardHeightRef.current = e.endCoordinates.height
    })
    const hide = Keyboard.addListener('keyboardDidHide', () => {
      setKeyboardUp(false)
      setKeyboardHeight(0)
    })
    return () => {
      show.remove()
      hide.remove()
    }
  }, [])

  // Keep the caret clear of the smart keyboard bar, the + panel, the keyboard
  // and the system navigation bar: the editor adds these as extra scroll margin.
  useEffect(() => {
    if (!webReady) return
    const panelHeight = Math.max(260, lastKeyboardHeightRef.current)
    let bottom = INSET_BOTTOM
    if (keyboardUp) {
      if (writable) bottom += TOOLBAR_HEIGHT
    } else if (plusOpen) {
      if (writable) bottom += TOOLBAR_HEIGHT + panelHeight
    } else if (Platform.OS === 'android') {
      // Android navigation bar: the part of the screen the window does not cover.
      const bar = Math.max(
        0,
        Math.min(64, Dimensions.get('screen').height - windowSize.height - (StatusBar.currentHeight ?? 0))
      )
      bottom += bar
    }
    postToWeb('insets', { top: INSET_TOP, bottom })
  }, [webReady, keyboardUp, keyboardHeight, plusOpen, writable, windowSize.height, postToWeb])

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

  // Spell checking / autocorrect on the editor content and the title field.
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
      }, TITLES_DEBOUNCE_MS)
      postToWebRef.current('attachmentsChanged', {})
    },
    [spaceId, sendTitles]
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
    if (note === null) return
    try {
      await call('notes.pin', { spaceId, noteId, pinned: !note.pinned })
      setNote({ ...note, pinned: !note.pinned })
    } catch (e) {
      Alert.alert('Couldn\u2019t update pin', userMessage(e))
    }
  }, [note, spaceId, noteId])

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

  const onMenuBack = useCallback(() => {
    if (editorChromeLayer({ sheetOpen, menuOpen }) !== 'menu') return false
    setMenuOpen(false)
    return true
  }, [sheetOpen, menuOpen])
  useBackHandler(onMenuBack)

  const onHardwareBack = useCallback(() => {
    if (editorChromeLayer({ sheetOpen, menuOpen }) !== 'none') return false
    void proposeLeave(() => nav.pop())
    return true
  }, [sheetOpen, menuOpen, nav, proposeLeave])
  useBackHandler(onHardwareBack)

  const runMenuAction = useCallback((action: () => void) => {
    setMenuOpen(false)
    action()
  }, [])

  // New note (created as "Untitled" with an empty body): put the cursor in the
  // title with the placeholder name selected, ready to type over.
  const titleInputRef = useRef<React.ElementRef<typeof TextInput>>(null)
  const focusedNewRef = useRef(false)
  useEffect(() => {
    if (note === null || focusedNewRef.current) return
    if (note.name === 'Untitled' && note.body === '') {
      focusedNewRef.current = true
      const timer = setTimeout(() => {
        titleInputRef.current?.focus()
      }, 100)
      return () => {
        clearTimeout(timer)
      }
    }
    return
  }, [note])

  const saveLabel =
    status === 'clean'
      ? saveLabels.saved
      : status === 'dirty'
        ? saveLabels.editing
        : status === 'saving'
          ? saveLabels.saving
          : saveLabels.error

  return (
    <SafeAreaView edges={['top', 'left', 'right']} style={[styles.container, { backgroundColor: theme.colors.bg }]}>
      <KeyboardAvoidingView style={styles.keyboard} behavior="padding">
        <View style={styles.header}>
          <TouchableOpacity onPress={goBack} hitSlop={{ top: 10, bottom: 10, left: 4, right: 12 }}>
            <Text style={[styles.back, { color: theme.colors.primary }]}>{'\u2039 Back'}</Text>
          </TouchableOpacity>
          <TextInput
            ref={titleInputRef}
            style={[
              styles.titleInput,
              {
                color: theme.colors.text,
                borderBottomColor: theme.colors.border,
                fontFamily: theme.fonts.writing,
                opacity: note === null ? 0 : 1
              }
            ]}
            value={title}
            onChangeText={onTitleChange}
            onBlur={() => {
              void flushTitle()
            }}
            placeholder="Title"
            placeholderTextColor={theme.colors.textMuted}
            selectTextOnFocus
            spellCheck={spellCheck}
            autoCorrect={spellCheck}
            autoCapitalize={spellCheck ? 'sentences' : 'none'}
            editable={editable}
          />
          <View style={styles.headerRight}>
            <TouchableOpacity
              style={[styles.headerButton, { opacity: note === null ? 0.4 : 1 }]}
              onPress={toggleMode}
              disabled={note === null}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              accessibilityLabel={mode === 'reading' ? 'Edit' : 'Read'}
            >
              {mode === 'reading' ? (
                <Pencil size={20} color={theme.colors.primary} />
              ) : (
                <BookOpen size={20} color={theme.colors.primary} />
              )}
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.headerButton, { opacity: note === null ? 0 : 1 }]}
              onPress={openSheet}
              disabled={note === null}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              accessibilityLabel="About this note"
            >
              <Info size={20} color={theme.colors.primary} />
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.headerButton, { opacity: note === null ? 0 : 1 }]}
              onPress={() => {
                setMenuOpen((open) => !open)
              }}
              disabled={note === null}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              accessibilityLabel="More note actions"
              accessibilityState={{ expanded: menuOpen }}
            >
              <MoreVertical size={20} color={theme.colors.primary} />
            </TouchableOpacity>
          </View>
        </View>

        {note === null ? (
          missing ? (
            <View style={styles.missing}>
              <Text style={[styles.missingText, { color: theme.colors.textMuted }]}>
                This note is no longer available.
              </Text>
              <TouchableOpacity
                style={[styles.missingButton, { borderColor: theme.colors.border }]}
                onPress={() => {
                  nav.pop()
                }}
              >
                <Text style={[styles.missingButtonText, { color: theme.colors.text }]}>Go back</Text>
              </TouchableOpacity>
            </View>
          ) : (
            <View style={styles.missing}>
              <ActivityIndicator size="large" color={theme.colors.primary} />
            </View>
          )
        ) : (
          <>
            {!writable ? (
              <View style={[styles.banner, { backgroundColor: theme.sync.amber + '22' }]}>
                <Text style={[styles.bannerText, { color: theme.sync.amber }]}>
                  This space is read-only on this device.
                </Text>
              </View>
            ) : null}

            {errorMsg !== null ? (
              <View style={[styles.banner, { backgroundColor: theme.colors.danger + '22' }]}>
                <Text style={[styles.bannerText, { color: theme.colors.danger }]}>{errorMsg}</Text>
              </View>
            ) : null}

            <View style={styles.webWrap}>
              <WebView
                key={webVersion}
                ref={webRef}
                style={[styles.web, { backgroundColor: theme.colors.bg }]}
                source={{ html: editorHtml }}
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
              />
            </View>

            {writable && (keyboardUp || plusOpen) ? (
              <KeyboardBar
                items={barFor(context)}
                canUndo={context.canUndo}
                onCommand={sendCommand}
                onPlus={togglePlus}
                onPhoto={onPickPhoto}
                onHide={hideKeyboard}
                plusOpen={plusOpen}
              />
            ) : null}

            {writable && plusOpen ? (
              <PlusPanel
                visible={plusOpen}
                height={Math.max(260, lastKeyboardHeightRef.current)}
                showPasteImage={true}
                recents={recents}
                onCommand={sendCommand}
                onPickPhoto={onPickPhoto}
                onCamera={onCamera}
                onPickFile={onPickFile}
                onPasteImage={onPasteImage}
                onRecordRecent={recordRecent}
              />
            ) : null}

            <View style={[styles.footer, { borderTopColor: theme.colors.border }]}>
              <TouchableOpacity
                style={styles.footerTap}
                onPress={retrySave}
                disabled={status !== 'error'}
                accessibilityRole={status === 'error' ? 'button' : 'text'}
                accessibilityLabel={status === 'error' ? 'Retry saving' : undefined}
              >
                <Text
                  style={[
                    styles.footerMeta,
                    { color: status === 'error' ? theme.colors.danger : theme.colors.textMuted }
                  ]}
                  numberOfLines={1}
                  ellipsizeMode="tail"
                >
                  {`${saveLabel} \u00b7 Edited ${formatTime(note.updatedAt)}`}
                </Text>
              </TouchableOpacity>
            </View>
          </>
        )}
      </KeyboardAvoidingView>
      {menuOpen && note !== null ? (
        <View style={styles.menuLayer} pointerEvents="box-none">
          <TouchableOpacity
            style={StyleSheet.absoluteFill}
            activeOpacity={1}
            onPress={() => {
              setMenuOpen(false)
            }}
            accessibilityRole="button"
            accessibilityLabel="Close menu"
          />
          <View style={[styles.menu, { backgroundColor: theme.colors.bgElevated, borderColor: theme.colors.border }]}>
            {writable ? (
              <MenuItem
                label={note.pinned ? 'Unpin' : 'Pin'}
                onPress={() => {
                  runMenuAction(() => {
                    void togglePin()
                  })
                }}
              />
            ) : null}
            {writable ? (
              <MenuItem
                label="Duplicate"
                onPress={() => {
                  runMenuAction(() => {
                    void duplicateNote()
                  })
                }}
              />
            ) : null}
            <MenuItem
              label="Version history"
              onPress={() => {
                runMenuAction(() => {
                  void proposeLeave(() => nav.push('history', { spaceId, noteId }), true)
                })
              }}
            />
          </View>
        </View>
      ) : null}
      {sheetOpen ? (
        <NoteSheet
          open={sheetOpen}
          spaceId={spaceId}
          noteId={noteId}
          onClose={closeSheet}
          onAfterDelete={afterSheetDelete}
          onJumpToLine={jumpToLine}
        />
      ) : null}
    </SafeAreaView>
  )
}

function useStyles() {
  return useMemo(
    () =>
      StyleSheet.create({
        container: {
          flex: 1
        },
        keyboard: {
          flex: 1
        },
        header: {
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          paddingHorizontal: 16,
          paddingTop: 8,
          paddingBottom: 4,
          minHeight: 52
        },
        headerRight: {
          flexDirection: 'row',
          alignItems: 'center',
          gap: 4
        },
        headerButton: {
          width: 44,
          height: 44,
          alignItems: 'center',
          justifyContent: 'center'
        },
        back: {
          fontSize: textSize.body,
          fontWeight: textWeight.semibold
        },
        banner: {
          borderRadius: corner.card,
          paddingVertical: 8,
          paddingHorizontal: 12,
          marginHorizontal: 16,
          marginTop: 8
        },
        bannerText: {
          fontSize: textSize.small,
          lineHeight: 17
        },
        missing: {
          flex: 1,
          justifyContent: 'center',
          alignItems: 'center',
          padding: 24,
          gap: 16
        },
        missingText: {
          fontSize: textSize.body,
          textAlign: 'center'
        },
        missingButton: {
          borderWidth: 1,
          borderRadius: corner.card,
          paddingVertical: 8,
          paddingHorizontal: 16
        },
        missingButtonText: {
          fontSize: textSize.body,
          fontWeight: textWeight.semibold
        },
        titleInput: {
          flex: 1,
          marginHorizontal: 12,
          fontSize: textSize.body,
          fontWeight: textWeight.semibold,
          paddingVertical: 4,
          paddingHorizontal: 8,
          borderBottomWidth: StyleSheet.hairlineWidth,
          textAlign: 'center'
        },
        webWrap: {
          flex: 1
        },
        web: {
          flex: 1
        },
        footer: {
          borderTopWidth: StyleSheet.hairlineWidth,
          paddingHorizontal: 16,
          paddingVertical: spacing.md,
          gap: 8
        },
        footerTap: {
          minHeight: 20,
          justifyContent: 'center'
        },
        footerMeta: {
          fontSize: textSize.small
        },
        menuLayer: {
          ...StyleSheet.absoluteFill,
          zIndex: 40,
          elevation: 40
        },
        menu: {
          position: 'absolute',
          top: 56,
          right: 12,
          minWidth: 180,
          borderRadius: corner.card,
          borderWidth: StyleSheet.hairlineWidth,
          paddingVertical: 4
        },
        menuItem: {
          minHeight: 44,
          justifyContent: 'center',
          paddingHorizontal: 16
        },
        menuItemText: {
          fontSize: textSize.body
        }
      }),
    []
  )
}

function MenuItem({ label, onPress }: { label: string; onPress: () => void }) {
  const theme = useTheme()
  const styles = useStyles()
  return (
    <TouchableOpacity style={styles.menuItem} onPress={onPress} accessibilityRole="menuitem" accessibilityLabel={label}>
      <Text style={[styles.menuItemText, { color: theme.colors.text }]}>{label}</Text>
    </TouchableOpacity>
  )
}
