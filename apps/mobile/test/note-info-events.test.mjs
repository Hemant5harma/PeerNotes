// C10 regression: the Note info panel reloads only on backend events that
// can change what it shows — remote updates of this note, changes inside this
// space, and space-list changes. Everything else (presence, other notes,
// other spaces) must not trigger a reload.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'
import ts from 'typescript'
import { isNoteInfoEvent } from '../src/components/noteinfo/noteInfoEvents.ts'
import * as formatToolbar from '../../../packages/shared/src/format-toolbar.ts'
import { compile, component, find, flush, nodes, read, text } from './component-harness.mjs'

import * as markdown from '../../../packages/shared/src/note-info.ts'
import * as sheetState from '../src/sheetState.ts'
import * as folderTree from '../src/folderTree.ts'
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
    'react-native': {},
    'expo-clipboard': {},
    'expo-file-system': {},
    'expo-file-system/legacy': {},
    'expo-sharing': {},
    '@peernotes/shared/note-info': markdown,
    './api': { call },
    ...mocks
  })
}

{
  const shared = []
  class ExportFile {
    uri = 'file://export-note1.md'
    exists = false
    create() {
      shared.push('create')
    }
    write(content) {
      shared.push(content)
    }
  }
  const actions = makeNoteActions(async () => ({ name: 'Ferries', body: '# Morning trips' }), {
    'react-native': { Share: { share: (data) => shared.push(data) } },
    'expo-file-system': { File: ExportFile, Paths: { cache: 'file://cache' } },
    'expo-sharing': { shareAsync: (...args) => shared.push(args) }
  })
  await actions.shareNoteCopy(S, N, false)
  await actions.shareNoteCopy(S, N, true)
  assert.deepEqual(shared, [
    { title: 'Ferries', message: 'Ferries\n\n# Morning trips' },
    'create',
    'Ferries\n\n# Morning trips',
    ['file://export-note1.md', { mimeType: 'text/markdown', dialogTitle: 'Ferries' }]
  ])
}

function editorFixture({ writable = true, solo = false, untitled = false, focus, initialMode, scrollTo } = {}) {
  const note = {
    noteId: N,
    name: untitled ? 'Untitled' : 'Trip to Lisbon',
    body: untitled ? '' : 'First ferry\n\n## Boarding times',
    folderId: 'child'
  }
  const folders = [
    { folderId: 'parent', name: 'Travel', parentId: null },
    { folderId: 'child', name: 'Portugal', parentId: 'parent' }
  ]
  const calls = []
  const messages = []
  const scripts = []
  const routes = []
  const alerts = []
  const keyboard = {}
  const settings = new Map()
  const theme = {
    colors: new Proxy({}, { get: (_, name) => name }),
    fonts: { writing: 'serif', mono: 'monospace' }
  }
  let back
  let rejectNextUpdate = true
  const nav = {
    current: { params: { spaceId: S, noteId: N, focus, scrollTo, fromWikilink: scrollTo !== undefined } },
    push: (...args) => routes.push(args),
    reset: (...args) => routes.push(args),
    pop: () => routes.push(['back'])
  }
  const imageWrites = []
  const call = async (method, params) => {
    calls.push([method, params])
    if (method === 'notes.get') {
      return params.noteId === N ? note : { body: 'Schedule\n\n## Boarding times', name: 'Ferries' }
    }
    if (method === 'spaces.list') return [{ spaceId: S, name: 'Family', writable }]
    if (method === 'folders.list') return folders
    if (method === 'notes.list') return [{ noteId: 'ferry', name: 'Ferries' }]
    if (method === 'attachment.get') return { mime: 'image/jpeg', name: 'Ferry.jpg', data: 'bytes' }
    if (method === 'sync.status') return [{ spaceId: S, state: solo ? 'solo' : 'up-to-date' }]
    if (method === 'notes.update' && rejectNextUpdate) {
      rejectNextUpdate = false
      throw new Error('Storage full')
    }
  }
  const Alert = { alert: (...args) => alerts.push(args) }
  const noteActions = makeNoteActions(call, {
    'react-native': { Platform: { OS: 'android' } },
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
  const screen = component('../src/screens/Editor.tsx', {
    'react-native': {
      ActivityIndicator: 'ActivityIndicator',
      Alert: { alert: (...args) => alerts.push(args) },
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
      ToastAndroid: { show() {} },
      View: 'View',
      StyleSheet: { create: (styles) => styles },
      useWindowDimensions: () => ({ width: 360, height: 800, fontScale: 1.3 })
    },
    'react-native-safe-area-context': {
      SafeAreaView: 'SafeAreaView',
      useSafeAreaInsets: () => ({ bottom: 24 })
    },
    'react-native-webview': { WebView: 'WebView' },
    'expo-file-system': { File: class {}, Paths: {} },
    'expo-file-system/legacy': {},
    'expo-clipboard': {},
    'expo-sharing': {},
    'expo-image-picker': {},
    'expo-document-picker': {},
    'expo-haptics': { impactAsync: async () => {}, ImpactFeedbackStyle: { Light: 'light' } },
    'lucide-react-native': new Proxy({}, { get: (_, name) => name }),
    b4a: { from: Buffer.from, toString: (data, encoding) => data.toString(encoding) },
    '@peernotes/shared/format-toolbar': formatToolbar,
    '../api': { call },
    '../editor/pasteImage': {},
    '../components/NoteSheet': { NoteSheet: 'NoteSheet' },
    '../components/NoteActionsSheet': {
      NoteActionsSheet: 'NoteActionsSheet',
      ActionPanel: 'ActionPanel',
      ActionRow: 'ActionRow'
    },
    '../components/TypographySheet': { TypographySheet: 'TypographySheet' },
    '../noteActions': noteActions,
    '../generated/editorHtml': { __esModule: true, default: '<html></html>' },
    '../hooks/useBackendEvent': { useBackendEvent() {} },
    '../lifecycle': { registerFlush() {} },
    '../labels': { saveLabels: { editing: 'Editing…', saving: 'Saving…' }, userMessage: (err) => err.message },
    '../nav': {
      useBeforePop() {},
      useBackHandler: (fn) => {
        back = fn
      },
      useNav: () => nav
    },
    '../sheetState': {
      editorChromeLayer: ({ sheetOpen, menuOpen }) => (sheetOpen ? 'sheet' : menuOpen ? 'menu' : 'none')
    },
    '../screenMemory': { getEditorMode: () => initialMode, markScrollApplied: () => true, setEditorMode() {} },
    '../settings': { useSetting: (key, fallback) => [settings.get(key) ?? fallback] },
    '../account': { useAccountStatus: () => ({ status: null }) },
    '../theme': { useTheme: () => theme }
  })
  let tree
  let actions
  let wasOpen = false
  const control = (label) =>
    nodes([tree, actions]).find((node) => (node.props.accessibilityLabel ?? node.props.label) === label)
  const web = () => find(tree, (node) => node.type === 'WebView')
  const receive = (type, payload = {}) =>
    web().props.onMessage({ nativeEvent: { data: JSON.stringify({ type, payload }) } })
  const render = () => {
    tree = screen.render()
    screen.effects()
    const props = find(tree, (node) => node.type === 'NoteActionsSheet').props
    if (props.note && !wasOpen)
      openActions = component('../src/components/NoteActionsSheet.tsx', sheetMocks, 'OpenNoteActions', true)
    actions = props.note ? openActions.render(props) : null
    if (actions?.type.name === 'MoveNotePicker') {
      actions = movePicker.render(actions.props)
      movePicker.effects()
    }
    wasOpen = Boolean(props.note)
    return tree
  }
  const ready = async () => {
    render()
    await flush()
    render()
    web().props.ref.current = {
      injectJavaScript: (code) => {
        const match = code.match(/__pnReceive\((".*")\);true;$/)
        if (!match) {
          new vm.Script(code)
          scripts.push(code)
          return
        }
        const message = JSON.parse(JSON.parse(match[1]))
        messages.push(message)
        if (message.payload?.name === 'flush') queueMicrotask(() => receive('flushed'))
      }
    }
    receive('ready')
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
    imageWrites,
    ready,
    press,
    control,
    receive,
    calls,
    messages,
    routes,
    keyboard,
    settings,
    scripts,
    alerts,
    web,
    back: () => back()
  }
}

{
  const editor = editorFixture({ untitled: true, focus: 'body' })
  await editor.ready()
  assert.ok(editor.scripts.some((script) => script.includes('"focusTitle":false')))
  assert.deepEqual(
    editor.messages.filter(({ type }) => type === 'focus'),
    [{ type: 'focus', payload: {} }]
  )
  editor.settings.set('appearance.margins', 24)
  editor.render()
  assert.equal(editor.messages.filter(({ type }) => type === 'focus').length, 1)
}

{
  const editor = editorFixture({ untitled: true })
  const tree = await editor.ready()
  assert.ok(text(tree).includes('Family › Travel › Portugal'))
  assert.ok(text(tree).includes('Saved here'))
  assert.equal(editor.web().props.textZoom, 130)
  assert.ok(editor.scripts.some((script) => script.includes('"focusTitle":true')))
  editor.receive('noteTitleFocused')
  editor.receive('noteTitleInput', { title: 'Lisbon itinerary' })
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
  assert.deepEqual(editor.messages.at(-1), { type: 'find', payload: { query: 'ferry', direction: 'none' } })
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
  assert.deepEqual(editor.routes.at(-1), ['home', { openLibrary: true }])
  assert.equal(find(editor.press('Details'), (node) => node.type === 'NoteSheet').props.noteId, N)
}

{
  const editor = editorFixture({ solo: true })
  assert.ok(text(await editor.ready()).includes('Only on this device'))
  editor.receive('localUpdate', { updateB64: 'draft' })
  await flush()
  assert.ok(text(editor.render()).includes('Save failed · Retry'))
  editor.press('Save failed. Retry saving')
  await flush()
  assert.ok(text(editor.render()).includes('Only on this device'))
  assert.deepEqual(
    editor.calls.filter(([method]) => method === 'notes.update').map(([, params]) => params.update),
    ['draft', 'draft']
  )
  editor.press('More note actions')
  for (const label of ['Version history', 'Details', 'Share a copy', 'Export Markdown', 'Rename', 'Duplicate']) {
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

{
  const editor = editorFixture()
  await editor.ready()
  editor.keyboard.keyboardDidShow({ endCoordinates: { height: 304 } })
  editor.render()
  assert.ok(editor.control('Checklist'))
  assert.ok(editor.control('Photo'))
  assert.equal(editor.control('Photo or file'), undefined)
  editor.receive('context', { hasSelection: true })
  editor.render()
  editor.press('Bold')
  assert.equal(editor.messages.at(-1).payload.name, 'bold')
  assert.equal(editor.control('Checklist'), undefined)
  editor.receive('context', { canRedo: true })
  editor.render()
  editor.control('Undo (long-press for redo)').props.onLongPress()
  assert.equal(editor.messages.at(-1).payload.name, 'redo')
  // + blurs the WebView so the keyboard really closes (Keyboard.dismiss alone
  // leaves the WebView focused and the panel hidden behind the keyboard).
  editor.press('More options')
  assert.equal(editor.messages.at(-1).payload.name, 'blur')
  editor.keyboard.keyboardDidHide()
  editor.render()
  assert.ok(editor.control('Heading 1'))
  // Choosing an insert runs it and hands focus back to the note.
  editor.press('Table')
  assert.deepEqual(
    editor.messages.slice(-2).map((m) => m.payload.name),
    ['table', 'focus']
  )
  editor.render()
  assert.equal(editor.control('Heading 1'), undefined)
  // The panel remembers recent inserts; Back closes it.
  editor.keyboard.keyboardDidShow({ endCoordinates: { height: 304 } })
  editor.render()
  editor.press('More options')
  editor.keyboard.keyboardDidHide()
  editor.render()
  assert.ok(text(editor.render()).includes('Recent'))
  assert.equal(editor.back(), true)
  editor.render()
  assert.equal(editor.control('Heading 1'), undefined)
}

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
}

{
  const editor = editorFixture()
  await editor.ready()
  editor.receive('openWikilink', { target: 'Ferries#boarding-times' })
  await flush()
  assert.deepEqual(editor.routes.at(-1), ['editor', { spaceId: S, noteId: 'ferry', scrollTo: 3, fromWikilink: true }])

  editor.receive('openWikilink', { target: '#Boarding times' })
  await flush()
  const [, sameNote] = editor.routes.at(-1)
  assert.deepEqual(sameNote, { spaceId: S, noteId: N, scrollTo: 3, fromWikilink: true })
  editor.nav.current = { params: sameNote }
  editor.render()
  assert.deepEqual(editor.messages.at(-1).payload, { name: 'scrollToLine', arg: '3' })

  const imageMenu = { hash: 'image', pos: 12, hasSize: true }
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
    ['Remove', { name: 'removeImage', arg: 'image' }]
  ]) {
    editor.receive('imageMenu', imageMenu)
    editor.render()
    editor.press(label)
    assert.deepEqual(editor.messages.at(-1).payload, payload)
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
  versions = [{ versionId: 'v1', kind: 'restore', createdAt: now, deviceName: 'Tablet' }]
  const call = async (method, args) => {
    calls.push([method, args])
    switch (method) {
      case 'notes.get':
        if (args.noteId === 'ferry') return { body: 'Schedules\n\n## Morning sailings' }
        return { ...note, body: noteBody }
      case 'notes.updateText':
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
      '../../noteActions': makeNoteActions(call),
      '../../format': { formatRelativeTime: () => '12 min ago' },
      '../../labels': { userMessage: (error) => String(error) },
      '../../nav': { useNav: () => nav },
      '@peernotes/shared/note-info': markdown,
      './noteInfoEvents': { isNoteInfoEvent },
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
  for (const label of ['Move', 'Delete', 'Share a copy', 'Export Markdown']) {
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
  cleanups.forEach((cleanup) => cleanup())
  assert.equal(receive, undefined)
}
