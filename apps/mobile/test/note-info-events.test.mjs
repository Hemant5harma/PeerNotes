// C10 regression: the Note info panel reloads only on backend events that
// can change what it shows — remote updates of this note, changes inside this
// space, and space-list changes. Everything else (presence, other notes,
// other spaces) must not trigger a reload.
import assert from 'node:assert/strict'
import * as ink from '../../../packages/shared/src/ink.ts'
import fs from 'node:fs'
import { test } from 'node:test'
import vm from 'node:vm'
import ts from 'typescript'
import { isNoteInfoEvent } from '../src/components/noteinfo/noteInfoEvents.ts'
import { attachmentFileName, sanitizeFileName } from '../src/components/noteinfo/attachmentFileName.ts'
import * as formatToolbar from '../../../packages/shared/src/format-toolbar.ts'
import * as saveReceipt from '../../../packages/shared/src/note-save-receipt.ts'
import * as linkLabels from '../../../packages/editor/src/html-to-markdown.ts'
import * as recovery from '../src/editor/recovery.ts'
import { compile, component, find, flush, nodes, read, text } from './component-harness.mjs'

import * as markdown from '../../../packages/shared/src/note-info.ts'
import * as sheetState from '../src/sheetState.ts'
import * as folderTree from '../src/folderTree.ts'
import * as screenMemory from '../src/screenMemory.ts'
import * as format from '../src/format.ts'
import * as saveQueue from '../src/saveQueue.ts'
import { canWrite } from '../src/canWrite.ts'
const S = 'sp1'
const N = 'note1'

// Remote update of this note → reload.
assert.equal(isNoteInfoEvent('note.remoteUpdate', { spaceId: S, noteId: N, update: 'x' }, S, N), true)
// A payload without a spaceId still matches on the note id (defensive).
assert.equal(isNoteInfoEvent('note.remoteUpdate', { noteId: N, update: 'x' }, S, N), true)
// Remote update of another note, or of this note in another space → no reload.
assert.equal(isNoteInfoEvent('note.remoteUpdate', { spaceId: S, noteId: 'other', update: 'x' }, S, N), false)
assert.equal(isNoteInfoEvent('note.remoteUpdate', { spaceId: 'sp2', noteId: N, update: 'x' }, S, N), false)
// A malformed payload never matches.
assert.equal(isNoteInfoEvent('note.remoteUpdate', undefined, S, N), false)
assert.equal(isNoteInfoEvent('note.remoteUpdate', {}, S, N), false)

// Any change inside this space (history, attachments, members) → reload.
assert.equal(isNoteInfoEvent('space.changed', { spaceId: S }, S, N), true)
// A change in another space → no reload.
assert.equal(isNoteInfoEvent('space.changed', { spaceId: 'sp2' }, S, N), false)
assert.equal(isNoteInfoEvent('space.changed', undefined, S, N), false)

// Space-list changes (role change, rename, space left) → reload.
assert.equal(isNoteInfoEvent('spaces.changed', {}, S, N), true)
assert.equal(isNoteInfoEvent('spaces.changed', undefined, S, N), true)

// Everything else is ignored.
assert.equal(isNoteInfoEvent('presence.update', { spaceId: S, noteId: N, update: 'x' }, S, N), false)
assert.equal(isNoteInfoEvent('account.changed', { reason: 'x' }, S, N), false)
assert.equal(isNoteInfoEvent('backend-unhealthy', undefined, S, N), false)
assert.equal(isNoteInfoEvent('', undefined, S, N), false)

console.log('note-info-events.test: ok')

// Recreated WebViews must receive the person's name and the device label again.
{
  const source = fs.readFileSync(new URL('../src/screens/Editor.tsx', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
  const start = source.indexOf('  // Live cursors: announce the local user')
  const end = source.indexOf('  useEffect(() => {\n    if (!webReady) return', start)
  assert.ok(start >= 0 && end > start, 'presence effect boundaries exist')
  const code = ts.transpileModule(source.slice(start, end), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText
  const messages = []
  const ctx = {
    webReady: true,
    account: { personId: 'person', displayName: 'Sam', deviceName: 'Phone' },
    useEffect: (fn) => fn(),
    postToWebRef: { current: (...args) => messages.push(args) }
  }
  vm.runInNewContext(code, ctx)
  ctx.webReady = false
  vm.runInNewContext(code, ctx)
  assert.equal(messages.length, 1)
  ctx.webReady = true
  vm.runInNewContext(code, ctx)
  assert.equal(messages.length, 2)
  for (const [type, payload] of messages) {
    assert.equal(type, 'command')
    assert.equal(payload.name, 'setPresenceUser')
    assert.deepEqual(JSON.parse(payload.arg), { name: 'Sam (Phone)', personId: 'person' })
  }
}
console.log('mobile presence labels survive WebView reload')

function loadOwned(file, mocks) {
  const exports = {}
  new Function('require', 'exports', compile(read(file)))((id) => {
    assert.ok(id in mocks, 'Missing mock for ' + id)
    return mocks[id]
  }, exports)
  return exports
}

function makeNoteActions(call, mocks = {}) {
  return loadOwned('../src/noteActions.ts', {
    '@peernotes/shared/ink': ink,
    'react-native': {},
    'expo-clipboard': {},
    'expo-file-system': {},
    'expo-file-system/legacy': {},
    'expo-sharing': {},
    'expo-print': {},
    '@peernotes/shared/note-info': markdown,
    './api': { call },
    './components/NoteExporter': {},
    './components/noteinfo/attachmentFileName': { sanitizeFileName },
    './settings': { getSetting: () => false },
    ...mocks
  })
}

{
  const shared = []
  const actions = makeNoteActions(async () => ({ name: 'Ferries', body: '# Morning trips' }), {
    'react-native': { Share: { share: (data) => shared.push(data) } }
  })
  await actions.shareNoteMessage(S, N)
  assert.deepEqual(shared, [{ title: 'Ferries', message: 'Ferries\n\n# Morning trips' }])
}

function editorFixture({
  writable = true,
  windowWidth = 360,
  solo = false,
  untitled = false,
  focus,
  initialMode,
  scrollTo,
  fromWikilink = scrollTo !== undefined,
  defaultView,
  draft,
  resume,
  savedPlace = null,
  memory = new Map(),
  failDelete = false,
  missingReplacement = false,
  keepOriginalDraft = false,
  keepReplacementDraft = false,
  notebook,
  journaledBody,
  commitGate,
  saveUpdate,
  acknowledgeFlush = true,
  photoAssets = [],
  attachments = [],
  rename = async () => {},
  route
} = {}) {
  const note = {
    noteId: N,
    name: untitled ? 'Untitled' : 'Trip to Lisbon',
    body: untitled ? '' : 'First ferry\n\n## Boarding times',
    folderId: 'child',
    ...notebook
  }
  const replacement = { noteId: 'replacement', name: 'Untitled', body: '', folderId: 'inbox', deleted: false }
  const folders = [
    { folderId: 'parent', name: 'Travel', parentId: null },
    { folderId: 'child', name: 'Portugal', parentId: 'parent' }
  ]
  const calls = []
  const focusRequests = []
  const titleTimers = []
  const sheetTimers = []
  const messages = []
  const scripts = []
  const flushTimeouts = []
  const routes = []
  const alerts = []
  const toasts = []
  const keyboard = {}
  const settings = new Map()
  settings.set('editor.defaultView', defaultView)
  const theme = {
    colors: new Proxy({}, { get: (_, name) => name }),
    fonts: { writing: 'serif', mono: 'monospace' }
  }
  let back
  let beforePop
  let rejectNextUpdate = journaledBody === undefined
  let role = 'editor'
  let position
  const events = new Map()
  const sharedCopies = []
  const nav = {
    current: route ?? { params: { spaceId: S, noteId: N, focus, scrollTo, fromWikilink, draft, resume } },
    push: (...args) => {
      // History uses the navigator's before-pop gate to flush the editor before pushing.
      if (args[0] === 'history') return beforePop().then((allow) => allow && routes.push(args))
      return routes.push(args)
    },
    replace: (...args) => routes.push(['replace', ...args]),
    reset: (...args) => routes.push(args),
    pop: () => routes.push(['back'])
  }
  const imageWrites = []
  const codeCopies = []
  const sharedAttachments = []
  const picked = []
  const photoReads = []
  const call = async (method, params) => {
    calls.push([method, params])
    if (method === 'notes.get') {
      if (params.commitPending && journaledBody !== undefined) {
        await commitGate
        note.body = journaledBody
      }
      if (params.noteId === N) return note
      if (params.noteId === replacement.noteId) return replacement
      return { body: 'Schedule\n\n## Boarding times', name: 'Ferries' }
    }
    if (method === 'spaces.list')
      return [
        { spaceId: S, name: 'Family', kind: 'shared', writable, role },
        { spaceId: 'other', name: 'Personal', writable: true },
        { spaceId: 'viewer', name: 'Viewer space', writable: true, role: 'viewer' },
        { spaceId: 'readonly', name: 'Read only', writable: false }
      ]
    if (method === 'folders.list')
      return params.spaceId === 'other' ? [{ folderId: 'inbox', name: 'Inbox', parentId: null }] : folders
    if (method === 'notes.rename') return rename(params)
    if (method === 'notes.createText') return { noteId: 'replacement' }
    if ((method === 'notes.delete' || method === 'notes.deleteEmpty') && params.noteId === N && failDelete) {
      throw new Error('Storage full')
    }
    if (method === 'notes.deleteEmpty') {
      const deletingOriginal = params.noteId === N
      const deleted = deletingOriginal ? !keepOriginalDraft : !keepReplacementDraft
      if (deleted) (deletingOriginal ? note : replacement).deleted = true
      return { deleted }
    }
    if (method === 'notes.list') {
      if (params.spaceId === 'other') return missingReplacement ? [] : [{ noteId: 'replacement', folderId: 'inbox' }]
      return [{ noteId: 'ferry', name: 'Ferries' }]
    }
    if (method === 'notes.titles') return ['Ferries']
    if (method === 'attachments.metadata') return attachments.filter((file) => !file.deleted)
    if (method === 'attachments.list') return attachments
    if (method === 'attachment.get') return { mime: 'image/jpeg', name: 'Ferry.jpg', data: 'bytes' }
    if (method === 'attachment.put') {
      if (params.name === 'broken.png') throw new Error('Storage full')
      return { hash: 'a'.repeat(64) }
    }
    if (method === 'sync.status') return [{ spaceId: S, state: solo ? 'solo' : 'syncing' }]
    if (method === 'notes.update' && saveUpdate) return saveUpdate(params)
    if (method === 'notes.update' && rejectNextUpdate) {
      rejectNextUpdate = false
      throw new Error('Storage full')
    }
  }
  const Alert = { alert: (...args) => alerts.push(args) }
  const noteActions = makeNoteActions(call, {
    'react-native': {
      Alert,
      Platform: { OS: 'android' },
      Share: { share: (data) => sharedCopies.push(data.message) },
      ToastAndroid: { show() {} }
    },
    './components/NoteExporter': {
      requestNoteExport: async ({ name, body, format }) => {
        assert.equal(format, 'md')
        return { content: [name, body].join('\n\n'), missing: 0 }
      }
    },
    'expo-file-system': {
      Directory: class {
        create() {}
      },
      File: class {
        create() {}
        write(body) {
          sharedCopies.push(body)
        }
        base64() {
          return ''
        }
      },
      Paths: { cache: 'cache' }
    },
    'expo-file-system/legacy': {
      EncodingType: { Base64: 'base64' },
      StorageAccessFramework: {
        requestDirectoryPermissionsAsync: async () => ({ granted: true, directoryUri: 'content://folder' }),
        createFileAsync: async (...args) => {
          imageWrites.push(args)
          return 'content://image'
        }
      },
      writeAsStringAsync: async (...args) => imageWrites.push(args)
    }
  })
  const confirm = loadOwned('../src/confirm.ts', {
    'react-native': { Alert },
    './api': { call },
    './deeplinkParse': {},
    './keptPlace': {
      loadKeptPlace: async () => kept,
      clearKeptPlace: (spaceId, noteId) => {
        if (kept?.spaceId === spaceId && kept.noteId === noteId) saveKept(null)
      }
    },
    './labels': { userMessage: String },
    './settings': { getSetting: () => false }
  })
  const sheetMocks = {
    'react-native': { Alert, StyleSheet: { create: (styles) => styles }, Text: 'Text', View: 'View' },
    'react-native-safe-area-context': {},
    'lucide-react-native': new Proxy({}, { get: (_, name) => name }),
    '../api': { call },
    '../confirm': confirm,
    '../folderTree': folderTree,
    '../labels': { userMessage: String },
    '../nav': { useNav: () => nav },
    '../noteActions': noteActions,
    '../theme': { useTheme: () => theme },
    './NoteSheet': {}
  }
  let openActions
  const movePicker = component('../src/components/NoteActionsSheet.tsx', sheetMocks, 'MoveNotePicker', true)
  const destinationPicker = component('../src/components/NoteActionsSheet.tsx', sheetMocks, 'DraftDestinationPicker')
  let kept = savedPlace
  let keptListener
  const saveKept = (next) => {
    kept = next
    keptListener?.(next)
  }
  const journalFiles = new Map()
  const noteDestinations = new Map()
  const screen = component('../src/screens/Editor.tsx', {
    '../ai/NoteAiSheet': { NoteAiSheet: 'NoteAiSheet' },
    '../ai/editorBridge': { useAiEditorBridge: () => ({ accept() {} }) },
    setTimeout: (callback, delay) => {
      if (delay === 1000) flushTimeouts.push(callback)
      if (delay === 800) titleTimers.push(callback)
      if (delay === 300) sheetTimers.push(callback)
      // Space and sync refreshes are grouped for 500 ms.
      if (delay === 500) queueMicrotask(callback)
      return 1
    },
    'react-native': {
      AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) },
      ActivityIndicator: 'ActivityIndicator',
      Alert,
      DeviceEventEmitter: { addListener: () => ({ remove() {} }) },
      Keyboard: {
        dismiss() {},
        addListener: (name, listener) => {
          keyboard[name] = listener
          return { remove() {} }
        }
      },
      KeyboardAvoidingView: 'KeyboardAvoidingView',
      Platform: { OS: 'android' },
      Pressable: 'Pressable',
      ScrollView: 'ScrollView',
      Text: 'Text',
      TextInput: 'TextInput',
      TouchableOpacity: 'TouchableOpacity',
      ToastAndroid: { show: (message) => toasts.push(message) },
      View: 'View',
      StyleSheet: { create: (styles) => styles },
      useWindowDimensions: () => ({ width: windowWidth, height: 800, fontScale: 1.3 })
    },
    'react-native-safe-area-context': {
      SafeAreaView: 'SafeAreaView',
      useSafeAreaInsets: () => ({ bottom: 24 })
    },
    'react-native-webview': { WebView: 'WebView' },
    'expo-file-system': {
      File: class {
        constructor(_root, name) {
          this.name = name
          this.uri = _root
        }
        async base64() {
          photoReads.push(this.uri)
          if (this.uri === 'broken') throw new Error('File missing')
          return 'AA=='
        }
        get exists() {
          return journalFiles.has(this.name)
        }
        textSync() {
          return journalFiles.get(this.name)
        }
        create() {
          journalFiles.set(this.name, '')
        }
        write(data) {
          journalFiles.set(this.name, data)
        }
        delete() {
          journalFiles.delete(this.name)
        }
      },
      Paths: {}
    },
    'expo-file-system/legacy': {},
    'expo-clipboard': {
      setStringAsync: async (text) => {
        codeCopies.push(text)
        return true
      }
    },
    'expo-sharing': {},
    'expo-image-picker': {
      requestMediaLibraryPermissionsAsync: async () => assert.fail('The system picker needs no permission prompt'),
      launchImageLibraryAsync: async (options) => {
        assert.equal(options.allowsMultipleSelection, true)
        assert.equal(options.base64, undefined)
        picked.push('photo')
        return photoAssets.length > 0 ? { canceled: false, assets: photoAssets } : { canceled: true }
      }
    },
    'expo-document-picker': {
      getDocumentAsync: async () => {
        picked.push('file')
        return { canceled: true }
      }
    },
    'expo-haptics': { impactAsync: async () => {}, ImpactFeedbackStyle: { Light: 'light' } },
    'lucide-react-native': new Proxy({}, { get: (_, name) => name }),
    b4a: { from: Buffer.from, toString: (data, encoding) => data.toString(encoding) },
    '@peernotes/shared/format-toolbar': formatToolbar,
    '@peernotes/shared/note-info': markdown,
    '@peernotes/shared/note-save-receipt': saveReceipt,
    '@peernotes/editor/src/html-to-markdown': linkLabels,
    '../editor/recovery': recovery,
    '../api': { call },
    '../canWrite': { canWrite },
    '../editor/pasteImage': {},
    '../components/noteinfo/useNoteInfo': { shareAttachment: (...args) => sharedAttachments.push(args) },
    '../components/NoteSheet': { NoteSheet: 'NoteSheet' },
    '../components/NoteActionsSheet': {
      NoteActionsSheet: 'NoteActionsSheet',
      DraftDestinationPicker: 'DraftDestinationPicker',
      ActionPanel: 'ActionPanel',
      ActionRow: 'ActionRow'
    },
    '../components/TypographySheet': { TypographySheet: 'TypographySheet' },
    '../confirm': confirm,
    '../noteActions': noteActions,
    '../newNote': loadOwned('../src/newNote.ts', {
      './api': { call },
      'expo-file-system/legacy': {
        documentDirectory: 'file://documents/',
        readAsStringAsync: async () => '[]',
        writeAsStringAsync: async (_uri, saved) => {
          for (const [space, folder] of JSON.parse(saved)) noteDestinations.set(space, folder)
        }
      }
    }),
    '../keptPlace': {
      getKeptPlace: () => kept,
      loadKeptPlace: async () => kept,
      subscribeKeptPlace: (listener) => {
        keptListener = listener
        return () => {
          keptListener = undefined
        }
      },
      keepPlace: (place) => saveKept({ ...place, keptAt: 6 }),
      clearKeptPlace: (spaceId, noteId) => {
        if (kept?.spaceId === spaceId && kept.noteId === noteId) saveKept(null)
      }
    },
    '../generated/editorHtml': { __esModule: true, default: '<html></html>' },
    '../saveQueue': saveQueue,
    '../noteCache': loadOwned('../src/noteCache.ts', { './api': { onEvent() {} }, './format': format }),
    '../hooks/useBackendEvent': { useBackendEvent: (name, callback) => events.set(name, callback) },
    '../lifecycle': { registerFlush() {} },
    '../labels': {
      saveLabels: { editing: 'Editing…', saving: 'Saving…', saved: 'Saved here' },
      syncLabel: (state) => ({ short: state }),
      syncText: ({ state }) => state,
      userMessage: (err) => err.message
    },
    '../nav': {
      useBeforePop: (fn) => {
        beforePop = fn
      },
      useBackHandler: (fn) => {
        back = fn
      },
      useNav: () => nav
    },
    '../sheetState': sheetState,
    '../screenMemory': {
      ...screenMemory,
      getEditorMode: (spaceId, noteId) => memory.get(`${spaceId}:${noteId}`) ?? initialMode,
      setEditorMode: (spaceId, noteId, mode) => memory.set(`${spaceId}:${noteId}`, mode)
    },
    '../settings': { useSetting: (key, fallback) => [settings.get(key) ?? fallback] },
    '../account': { useAccountStatus: () => ({ status: null }) },
    '../theme': { useTheme: () => theme }
  })
  let tree
  let actions
  let wasOpen = false
  const control = (label) =>
    nodes([tree, actions, actions?.props.footer]).find(
      (node) => (node.props.accessibilityLabel ?? node.props.label) === label
    )
  const web = () => find(tree, (node) => node.type === 'WebView')
  const receive = (type, payload = {}) =>
    web().props.onMessage({ nativeEvent: { data: JSON.stringify({ type, payload }) } })
  const render = () => {
    tree = screen.render()
    screen.effects()
    if (tree.type === 'Handwriting') return tree
    const props = find(tree, (node) => node.type === 'NoteActionsSheet').props
    if (props.note && !wasOpen)
      openActions = component('../src/components/NoteActionsSheet.tsx', sheetMocks, 'OpenNoteActions', true)
    actions = props.note ? openActions.render(props) : null
    const destination = nodes(tree).find((node) => node.type === 'DraftDestinationPicker')
    if (destination) {
      actions = destinationPicker.render(destination.props)
      destinationPicker.effects()
    }
    if (actions?.type.name === 'MoveNotePicker') {
      actions = movePicker.render(actions.props)
      movePicker.effects()
    }
    wasOpen = Boolean(props.note)
    return tree
  }
  const keyboardField = () => nodes(tree).find((node) => node.props?.caretHidden)
  const ready = async () => {
    render()
    await flush()
    render()
    keyboardField().props.ref.current = {
      focus: () => {
        focusRequests.push('keyboard')
        keyboardField().props.onFocus()
      },
      clear() {}
    }
    web().props.ref.current = {
      requestFocus: () => focusRequests.push('page'),
      injectJavaScript: (code) => {
        const match = code.match(/__pnReceive\((".*")\);true;$/)
        if (!match) {
          new vm.Script(code)
          scripts.push(code)
          return
        }
        const message = JSON.parse(JSON.parse(match[1]))
        messages.push(message)
        if (acknowledgeFlush && message.payload?.name === 'flush') {
          queueMicrotask(() => receive('flushed', { reqId: message.payload.reqId, position }))
        }
      }
    }
    receive('ready')
    render()
    receive('opened')
    return render()
  }
  const press = (label) => {
    const item = control(label)
    assert.ok(item, 'Expected ' + label)
    assert.ok(!item.props.disabled, label + ' should be enabled')
    item.props.onPress()
    return render()
  }
  return {
    render,
    nav,
    sharedCopies,
    sharedAttachments,
    journalFiles,
    setPosition: (value) => (position = value),
    setRole: (value) => (role = value),
    event: (name, payload) => events.get(name)(payload),
    imageWrites,
    codeCopies,
    picked,
    photoReads,
    noteDestinations,
    ready,
    press,
    control,
    receive,
    calls,
    focusRequests,
    keyboardField,
    titleTimers,
    sheetTimers,
    messages,
    routes,
    keyboard,
    settings,
    scripts,
    flushTimeouts,
    alerts,
    toasts,
    kept: () => kept,
    web,
    back: () => back(),
    beforePop: () => beforePop()
  }
}

test('an early WebView ready event leaves handwriting on the native sync path and still saves the title', async () => {
  const notebook = { body: ink.INK_HEADER, inkCursor: 'a'.repeat(32) }
  const editor = editorFixture({ notebook })
  editor.render()
  const injections = []
  editor.web().props.ref.current = { injectJavaScript: (code) => injections.push(code) }
  editor.receive('ready')
  await flush()
  const canvas = editor.render()
  assert.equal(canvas.type, 'Handwriting')
  assert.partialDeepStrictEqual(canvas.props, notebook)
  editor.event('note.remoteUpdate', { spaceId: S, noteId: N, update: 'remote' })
  editor.event('note.reload', { spaceId: S, noteIds: [N] })
  canvas.props.onTitle('Sketchbook')
  assert.equal(await editor.beforePop(), true)
  assert.deepEqual(injections, [])
  assert.deepEqual(
    editor.calls.filter(([method]) =>
      ['notes.rename', 'notes.update', 'notes.diff', 'notes.titles', 'attachments.metadata'].includes(method)
    ),
    [['notes.rename', { spaceId: S, noteId: N, name: 'Sketchbook' }]]
  )
})

test('Android sends while saving and blocks navigation until every failed edit is recovered', async () => {
  const calls = []
  const editor = editorFixture({
    saveUpdate(params) {
      const request = Promise.withResolvers()
      calls.push({ params, ...request })
      return request.promise
    }
  })
  const latest = () =>
    [...editor.journalFiles.values()].map((s) => JSON.parse(s)).sort((a, b) => b.revision - a.revision)[0]?.updates
  await editor.ready()
  editor.receive('localUpdate', { updateB64: 'first' })
  await flush()
  editor.receive('localUpdate', { updateB64: 'second' })
  await flush()
  assert.deepEqual(
    calls.map((request) => request.params),
    [
      { spaceId: S, noteId: N, update: 'first' },
      { spaceId: S, noteId: N, update: 'second' }
    ]
  )
  let left = false
  const leaving = editor.beforePop().then((allow) => {
    left = allow
  })
  await flush()
  assert.deepEqual(latest(), ['first', 'second'])
  calls[1].resolve()
  await flush()
  assert.equal(left, false)
  calls[0].reject(new Error('Storage unavailable'))
  await flush()
  assert.deepEqual(latest(), ['first'])
  assert.equal(editor.alerts.at(-1)[0], 'Not saved')
  editor.alerts
    .at(-1)[2]
    .find((button) => button.text === 'Retry')
    .onPress()
  await flush()
  assert.equal(calls.length, 3)
  assert.deepEqual(calls[2].params, calls[0].params)
  assert.equal(left, false)
  calls[2].resolve()
  await leaving
  assert.equal(left, true)
  assert.equal(editor.journalFiles.size, 0)
})

test('Android slash messages open the native photo and file pickers', async () => {
  const editor = editorFixture()
  await editor.ready()
  editor.receive('pickPhoto')
  await flush()
  editor.receive('pickFile')
  await flush()
  assert.deepEqual(editor.picked, ['photo', 'file'])
  assert.ok(!editor.messages.some(({ payload }) => payload?.name === 'insertImage' || payload?.name === 'insertText'))
})

test('picked photos are read in order after handoff and an unreadable photo is reported once', async () => {
  const editor = editorFixture({ photoAssets: ['first', 'broken', 'last'].map((uri) => ({ uri })) })
  await editor.ready()
  const inserts = () => editor.messages.filter(({ payload }) => payload?.name === 'insertImage')
  editor.receive('pickPhoto')
  await flush()
  assert.deepEqual(editor.photoReads, ['first'])
  assert.equal(inserts().length, 1)
  assert.equal(await editor.beforePop(), false)
  assert.deepEqual(editor.alerts.pop(), [
    'Still adding to this note',
    'Wait for your photos or files to finish before leaving.'
  ])
  editor.receive('photoInserted', { reqId: inserts()[0].payload.reqId, ok: true })
  await flush()
  assert.deepEqual(editor.photoReads, ['first', 'broken', 'last'])
  assert.deepEqual(
    inserts().map(({ payload }) => JSON.parse(payload.arg).photoIndex),
    [1, 3]
  )
  editor.receive('photoInserted', { reqId: inserts()[1].payload.reqId, ok: true })
  await flush()
  assert.deepEqual(
    editor.alerts.map(([title]) => title),
    ["Couldn't read photo 2 of 3"]
  )
})

test('a Reading tag opens Search in the note’s space through the leave flow', async () => {
  const editor = editorFixture({ defaultView: 'reading' })
  await editor.ready()
  editor.receive('openTag', { tag: 'trip/ferries' })
  await flush()
  assert.ok(editor.messages.some(({ payload }) => payload?.name === 'flush' && payload.arg === 'leave'))
  assert.deepEqual(editor.routes, [['search', { query: '#trip/ferries', spaceId: S }]])
})

test('Android heading completion looks up the linked note and replies with its headings', async () => {
  const editor = editorFixture()
  await editor.ready()
  editor.receive('noteHeadings', { reqId: 8, title: 'Ferries' })
  await flush()
  assert.ok(editor.calls.some(([method, params]) => method === 'notes.get' && params.noteId === 'ferry'))
  assert.deepEqual(
    editor.messages.find(({ type }) => type === 'noteHeadingsResult'),
    {
      type: 'noteHeadingsResult',
      payload: { reqId: 8, headings: ['Boarding times'] }
    }
  )
})

test('Android opens Find while editing and routes Replace all', async () => {
  const editor = editorFixture()
  await editor.ready()
  assert.ok(editor.control('Find in note'), 'Find is available while editing')
  editor.press('Find in note')
  editor.control('Find in note').props.onChangeText('ferry')
  editor.render()
  editor.press('Match case')
  assert.equal(editor.messages.at(-1).payload.caseSensitive, true)
  editor.receive('findResult', { count: 2, index: 1 })
  editor.render()
  editor.control('Replace with').props.onChangeText('boat')
  editor.render()
  editor.press('Replace all')
  assert.deepEqual(editor.messages.at(-1), {
    type: 'findReplace',
    payload: { replacement: 'boat', all: true }
  })
  editor.press('Close find')
  assert.deepEqual(editor.messages.at(-1), { type: 'findClose', payload: { restoreFocus: true } })
})

test('Android asks before creating a missing wikilink and shows a toast for viewers', async () => {
  const editor = editorFixture()
  await editor.ready()
  const follow = () => editor.receive('openWikilink', { target: 'Typo#Heading' })
  const writes = () => editor.calls.filter(([method]) => method === 'notes.createText')
  follow()
  await flush()
  const [title, , buttons] = editor.alerts.at(-1)
  assert.equal(title, 'Create note “Typo”?')
  assert.deepEqual(
    buttons.map((button) => button.text),
    ['Cancel', 'Create']
  )
  assert.deepEqual(writes(), [])
  buttons[0].onPress()
  await flush()
  assert.deepEqual(writes(), [])
  assert.deepEqual(editor.routes, [])

  follow()
  await flush()
  editor.alerts.at(-1)[2][1].onPress()
  await flush()
  assert.deepEqual(writes(), [['notes.createText', { spaceId: S, folderId: 'child', name: 'Typo', text: '' }]])
  assert.deepEqual(editor.routes.at(-1), ['editor', { spaceId: S, noteId: 'replacement' }])

  const viewer = editorFixture({ writable: false })
  await viewer.ready()
  viewer.receive('openWikilink', { target: 'Typo' })
  await flush()
  assert.deepEqual(viewer.toasts, ['There’s no note called “Typo”.'])
  assert.deepEqual(viewer.alerts, [])
  assert.ok(!viewer.calls.some(([method]) => method === 'notes.createText'))
})

test('Android Reading copies exact code to the native clipboard and acknowledges it', async () => {
  const editor = editorFixture({ defaultView: 'reading' })
  await editor.ready()
  const text = '  const message = "<&>"\n\n'
  editor.receive('copyText', { reqId: 'session:1', text })
  await flush()
  assert.deepEqual(editor.codeCopies, [text])
  assert.deepEqual(editor.messages.at(-1), { type: 'copyTextResult', payload: { reqId: 'session:1', ok: true } })
})

test('Android sends space attachment metadata to wiki embeds and opens file cards through sharing', async () => {
  const report = { hash: 'c'.repeat(64), name: 'Report.pdf', mime: 'application/pdf', size: 2048 }
  const editor = editorFixture({ attachments: [report, { ...report, name: 'Removed.pdf', deleted: true }] })
  await editor.ready()
  await flush()
  assert.deepEqual(
    editor.messages.find((message) => message.type === 'attachmentsChanged' && message.payload.attachments),
    { type: 'attachmentsChanged', payload: { attachments: [report] } }
  )
  editor.receive('openAttachment', { hash: report.hash })
  assert.deepEqual(editor.sharedAttachments, [[S, report.hash]])
})

test('Android Back warns when the WebView does not acknowledge the flush', async () => {
  const editor = editorFixture({ acknowledgeFlush: false })
  await editor.ready()
  const leaving = editor.beforePop()
  let settled = false
  void leaving.then(() => {
    settled = true
  })
  editor.flushTimeouts.at(-1)()
  await flush()
  const [title, , actions] = editor.alerts.at(-1) ?? []
  assert.equal(title, 'Not saved')
  assert.deepEqual(
    actions.map(({ text }) => text),
    ['Stay', 'Discard', 'Retry']
  )

  actions.find(({ text }) => text === 'Retry').onPress()
  await flush()
  const requests = editor.messages.filter(({ payload }) => payload?.name === 'flush')
  editor.receive('flushed', { reqId: requests[0].payload.reqId })
  await flush()
  assert.equal(settled, false, 'the late acknowledgement belongs to the first attempt')
  editor.receive('flushed', { reqId: requests[1].payload.reqId })
  assert.equal(await leaving, true)
})

test('A delayed host title update preserves newer typing in the focused input', async () => {
  const editor = editorFixture()
  await editor.ready()
  const listeners = {}
  const input = {
    value: '',
    setAttribute() {},
    addEventListener: (name, handler) => (listeners[name] = handler)
  }
  const scroller = {
    classList: { add() {} },
    style: { setProperty() {} },
    prepend: (child) => (child.parentElement = scroller)
  }
  const document = {
    head: { appendChild() {} },
    addEventListener() {},
    createElement: (tag) =>
      tag === 'input'
        ? input
        : {
            style: {},
            replaceChildren(child) {
              child.parentElement = this
            }
          },
    querySelector: (selector) => (selector === '.cm-scroller' ? scroller : null)
  }
  const context = vm.createContext({
    document,
    window: {
      ReactNativeWebView: {
        postMessage: (message) => {
          const { type, payload } = JSON.parse(message)
          editor.receive(type, payload)
        }
      }
    },
    ResizeObserver: class {
      observe() {}
    },
    MutationObserver: class {
      disconnect() {}
    }
  })
  const titleScript = () => editor.scripts.findLast((script) => script.includes('window.__pnDocumentTitle('))
  vm.runInContext(titleScript(), context)
  document.activeElement = input
  input.value = 'A'
  listeners.input()
  editor.render()
  const delayed = titleScript()
  input.value = 'AB'
  listeners.input()
  vm.runInContext(delayed, context)
  assert.equal(input.value, 'AB')
})

test('Android Back waits for a blurred title save and shows a rename failure', async () => {
  for (const blurBeforeBack of [true, false]) {
    const rename = Promise.withResolvers()
    const editor = editorFixture({ rename: () => rename.promise })
    await editor.ready()
    const blur = () => {
      editor.receive('noteTitleInput', { title: 'New title', revision: 1 })
      editor.receive('noteTitleBlur')
    }
    if (blurBeforeBack) blur()
    const leaving = editor.beforePop()
    if (!blurBeforeBack) blur()
    let settled = false
    void leaving.then(() => {
      settled = true
    })
    await flush()
    assert.equal(settled, false, 'leaving waits for the rename started on blur')
    assert.equal(editor.alerts.length, 0)

    rename.reject(new Error('Disk write failed'))
    await flush()
    const [title, , actions] = editor.alerts.at(-1) ?? []
    assert.equal(title, 'Not saved')
    assert.ok(text(editor.render()).includes('Disk write failed'))
    actions.find(({ text }) => text === 'Stay').onPress()
    assert.equal(await leaving, false)
    assert.ok(editor.messages.some(({ payload }) => payload?.name === 'flush' && payload.arg === 'leave'))
    assert.ok(editor.messages.some(({ payload }) => payload?.name === 'cancelLeave'))
    assert.equal(editor.calls.filter(([method]) => method === 'notes.rename').length, 1)
  }
})
// Image upload replies echo the full WebView request ID on success and failure.
{
  const editor = editorFixture()
  await editor.ready()
  const image = { mime: 'image/png', base64: 'AA==', width: 1, height: 1 }
  editor.receive('insertImage', { ...image, reqId: 'shell-one:1', name: 'photo.png' })
  editor.receive('insertImage', { ...image, reqId: 'shell-two:1', name: 'broken.png' })
  await flush()
  assert.deepEqual(
    editor.messages.filter(({ type }) => type === 'insertImageResult').map(({ payload }) => payload),
    [
      { reqId: 'shell-one:1', hash: 'a'.repeat(64) },
      { reqId: 'shell-two:1', hash: null, error: 'Storage full' }
    ]
  )
}

{
  const editor = editorFixture({ untitled: true, focus: 'body' })
  await editor.ready()
  assert.ok(editor.scripts.some((script) => script.includes('"focusTitle":false')))
  assert.deepEqual(
    editor.messages.filter(({ type }) => type === 'focus'),
    [{ type: 'focus', payload: {} }]
  )
  // Seen on Android 15: without the native field the page takes focus and no keyboard appears.
  assert.deepEqual(editor.focusRequests, ['keyboard', 'page'])
  editor.keyboardField().props.onEndEditing({ nativeEvent: { text: 'Fe' } })
  assert.deepEqual(editor.messages.at(-1), { type: 'command', payload: { name: 'insertText', arg: 'Fe' } })
  editor.settings.set('appearance.margins', 24)
  editor.render()
  assert.equal(editor.messages.filter(({ type }) => type === 'focus').length, 1)
}

{
  const editor = editorFixture({ untitled: true })
  const tree = await editor.ready()
  assert.ok(text(tree).includes('Family › Travel › Portugal'))
  assert.ok(text(tree).includes('Saved here'))
  assert.equal(
    find(tree, (node) => node.props.accessibilityLabel === 'Saved here. syncing').props.accessibilityLiveRegion,
    'polite'
  )
  assert.equal(editor.web().props.textZoom, 130)
  assert.ok(editor.scripts.some((script) => script.includes('"focusTitle":true')))
  editor.receive('noteTitleFocused')
  editor.receive('noteTitleInput', { title: 'Lisbon itinerary', revision: 1 })
  editor.receive('noteTitleBlur')
  await flush()
  assert.deepEqual(
    editor.calls.find(([method]) => method === 'notes.rename'),
    ['notes.rename', { spaceId: S, noteId: N, name: 'Lisbon itinerary' }]
  )
  assert.deepEqual(editor.messages.find(({ type }) => type === 'typography').payload, {
    font: 'serif',
    sizeSp: 17,
    lineHeight: 1.6,
    marginsDp: 16,
    typewriter: false,
    focus: false
  })
  const typography = editor.press('Typography')
  assert.equal(find(typography, (node) => node.type === 'TypographySheet').props.open, true)
  editor.settings.set('appearance.writingFont', 'mono')
  editor.settings.set('appearance.mobileTextSize', 21)
  editor.settings.set('appearance.lineSpacing', 1.8)
  editor.settings.set('appearance.margins', 24)
  editor.settings.set('editor.typewriterScrolling', true)
  editor.settings.set('editor.focusMode', true)
  editor.render()
  assert.deepEqual(editor.messages.filter(({ type }) => type === 'typography').at(-1).payload, {
    font: 'mono',
    sizeSp: 21,
    lineHeight: 1.8,
    marginsDp: 24,
    typewriter: true,
    focus: true
  })
  find(typography, (node) => node.type === 'TypographySheet').props.onClose()
  editor.render()

  editor.press('Read')
  assert.equal(editor.control('Read'), undefined)
  assert.ok(editor.control('Edit'))
  editor.receive('scrollDir', { dir: 'down' })
  editor.render()
  assert.equal(editor.control('Library'), undefined)
  editor.receive('scrollDir', { dir: 'up' })
  editor.render()
  assert.ok(editor.control('Library'))
  editor.receive('scrollDir', { dir: 'down' })
  editor.receive('readingTap')
  editor.render()
  assert.ok(editor.control('Library'))
  editor.press('Find in note')
  assert.equal(editor.control('More note actions'), undefined)
  editor.control('Find in note').props.onChangeText('ferry')
  editor.render()
  assert.deepEqual(editor.messages.at(-1), {
    type: 'find',
    payload: {
      query: 'ferry',
      direction: 'none',
      title: 'Lisbon itinerary',
      caseSensitive: false,
      wholeWord: false,
      regex: false
    }
  })
  assert.ok(editor.control('Edit to replace'))
  assert.equal(editor.control('Replace all'), undefined)
  editor.receive('findResult', { count: 5, index: 2 })
  assert.ok(text(editor.render()).includes('2 of 5'))
  editor.press('Next match')
  assert.equal(editor.messages.at(-1).payload.direction, 'next')
  editor.press('Previous match')
  assert.equal(editor.messages.at(-1).payload.direction, 'prev')
  assert.equal(editor.back(), true)
  editor.render()
  assert.equal(editor.messages.at(-1).type, 'findClose')
  assert.ok(editor.control('More note actions'))
  editor.press('Library')
  await flush()
  assert.deepEqual(editor.routes.at(-1), ['home', { openLibrary: true, returnToNote: true }])
  editor.press('Details')
  await flush()
  assert.equal(find(editor.render(), (node) => node.type === 'NoteSheet').props.noteId, N)
}

{
  const editor = editorFixture({ solo: true })
  assert.ok(text(await editor.ready()).includes('solo'))
  editor.receive('localUpdate', { updateB64: 'draft' })
  await flush()
  assert.ok(text(editor.render()).includes("Couldn't save · Retry"))
  editor.press("Couldn't save. Retry saving")
  await flush()
  assert.ok(text(editor.render()).includes('solo'))
  assert.deepEqual(
    editor.calls.filter(([method]) => method === 'notes.update').map(([, params]) => params.update),
    ['draft', 'draft']
  )
  editor.press('More note actions')
  for (const label of ['Version history', 'Details', 'Share', 'Save to device', 'Rename', 'Duplicate']) {
    assert.ok(editor.control(label))
  }
  editor.press('Pin')
  await flush()
  editor.press('More note actions')
  assert.equal(editor.control('Unpin').props.icon, 'PinOff')
  editor.press('Move')
  await flush()
  editor.render()
  editor.press('Move to Travel')
  await flush()
  const moved = text(editor.render())
  assert.ok(moved.includes('Family › Travel'))
  assert.ok(!moved.includes('Portugal'))
  const menu = editor.press('More note actions')
  const actions = find(menu, (node) => node.type === 'NoteActionsSheet').props
  assert.equal(actions.note.pinned, true)
  actions.onClose()
  editor.render()
  editor.press('More note actions')
  editor.press('Delete')
  assert.equal(
    editor.calls.some(([method]) => method === 'notes.delete'),
    false,
    'Editor always asks first'
  )
  editor.alerts
    .at(-1)[2]
    .find((button) => button.text === 'Delete')
    .onPress()
  await flush()
  assert.deepEqual(
    editor.calls.find(([method]) => method === 'notes.delete'),
    ['notes.delete', { spaceId: S, noteId: N }]
  )
  assert.deepEqual(editor.routes.at(-1), ['back'])
}

test('Android shows Drawing only when the beta is on and the note is editable', async () => {
  const editor = editorFixture()
  await editor.ready()
  editor.press('More note actions')
  editor.press('Insert')
  assert.equal(editor.control('Drawing'), undefined)
  editor.settings.set('beta.penDrawing', true)
  editor.render()
  assert.ok(editor.control('Drawing'))

  const viewer = editorFixture({ writable: false })
  viewer.settings.set('beta.penDrawing', true)
  await viewer.ready()
  viewer.press('More note actions')
  assert.equal(viewer.control('Insert'), undefined)
  assert.equal(viewer.control('Edit drawing'), undefined)
})

test('Android toolbar and note menu open the same Insert sheet', async () => {
  const editor = editorFixture()
  await editor.ready()
  editor.keyboard.keyboardDidShow()
  editor.receive('context', { bodyFocused: true })
  editor.render()
  assert.ok(editor.control('Checklist'))
  editor.receive('noteTitleFocused')
  editor.receive('context', { bodyFocused: true, formatting: { checklist: true } })
  editor.render()
  assert.equal(editor.control('Checklist'), undefined, 'title focus hides the body tools')
  assert.ok(editor.control('Hide keyboard'))
  editor.receive('noteTitleBlur')
  editor.receive('context', { bodyFocused: false })
  editor.render()
  assert.equal(editor.control('Checklist'), undefined, 'a blurred body has no formatting tools')
  editor.receive('context', { bodyFocused: true, hasSelection: true, formatting: { bold: true, italic: 'mixed' } })
  editor.render()
  const bold = editor.control('Bold')
  const italic = editor.control('Italic (partially applied)')
  assert.equal(bold.type(bold.props).props.accessibilityState.selected, true, 'Android announces fully applied styles')
  assert.equal(italic.type(italic.props).props.accessibilityState.selected, false)
  editor.press('Bold')
  assert.equal(editor.messages.at(-1).payload.name, 'bold')
  assert.ok(editor.control('Checklist'), 'a selection keeps the preferred actions')
  editor.settings.set('editor.keyboardTools', ['heading'])
  editor.receive('context', { bodyFocused: true, formatting: { heading6: true } })
  editor.render()
  assert.equal(editor.control('Heading 6').props.selected, true)
  editor.settings.delete('editor.keyboardTools')
  editor.receive('context', { bodyFocused: true, canRedo: true })
  editor.render()
  editor.control('Undo').props.onLongPress()
  assert.equal(editor.messages.at(-1).payload.name, 'redo')
  editor.press('Redo')
  assert.equal(editor.messages.at(-1).payload.name, 'redo')

  editor.press('More editor actions')
  assert.ok(editor.control('Photo'))
  assert.equal(editor.control('Photo or file'), undefined)
  assert.ok(editor.control('Heading 1'))
  find(editor.render(), (node) => node.type === 'ActionPanel').props.onClose()
  assert.equal(editor.messages.at(-1).payload.name, 'focus')
  editor.render()
  editor.press('Insert')
  assert.equal(editor.messages.at(-1).payload.name, 'blur')
  editor.keyboard.keyboardDidHide()
  const insertPanel = () =>
    find(editor.render(), (node) => node.type === 'ActionPanel' && node.props.title === 'Insert')
  const items = ['Camera', 'Photos', 'File', 'Paste image', 'Table', 'Link to note', 'Code block', 'Math', 'Diagram']
  const insertItems = () =>
    nodes(insertPanel())
      .map((node) => node.props.label)
      .filter(Boolean)
  assert.deepEqual(insertItems(), items)
  editor.press('Table')
  assert.equal(editor.messages.at(-1).payload.name, 'table')
  assert.equal(editor.control('Photos'), undefined)

  editor.press('More note actions')
  editor.press('Insert')
  assert.deepEqual(insertItems(), items)
  assert.ok(text(insertPanel()).includes('Recent'))
  editor.press('Photos')
  await flush()
  assert.deepEqual(editor.picked, ['photo'])
  assert.equal(editor.control('Photos'), undefined)

  editor.press('More note actions')
  editor.press('Keyboard shortcuts')
  const shortcuts = find(
    editor.render(),
    (node) => node.type === 'ActionPanel' && node.props.title === 'Keyboard shortcuts'
  )
  assert.match(text(shortcuts), /Ctrl\+Shift\+9/)
  shortcuts.props.onClose()
  editor.receive('openFind')
  const search = find(editor.render(), (node) => node.type === 'TextInput' && node.props.accessibilityRole === 'search')
  assert.equal(search.props.accessibilityLabel, 'Find in note')
})

test('Android Find closes the Insert sheet and keeps the editing toolbar hidden', async () => {
  const editor = editorFixture()
  await editor.ready()
  editor.keyboard.keyboardDidShow()
  editor.receive('context', { bodyFocused: true })
  editor.render()
  editor.press('Insert')
  assert.ok(editor.control('Table'))
  assert.equal(editor.control('Checklist'), undefined)

  editor.receive('openFind')
  editor.render()
  assert.equal(editor.control('Table'), undefined)
  assert.equal(editor.control('Checklist'), undefined)
  editor.control('Find in note').props.onChangeText('ferry')
  editor.render()
  editor.press('Match case')
  editor.receive('openFind')
  editor.render()
  assert.equal(editor.control('Find in note').props.value, 'ferry')
  assert.equal(editor.messages.at(-1).payload.caseSensitive, true)
  editor.press('Close find')
  assert.deepEqual(editor.messages.at(-1), { type: 'findClose', payload: { restoreFocus: true } })
  assert.ok(editor.control('Checklist'))
})

{
  const editor = editorFixture({ writable: false })
  assert.ok(text(await editor.ready()).includes('This space is read-only on this device.'))
  editor.press('Read')
  assert.equal(editor.control('Edit').props.disabled, true)
  editor.press('More note actions')
  assert.equal(editor.control('Move'), undefined)
  assert.equal(editor.control('Pin'), undefined)
  assert.equal(editor.control('Delete'), undefined)
  assert.equal(editor.control('Duplicate'), undefined)
  assert.ok(editor.control('Version history'))
  assert.ok(editor.control('Share'))
  editor.press('Save to device')
  assert.ok(editor.control('PDF'))
  assert.equal(editor.control('Message text'), undefined)
}

{
  const outgoing = editorFixture()
  await outgoing.ready()
  outgoing.receive('openWikilink', { target: 'Ferries#boarding-times' })
  await flush()
  assert.deepEqual(outgoing.routes.at(-1), ['editor', { spaceId: S, noteId: 'ferry', scrollTo: 3, fromWikilink: true }])

  const editor = editorFixture()
  await editor.ready()
  editor.receive('openWikilink', { target: '#Boarding times' })
  const sourceRoute = editor.nav.current
  editor.setPosition({ line: 8, anchor: 32, head: 24 })
  await flush()
  const [, sameNote] = editor.routes.at(-1)
  assert.deepEqual(sameNote, { spaceId: S, noteId: N, scrollTo: 3, fromWikilink: true })
  editor.nav.current = { params: sameNote }
  editor.render()
  assert.deepEqual(editor.messages.at(-1).payload, { name: 'scrollToLine', arg: '3' })
  editor.nav.current = sourceRoute
  editor.render()
  assert.deepEqual(editor.messages.at(-1).payload, {
    name: 'restorePosition',
    arg: JSON.stringify({ line: 8, anchor: 32, head: 24 })
  })

  const imageMenu = { hash: 'image', pos: 12, removePos: 4, hasSize: true }
  editor.receive('imageMenu', imageMenu)
  assert.deepEqual(
    nodes(editor.render())
      .filter((node) => node.type === 'ActionRow')
      .map((node) => node.props.label),
    ['Copy', 'Share', 'Save to device', 'Resize', 'Reset size', 'Remove', 'Cancel']
  )
  assert.equal(editor.alerts.length, 0, 'The Android context uses the sheet')
  editor.press('Cancel')
  assert.equal(editor.control('Save to device'), undefined)
  editor.receive('imageMenu', imageMenu)
  editor.render()
  editor.press('Save to device')
  await flush()
  assert.deepEqual(editor.imageWrites, [
    ['content://folder', 'Ferry.jpg', 'image/jpeg'],
    ['content://image', 'bytes', { encoding: 'base64' }]
  ])
  assert.deepEqual(editor.alerts.at(-1), ['Image saved'])
  for (const [label, payload] of [
    ['Resize', { name: 'startImageResize', arg: '12' }],
    ['Reset size', { name: 'resetImageSize', arg: '12' }],
    ['Remove', { name: 'removeImage', arg: 'image', pos: 4 }]
  ]) {
    editor.receive('imageMenu', imageMenu)
    editor.render()
    editor.press(label)
    assert.deepEqual(editor.messages.at(-1).payload, payload)
  }
}

for (const destination of ['imageViewer', 'history', 'detailsHistory']) {
  const reader = editorFixture({ resume: 81, scrollTo: 3 })
  await reader.ready()
  if (destination === 'detailsHistory') {
    reader.press('Details')
    await flush()
  }
  reader.setPosition({ line: 12, anchor: 32, head: 24 })
  if (destination === 'imageViewer') reader.receive('openImage', { hash: 'image' })
  else if (destination === 'history') {
    reader.press('More note actions')
    reader.press('Version history')
  } else {
    assert.ok(find(reader.render(), (node) => node.type === 'NoteSheet'))
    void reader.nav.push('history', { spaceId: S, noteId: N })
  }
  await flush()
  assert.equal(reader.routes.at(-1)[0], destination === 'detailsHistory' ? 'history' : destination)
  const returned = editorFixture({ route: reader.nav.current })
  await returned.ready()
  assert.deepEqual(
    returned.messages.find(({ payload }) => payload.name === 'restorePosition')?.payload,
    { name: 'restorePosition', arg: JSON.stringify({ line: 12, anchor: 32, head: 24 }) },
    `returning from ${destination} restores the route's position`
  )
  assert.ok(!returned.messages.some(({ payload }) => payload.name === 'scrollToLine'))
}

{
  const editor = editorFixture()
  await editor.ready()
  const position = { line: 15, anchor: 84, head: 80 }
  editor.setPosition(position)
  editor.back()
  await flush()

  const reopened = editorFixture()
  await reopened.ready()
  assert.deepEqual(
    reopened.messages.find(({ payload }) => payload.name === 'restorePosition')?.payload,
    { name: 'restorePosition', arg: JSON.stringify(position) },
    'reopening a note restores the source line and selection'
  )
  const search = editorFixture({ scrollTo: 9, fromWikilink: false })
  await search.ready()
  assert.deepEqual(search.messages.find(({ payload }) => payload.name === 'scrollToLine')?.payload, {
    name: 'scrollToLine',
    arg: '9'
  })
  assert.ok(!search.messages.some(({ payload }) => payload.name === 'restorePosition'), 'a search jump wins')
}

for (const action of ['Share', 'Save to device', 'Duplicate', 'Details']) {
  const journaledBody = '# Last edit'
  const commit = Promise.withResolvers()
  const editor = editorFixture({ journaledBody, commitGate: commit.promise })
  await editor.ready()
  editor.receive('localUpdate', { updateB64: 'journaled' })
  editor.press('More note actions')
  editor.press(action)
  if (action === 'Share' || action === 'Save to device') {
    const sharing = action === 'Share'
    for (const label of ['PDF', 'Markdown', 'Plain text']) assert.ok(editor.control(label))
    assert.equal(Boolean(editor.control('Message text')), sharing)
    assert.ok(!editor.calls.some(([method, params]) => method === 'notes.get' && params.commitPending))
    editor.press(sharing ? 'Message text' : 'Markdown')
  }
  await flush()
  assert.ok(editor.calls.some(([method, params]) => method === 'notes.get' && params.commitPending))
  assert.deepEqual(editor.sharedCopies, [])
  assert.ok(!editor.calls.some(([method]) => method === 'notes.createText'))
  assert.ok(!nodes(editor.render()).some((node) => node.type === 'NoteSheet'))
  commit.resolve()
  await flush()
  if (action === 'Duplicate') {
    assert.equal(editor.calls.find(([method]) => method === 'notes.createText')[1].text, journaledBody)
  } else if (action === 'Details') {
    assert.ok(find(editor.render(), (node) => node.type === 'NoteSheet'))
  } else {
    assert.deepEqual(editor.sharedCopies, ['Trip to Lisbon\n\n' + journaledBody])
  }
}

{
  const editor = editorFixture({ initialMode: 'reading', scrollTo: 3 })
  await editor.ready()
  const commands = editor.messages.map(({ payload }) => payload.name)
  const reading = commands.indexOf('mode:reading')
  assert.ok(reading >= 0 && commands.indexOf('scrollToLine') > reading)
}

console.log('editor chrome preserves note actions and sends reading, find, typography and formatting commands')

{
  const memory = new Map()
  const editor = editorFixture({ defaultView: 'reading', memory })
  await editor.ready()
  assert.ok(editor.control('Edit'))
  const typography = find(editor.press('Typography'), (n) => n.type === 'TypographySheet').props
  assert.equal(typography.view, 'reading')
  typography.onViewChange('source')
  assert.equal(find(editor.render(), (n) => n.type === 'TypographySheet').props.view, 'source')
  assert.ok(editor.messages.some(({ payload }) => payload.name === 'mode:source'))
  const reopened = editorFixture({ defaultView: 'reading', memory })
  await reopened.ready()
  assert.ok(reopened.messages.some(({ payload }) => payload.name === 'mode:source'))
  reopened.press('Read')
  reopened.press('Edit')
  assert.ok(reopened.messages.some(({ payload }) => payload.name === 'mode:live'))

  const jump = editorFixture({ defaultView: 'reading', initialMode: 'reading', scrollTo: 4, fromWikilink: false })
  await jump.ready()
  assert.ok(jump.control('Read'))
  assert.deepEqual(jump.messages.find(({ payload }) => payload.name === 'scrollToLine').payload, {
    name: 'scrollToLine',
    arg: '4'
  })
}

test('Android toolbar honors saved order and offers actions that do not fit in overflow', async () => {
  const editor = editorFixture()
  await editor.ready()
  editor.keyboard.keyboardDidShow()
  editor.receive('context', { bodyFocused: true })
  const tools = ['numbered', 'bold', 'italic', 'highlight', 'link', 'strike']
  editor.settings.set('editor.keyboardTools', [...tools, 'invalid', 'bold'])
  const labels = ['Numbered list', 'Bold', 'Italic', 'Highlight', 'Link']
  const accessory = find(editor.render(), (node) => node.props.horizontal && node.type === 'ScrollView')
  assert.deepEqual(
    accessory.props.children.map((node) => node.props.label),
    ['Insert', ...labels, 'More editor actions']
  )
  for (const [index, label] of labels.entries()) {
    editor.press(label)
    assert.equal(editor.messages.at(-1).payload.name, tools[index])
  }
  editor.receive('context', { bodyFocused: true, hasSelection: true })
  editor.render()
  assert.ok(editor.control('Numbered list'))
  assert.equal(editor.control('Strike'), undefined)
  editor.press('More editor actions')
  editor.press('Strike')
  assert.equal(editor.messages.at(-1).payload.name, 'strike')
})

{
  const editor = editorFixture()
  await editor.ready()
  editor.press('More note actions')
  assert.equal(editor.control('Keep my place').props.icon, 'Bookmark')
  editor.press('Keep my place')
  assert.equal(editor.messages.at(-1).payload.name, 'getKeptPosition')
  editor.receive('keptPosition', { line: 3, excerpt: 'Boarding times' })
  const place = { spaceId: S, noteId: N, title: 'Trip to Lisbon', excerpt: 'Boarding times', line: 3, keptAt: 6 }
  assert.deepEqual(editor.kept(), place)
  assert.deepEqual(editor.toasts, ['Place kept'])
  editor.press('More note actions')
  editor.press('Forget kept place')
  assert.equal(editor.kept(), null)

  for (let visit = 0; visit < 2; visit++) {
    const resumed = editorFixture({
      initialMode: 'source',
      resume: place.keptAt,
      scrollTo: place.line,
      savedPlace: place
    })
    await resumed.ready()
    const commands = resumed.messages.map(({ payload }) => payload.name)
    assert.ok(commands.includes('mode:reading'))
    assert.ok(commands.indexOf('scrollToLine') > commands.indexOf('mode:reading'))
    resumed.render()
    assert.equal(resumed.messages.filter(({ payload }) => payload.name === 'scrollToLine').length, 1)
    resumed.press('More note actions')
    resumed.press('Delete')
    resumed.alerts
      .at(-1)[2]
      .find((button) => button.text === 'Delete')
      .onPress()
    await flush()
    assert.equal(resumed.kept(), null)
  }
}

{
  const openPicker = async (editor, target) => {
    editor.render()
    await flush()
    editor.render()
    assert.equal(editor.control('Change destination').props.accessibilityHint, 'Family › Travel › Portugal · Shared')
    await editor.ready()
    assert.ok(editor.control('Read'), 'Drafts open Live even with a Reading default')
    assert.ok(editor.messages.some(({ type }) => type === 'focus'))
    editor.press('Change destination')
    await flush()
    editor.render()
    assert.equal(editor.control('Read only'), undefined)
    assert.equal(editor.control('Viewer space'), undefined)
    editor.press(target)
    await flush()
    editor.render()
  }
  const options = { draft: true, focus: 'body', untitled: true, defaultView: 'reading' }
  const cancel = editorFixture(options)
  await openPicker(cancel, 'Family')
  cancel.press('Cancel')
  assert.equal(
    cancel.messages.filter(({ type }) => type === 'focus').length,
    2,
    'closing the picker refocuses the draft'
  )
  cancel.focusRequests.length = 0
  cancel.sheetTimers.at(-1)()
  assert.deepEqual(cancel.focusRequests, ['keyboard', 'page'], 'and reopens the keyboard once the sheet is gone')
  assert.ok(!cancel.calls.some(([method]) => method === 'notes.move'))

  const editor = editorFixture(options)
  await openPicker(editor, 'Family')
  editor.press('Select Travel')
  assert.ok(!editor.calls.some(([method]) => method === 'notes.move'))
  editor.press('Use this folder')
  await new Promise(setImmediate)
  editor.render()
  assert.deepEqual(
    editor.calls.find(([method]) => method === 'notes.move'),
    ['notes.move', { spaceId: S, noteId: N, folderId: 'parent' }]
  )
  assert.equal(editor.control('Change destination').props.accessibilityHint, 'Family › Travel · Shared')
  assert.equal(editor.toasts.at(-1), 'Destination set to Family › Travel')
  assert.equal(editor.noteDestinations.get(S), 'parent')
  assert.equal(editor.messages.filter(({ type }) => type === 'focus').length, 2)
  editor.receive('draftState', { hasText: true, firstLine: 'First ferry' })
  editor.render()
  assert.ok(editor.scripts.at(-1).includes('"title":"First ferry"'), 'WebView shows the generated title immediately')
  assert.equal(editor.control('Change destination'), undefined)
  editor.titleTimers.at(-1)()
  await new Promise(setImmediate)
  assert.deepEqual(
    editor.calls.find(([method]) => method === 'notes.rename'),
    ['notes.rename', { spaceId: S, noteId: N, name: 'First ferry' }]
  )

  for (const failDelete of [false, true]) {
    const transfer = editorFixture({ ...options, failDelete })
    await openPicker(transfer, 'Personal')
    transfer.press('Select Inbox')
    transfer.press('Use this folder')
    await new Promise(setImmediate)
    assert.ok(
      transfer.calls.some(
        ([method, p]) =>
          method === 'notes.createText' && p.spaceId === 'other' && p.folderId === 'inbox' && p.text === ''
      )
    )
    const deletes = transfer.calls.filter(([method]) => method === 'notes.deleteEmpty' || method === 'notes.delete')
    assert.deepEqual(deletes[0], ['notes.deleteEmpty', { spaceId: S, noteId: N }])
    if (failDelete) {
      assert.deepEqual(deletes[1], ['notes.deleteEmpty', { spaceId: 'other', noteId: 'replacement' }])
      assert.equal(transfer.routes.length, 0)
      assert.equal(transfer.noteDestinations.has('other'), false)
    } else {
      assert.deepEqual(transfer.routes, [
        [
          'replace',
          'editor',
          {
            spaceId: 'other',
            noteId: 'replacement',
            draft: true,
            focus: 'body'
          }
        ]
      ])
      assert.equal(transfer.toasts.at(-1), 'Destination set to Personal › Inbox')
      assert.equal(transfer.noteDestinations.get('other'), 'inbox')
    }
  }

  for (const keepReplacementDraft of [false, true]) {
    const savedPlace = { spaceId: S, noteId: N, title: 'Untitled', excerpt: '', line: 1, keptAt: 1 }
    const conflict = editorFixture({ ...options, savedPlace, keepOriginalDraft: true, keepReplacementDraft })
    await openPicker(conflict, 'Personal')
    conflict.press('Select Inbox')
    conflict.press('Use this folder')
    await new Promise(setImmediate)
    assert.deepEqual(
      conflict.calls.filter(([method]) => method === 'notes.deleteEmpty' || method === 'notes.delete'),
      [
        ['notes.deleteEmpty', { spaceId: S, noteId: N }],
        ['notes.deleteEmpty', { spaceId: 'other', noteId: 'replacement' }]
      ]
    )
    assert.equal(conflict.routes.length, 0, 'the original stays open when a peer edit blocks cleanup')
    assert.equal(conflict.toasts.length, 0, 'the editor does not report a successful transfer')
    assert.deepEqual(conflict.kept(), savedPlace, 'the original reading position is preserved')
    assert.match(conflict.alerts.at(-1)[1], /original draft was kept/)
    assert.equal(conflict.alerts.at(-1)[1].includes('Personal › Inbox'), keepReplacementDraft)
    if (keepReplacementDraft) assert.match(conflict.alerts.at(-1)[1], /was also kept because it has edits/)
  }
  const failed = editorFixture({ ...options, missingReplacement: true })
  await openPicker(failed, 'Personal')
  failed.press('Select Inbox')
  failed.press('Use this folder')
  await flush()
  assert.ok(failed.calls.some(([method]) => method === 'notes.createText'))
  assert.ok(failed.calls.some(([method, params]) => method === 'notes.list' && params.folderId === 'inbox'))
  assert.ok(
    !failed.calls.some(([method]) => method === 'notes.deleteEmpty' || method === 'notes.delete'),
    'a rejected replacement keeps the original'
  )
  assert.equal(failed.routes.length, 0)

  const demoted = editorFixture(options)
  await demoted.ready()
  demoted.setRole('viewer')
  demoted.event('space.changed', { spaceId: S })
  await flush()
  demoted.render()
  assert.equal(demoted.control('Change destination'), undefined)
  demoted.press('More note actions')
  for (const action of ['Move', 'Duplicate', 'Rename', 'Delete']) assert.equal(demoted.control(action), undefined)
}

// Exercise the live backend subscription and every tab against the same note data.
{
  const attachmentHash = 'a'.repeat(64)
  const fileHash = 'b'.repeat(64)
  let versions
  const calls = []
  const navigations = []
  const timers = []
  const clipboard = []
  let receive
  let noteBody = [
    'Intro',
    '## Before we leave',
    'See [[Ferry timetable#Morning sailings|Ferry timetable]].',
    '### Ferry times',
    '~~~',
    '# Not a heading',
    '~~~',
    '![Boarding pass](attachment:' + attachmentHash + ')',
    '[Timetable PDF](attachment:' + fileHash + ')'
  ].join('\n')
  const nav = {
    push: (...args) => navigations.push(['push', ...args]),
    replace: (...args) => navigations.push(['replace', ...args])
  }
  const now = Date.now()
  const note = { noteId: N, name: 'Trip', folderId: 'portugal', updatedAt: now, updatedBy: 'Tablet' }
  const folderData = [
    { folderId: 'travel', name: 'Travel', parentId: null },
    { folderId: 'portugal', name: 'Portugal', parentId: 'travel' }
  ]
  let writable = true
  let conflict = false
  versions = [{ versionId: 'v1', kind: 'restore', createdAt: now, deviceName: 'Tablet' }]
  const call = async (method, args) => {
    calls.push([method, args])
    switch (method) {
      case 'notes.get':
        if (args.noteId === 'ferry') return { body: 'Schedules\n\n## Morning sailings' }
        return { ...note, body: noteBody }
      case 'notes.updateText':
        assert.equal(typeof args.expectedText, 'string')
        if (conflict) noteBody += '\n## Peer edit'
        if (args.expectedText !== noteBody) throw Object.assign(new Error('Note changed'), { code: 'CONFLICT' })
        noteBody = args.text
        return {}
      case 'spaces.list':
        return [{ spaceId: S, writable, kind: 'shared' }]
      case 'folders.list':
        return folderData
      case 'notes.backlinks':
        return [{ noteId: 'backlink', name: 'Places to eat', excerpt: 'Take this route again.' }]
      case 'attachments.list':
        return [
          { hash: attachmentHash, name: 'Boarding pass', mime: 'image/png' },
          { hash: fileHash, name: 'Timetable PDF', mime: 'application/pdf' }
        ]
      case 'notes.history':
        return versions
      case 'members.list':
        return { persons: [{ personId: 'you', role: 'admin', displayName: 'Sam', isMe: true, owner: true }] }
      case 'notes.list':
        return [{ noteId: 'ferry', name: 'Ferry Timetable' }]
      default:
        assert.fail('Unexpected call to ' + method)
    }
  }
  const hook = component(
    '../src/components/noteinfo/useNoteInfo.ts',
    {
      'react-native': {
        Alert: { alert: (...args) => clipboard.push(args) },
        Share: { share: async (data) => clipboard.push(data) }
      },
      'expo-sharing': {},
      'expo-file-system': {},
      b4a: {},
      '../../api': {
        call,
        onEvent(listener) {
          receive = listener
          return () => {
            receive = undefined
          }
        }
      },
      '../../canWrite': { canWrite },
      '../../noteActions': makeNoteActions(call),
      '../../format': { formatRelativeTime: () => '12 min ago' },
      '../../labels': { userMessage: (error) => String(error) },
      '../../nav': { useNav: () => nav },
      '@peernotes/shared/note-info': markdown,
      './noteInfoEvents': { isNoteInfoEvent },
      './attachmentFileName': { attachmentFileName },
      setInterval: () => assert.fail('Details must not poll for Markdown'),
      setTimeout: (callback, ms) => {
        assert.equal(ms, 750)
        return timers.push(callback)
      }
    },
    'useNoteInfo'
  )
  const getInfo = () => hook.render({ spaceId: S, noteId: N })
  getInfo()
  const cleanups = hook.effects()
  await flush()

  let info = getInfo()
  const colors = {}
  const mocks = {
    'react-native': {
      Alert: { alert: (...args) => clipboard.push(args) },
      Modal: 'Modal',
      ScrollView: 'ScrollView',
      StyleSheet: { create: (styles) => styles, hairlineWidth: 1 },
      Text: 'Text',
      TouchableOpacity: 'TouchableOpacity',
      View: 'View',
      useWindowDimensions: () => ({ fontScale: 2 })
    },
    'react-native-safe-area-context': { SafeAreaView: 'SafeAreaView' },
    'lucide-react-native': {},
    '../../sheetState': sheetState,
    '../../theme': { useTheme: () => ({ colors }) },
    '../../nav': { useNav: () => nav },
    './useNoteInfo': { useNoteInfo: () => info },
    './NoteInfoRows': {
      AttachmentRow: 'AttachmentRow',
      DetailRow: 'DetailRow',
      Empty: 'Empty',
      HistoryRow: 'HistoryRow',
      LinkRow: 'LinkRow',
      OutlineRow: 'OutlineRow',
      SectionTitle: 'SectionTitle',
      TextButton: 'TextButton',
      styles: {}
    }
  }
  const renderPanel = component('../src/components/noteinfo/NoteInfoPanel.tsx', mocks, 'NoteInfoPanel')
  const render = () => renderPanel.render({ spaceId: S, noteId: N, onToggleExpand() {}, onClose() {} })
  const press = (tree, label) => find(tree, (node) => node.props.accessibilityLabel === label).props.onPress()
  const row = (tree, name, test = () => true) => find(tree, (node) => node.type === name && test(node.props)).props
  const select = (tab) => {
    press(render(), tab)
    return render()
  }

  let tree = render()
  assert.equal(
    find(tree, (node) => node.props.accessibilityLabel === 'Outline').props.accessibilityState.selected,
    true
  )
  assert.equal(
    find(tree, (node) => node.props.accessibilityLabel === 'Expand details').props.accessibilityState.expanded,
    false
  )
  assert.deepEqual(
    info.headings.map(({ line, text }) => [line, text]),
    [
      [2, 'Before we leave'],
      [4, 'Ferry times']
    ]
  )
  const heading = row(tree, 'OutlineRow', (props) => props.heading.line === 4)
  assert.equal(heading.indent, 1)
  heading.onPress(heading.heading.line)
  assert.deepEqual(navigations.pop(), ['push', 'editor', { spaceId: S, noteId: N, scrollTo: 4 }])

  tree = select('Links')
  const outgoing = row(tree, 'LinkRow', (props) => props.item.direction === 'out')
  assert.equal(outgoing.item.excerpt, 'See Ferry timetable.')
  await outgoing.onPress(outgoing.item)
  assert.deepEqual(navigations.pop(), [
    'push',
    'editor',
    { spaceId: S, noteId: 'ferry', scrollTo: 3, fromWikilink: true }
  ])
  assert.equal(row(tree, 'LinkRow', (props) => props.item.direction === 'in').item.excerpt, 'Take this route again.')
  const image = row(tree, 'AttachmentRow')
  assert.equal(image.writable, true)
  image.onOpen(image.attachment)
  assert.deepEqual(navigations.pop(), ['push', 'imageViewer', { spaceId: S, hash: attachmentHash }])

  tree = select('History')
  const revision = row(tree, 'HistoryRow')
  revision.onPress(revision.version.versionId)
  assert.deepEqual(navigations.pop(), ['push', 'revision', { spaceId: S, noteId: N, versionId: 'v1' }])
  const seeAll = row(tree, 'TextButton', (props) => props.label === 'See all')
  seeAll.onPress()
  assert.deepEqual(navigations.pop(), ['push', 'history', { spaceId: S, noteId: N }])

  tree = select('Info')
  assert.ok(find(tree, (node) => node.props.label === 'Words').props.value > 0)
  assert.equal(find(tree, (node) => node.props.label === 'Owner').props.value, 'You')
  assert.equal(find(tree, (node) => node.props.label === 'Edited').props.value, '12 min ago')
  assert.equal(row(tree, 'DetailRow', (props) => props.label === 'Folder').value, 'Travel › Portugal')
  assert.equal(row(tree, 'AttachmentRow').attachment.hash, attachmentHash)
  for (const label of ['Move', 'Delete', 'Share', 'Save to device']) {
    assert.ok(nodes(tree).every((node) => node.props.label !== label && node.props.accessibilityLabel !== label))
  }

  assert.equal(calls.filter(([method, args]) => method === 'notes.get' && args.noteId === N).length, 1)
  tree = select('Links')
  const file = row(tree, 'AttachmentRow', (props) => props.attachment.hash === fileHash)
  await file.onRemove(fileHash)
  assert.ok(!noteBody.includes(fileHash))
  assert.ok(noteBody.includes(attachmentHash))
  await image.onRemove(attachmentHash)
  info = getInfo()
  assert.equal(info.attachments.length, 0)
  receive('presence.update', { spaceId: S, noteId: N })
  assert.equal(timers.length, 0)
  noteBody = '## Remote edit'
  writable = false
  versions = []
  receive('note.remoteUpdate', { spaceId: S, noteId: N })
  assert.equal(timers.length, 1)
  timers.pop()()
  await flush()
  info = getInfo()
  assert.equal(calls.filter(([method, args]) => method === 'notes.get' && args.noteId === N).length, 6)
  assert.deepEqual(
    info.headings.map(({ text }) => text),
    ['Remote edit']
  )
  assert.equal(info.attachments.length, 0)
  assert.equal(row(select('History'), 'Empty').children[0], 'No versions yet.')
  writable = true
  noteBody = `## Current heading\n![Photo](attachment:${attachmentHash})`
  receive('space.changed', { spaceId: S })
  timers.pop()()
  await flush()
  conflict = true
  await getInfo().removeAttachment(attachmentHash)
  assert.ok(noteBody.includes(attachmentHash), 'a concurrent peer edit prevents the stale replacement')
  assert.ok(
    getInfo().headings.some(({ text }) => text === 'Peer edit'),
    'Details refetches the concurrent edit'
  )
  cleanups.forEach((cleanup) => cleanup())
  assert.equal(receive, undefined)
}

test('Details reserves editor width starting at 600 dp and releases it on close', async () => {
  for (const windowWidth of [600, 599]) {
    const editor = editorFixture({ windowWidth })
    await editor.ready()
    editor.press('More note actions')
    editor.press('Details')
    await flush()
    let tree = editor.render()
    const editorWidthReserved = () =>
      find(tree, (node) => node.type === 'KeyboardAvoidingView').props.style.find((style) => style?.marginRight)
        ?.marginRight ?? 0
    assert.equal(editorWidthReserved(), windowWidth === 600 ? 320 : 0)
    assert.equal(
      find(tree, (node) => node.type === 'KeyboardAvoidingView').props.importantForAccessibility,
      windowWidth === 600 ? 'auto' : 'no-hide-descendants'
    )
    const details = find(tree, (node) => node.type === 'NoteSheet')
    assert.equal(details.props.docked, windowWidth === 600)
    details.props.onClose()
    tree = editor.render()
    assert.equal(editorWidthReserved(), 0)
  }
})

test('Android reopens a note with its wrapped code blocks', async (t) => {
  t.after(screenMemory.__resetScreenMemory)
  const editor = editorFixture()
  await editor.ready()
  editor.receive('codeWrap', { line: 5, wrapped: true })
  editor.receive('codeWrap', { line: 10, wrapped: true })
  editor.receive('codeWrap', { line: 5, wrapped: false })
  const position = { line: 10, anchor: 32, head: 24 }
  editor.setPosition(position)
  await editor.beforePop()

  const reopened = editorFixture()
  await reopened.ready()
  const open = reopened.messages.find(({ type }) => type === 'open')
  assert.deepEqual(open.payload.wrappedCodeLines, [10])
  assert.deepEqual(reopened.messages.find(({ payload }) => payload.name === 'restorePosition')?.payload, {
    name: 'restorePosition',
    arg: JSON.stringify(position)
  })
})
