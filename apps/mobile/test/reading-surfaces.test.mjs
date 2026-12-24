import assert from 'node:assert/strict'
import * as ink from '../../../packages/shared/src/ink.ts'
import { test } from 'node:test'
import { compile, component, find, flush, nodes, read, text } from './component-harness.mjs'
import { flattenFolders } from '../src/folderTree.ts'
import { getTodayDate, setTodayDate } from '../src/screenMemory.ts'
import * as markdown from '../../../packages/shared/src/note-info.ts'
import * as formatToolbar from '../../../packages/shared/src/format-toolbar.ts'
import * as saveReceipt from '../../../packages/shared/src/note-save-receipt.ts'
import * as recovery from '../src/editor/recovery.ts'
import * as saveQueue from '../src/saveQueue.ts'
import * as screenMemory from '../src/screenMemory.ts'
import * as format from '../src/format.ts'

let cacheEvent
const noteCache = {}
new Function('require', 'exports', compile(read('../src/noteCache.ts')))((id) => {
  if (id === './api') {
    return {
      onEvent: (listener) => {
        cacheEvent = listener
      }
    }
  }
  assert.equal(id, './format')
  return format
}, noteCache)

const native = Object.fromEntries(
  [
    'ActivityIndicator',
    'FlatList',
    'Image',
    'KeyboardAvoidingView',
    'Modal',
    'ScrollView',
    'StatusBar',
    'Text',
    'TextInput',
    'TouchableOpacity',
    'View'
  ].map((name) => [name, name])
)
native.StyleSheet = { create: (styles) => styles }
native.Platform = { OS: 'android' }
const style = {
  colors: { text: 'ink', textMuted: 'muted', success: 'green', danger: 'red', devices: { iris: 'blue' } }
}
const common = {
  'lucide-react-native': {},
  'react-native-safe-area-context': {
    SafeAreaView: 'SafeAreaView',
    useSafeAreaInsets: () => ({ top: 24, bottom: 24 })
  },
  '../theme': { useTheme: () => style },
  '../labels': { userMessage: String, errorMessages: { NOT_FOUND: 'Missing' } },
  '../format': { formatTime: () => 'Today 09:29' }
}

class EditorApiError extends Error {
  constructor(code, message) {
    super(message)
    this.code = code
  }
}

function setupEditor(respond, params = {}, { listSpaces, setTimeout } = {}) {
  const route = { params: { spaceId: 'editor-space', noteId: 'editor-note', ...params } }
  const disk = new Map()
  const messages = []
  const scripts = []
  const events = new Map()
  const calls = []
  const back = []
  let beforePop
  const screen = component('../src/screens/Editor.tsx', {
    ...common,
    setTimeout,
    '../ai/NoteAiSheet': { NoteAiSheet: 'NoteAiSheet' },
    '../ai/editorBridge': { useAiEditorBridge: () => ({ accept() {} }) },
    '../theme': { useTheme: () => ({ ...style, fonts: {} }) },
    'react-native': {
      ...native,
      AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) },
      Pressable: 'Pressable',
      Keyboard: { addListener: () => ({ remove() {} }), dismiss() {} },
      useWindowDimensions: () => ({ width: 400, fontScale: 1 })
    },
    'react-native-webview': { WebView: 'WebView' },
    'expo-file-system': {
      Paths: { document: '' },
      File: class {
        constructor(_, name) {
          this.name = name
        }
        get exists() {
          return disk.has(this.name)
        }
        textSync() {
          return disk.get(this.name)
        }
        create() {
          disk.set(this.name, '')
        }
        write(value) {
          disk.set(this.name, value)
        }
        delete() {
          disk.delete(this.name)
        }
      }
    },
    'expo-clipboard': {},
    'expo-image-picker': {},
    'expo-document-picker': {},
    'expo-haptics': {},
    b4a: {},
    '../nav': {
      useNav: () => ({ current: route, pop: () => back.push('pop') }),
      useBackHandler() {},
      useBeforePop: (fn) => (beforePop = fn)
    },
    '../api': {
      ApiError: EditorApiError,
      call: async (method, params) => {
        calls.push([method, params])
        if (method === 'spaces.list') return listSpaces?.() ?? [{ spaceId: 'editor-space', writable: true }]
        if (method.endsWith('.list') || method === 'sync.status') return []
        return await respond(method, params)
      }
    },
    '../labels': {
      userMessage: (error) => error.message,
      saveLabels: { saved: 'Saved here' },
      syncLabel: (state) => ({ short: state }),
      syncText: ({ state }) => state
    },
    '../screenMemory': { ...screenMemory, getEditorMode: () => undefined },
    '../noteCache': noteCache,
    '../saveQueue': saveQueue,
    '../editor/recovery': recovery,
    '../editor/pasteImage': {},
    '../components/NoteActionsSheet': {},
    '../components/NoteSheet': {},
    '../components/TypographySheet': {},
    '../components/noteinfo/useNoteInfo': {},
    '../confirm': {},
    '../generated/editorHtml': { __esModule: true, default: '' },
    '../hooks/useBackendEvent': { useBackendEvent: (name, callback) => events.set(name, callback) },
    '../keptPlace': { getKeptPlace: () => null, loadKeptPlace: async () => {}, subscribeKeptPlace: () => () => {} },
    '../lifecycle': { registerFlush: () => () => {} },
    '../newNote': { rememberNoteDestination: async () => {} },
    '../noteActions': {},
    '../sheetState': { editorChromeLayer: () => 'editor' },
    '../settings': { useSetting: (_, value) => [value] },
    '../account': { useAccountStatus: () => ({}) },
    '@peernotes/shared/format-toolbar': formatToolbar,
    '@peernotes/shared/note-info': markdown,
    '@peernotes/shared/note-save-receipt': saveReceipt,
    '@peernotes/editor/src/html-to-markdown': {}
  })
  const prefix = 'window.__pnReceive && window.__pnReceive('
  const web = () => nodes(screen.render()).find(({ type }) => type === 'WebView')?.props
  function commit() {
    const view = web()
    if (view) {
      view.ref.current = {
        injectJavaScript: (script) => {
          if (script.startsWith(prefix)) messages.push(JSON.parse(JSON.parse(script.slice(prefix.length, -7))))
          else scripts.push(script)
        }
      }
    }
    screen.effects()
    return view
  }
  function receive(view, type, payload = {}) {
    view.onMessage({ nativeEvent: { data: JSON.stringify({ type, payload }) } })
  }
  function ready() {
    const view = commit()
    receive(view, 'ready')
    const opened = commit()
    receive(opened, 'opened')
    return commit()
  }
  commit()
  return {
    ...screen,
    web,
    commit,
    receive,
    ready,
    messages,
    scripts,
    events,
    calls,
    disk,
    back,
    beforePop: () => beforePop()
  }
}

const editorNote = { name: 'First ferry', body: 'Take the ferry.', ydoc: 'initial-state' }

test('An open note refreshes access after matching space events, coalescing a burst', async () => {
  let access = 'waiting'
  const timers = []
  const screen = setupEditor(
    (method) => (method === 'notes.get' ? editorNote : undefined),
    {},
    {
      listSpaces: () => [{ spaceId: 'editor-space', writable: access === 'edit', access }],
      setTimeout: (callback, delay) => timers.push({ callback, delay })
    }
  )
  await flush()
  screen.ready()
  assert.match(text(screen.render()), /Waiting for approval/)
  assert.equal(screen.calls.filter(([method]) => method === 'spaces.list').length, 1)

  timers.length = 0
  const changed = screen.events.get('space.changed')
  changed({ spaceId: 'other-space' })
  assert.equal(timers.length, 0)

  access = 'edit'
  for (let i = 0; i < 5; i++) changed({ spaceId: 'editor-space' })
  assert.equal(screen.calls.filter(([method]) => method === 'spaces.list').length, 1, 'no eager refresh per event')
  for (const timer of timers.filter(({ delay }) => delay === 500)) timer.callback()
  await flush()
  assert.equal(screen.calls.filter(([method]) => method === 'spaces.list').length, 2)
  assert.doesNotMatch(text(screen.render()), /Waiting for approval/)
  screen.commit()
  assert.ok(screen.messages.some(({ payload }) => payload?.name === 'readonly:false'))
})

test('The WebView starts while the note loads and the preview stays until the editor has opened it', async () => {
  const load = Promise.withResolvers()
  const noteId = 'parallel'
  const screen = setupEditor((method) => (method === 'notes.get' ? load.promise : undefined), { noteId })
  const web = screen.commit()
  assert.ok(web, 'the WebView mounts before notes.get resolves')
  screen.receive(web, 'ready')
  screen.commit()
  assert.equal(
    screen.messages.some(({ type }) => type === 'open'),
    false
  )
  assert.ok(screen.messages.some(({ payload }) => payload?.name === 'readonly:true'))
  screen.receive(web, 'localUpdate', { updateB64: 'too-early' })
  screen.events.get('note.remoteUpdate')({ spaceId: 'editor-space', noteId, update: 'peer-edit' })

  load.resolve({ ...editorNote, body: 'Take the **first** ferry.\n\n- Bring a ticket.' })
  await flush()
  const opening = screen.commit()
  const preview = find(
    screen.render(),
    (node) => node.props?.accessibilityElementsHidden && text(node).includes('Bring a ticket.')
  )
  assert.match(text(preview), /Take the first ferry\.\n\nBring a ticket\./)
  assert.deepEqual(
    screen.messages.filter(({ type }) => ['open', 'applyRemote'].includes(type)),
    [
      { type: 'open', payload: { stateB64: 'initial-state', pendingUpdates: [] } },
      { type: 'applyRemote', payload: { updateB64: 'peer-edit' } }
    ]
  )
  assert.equal(
    screen.calls.some(([method]) => method === 'notes.update'),
    false
  )
  const acknowledgement = screen.scripts.find((script) => script.includes("type: 'opened'"))
  assert.ok(acknowledgement)
  screen.receive(opening, 'opened')
  screen.commit()
  assert.doesNotMatch(text(screen.render()), /Bring a ticket/)
  assert.ok(screen.messages.some(({ payload }) => payload?.name === 'readonly:false'))
})

test('A reopened note shows cached text until the read returns, unless it opens at a remembered line', async () => {
  const noteId = 'cached'
  const open = setupEditor((method) => (method === 'notes.get' ? editorNote : undefined), { noteId })
  await flush()
  assert.match(text(open.render()), /First ferry.*Take the ferry/)
  open.ready()

  const load = Promise.withResolvers()
  const reopened = setupEditor((method) => (method === 'notes.get' ? load.promise : undefined), { noteId })
  assert.match(text(reopened.render()), /First ferry.*Take the ferry/)
  load.resolve({ ...editorNote, body: 'Take the train.' })
  await flush()
  assert.match(text(reopened.render()), /Take the train/)

  screenMemory.setEditorPosition({}, 'editor-space', noteId, { line: 9, anchor: 70, head: 70 })
  const resumed = setupEditor(() => new Promise(() => {}), { noteId })
  assert.match(text(resumed.render()), /First ferry/)
  assert.doesNotMatch(text(resumed.render()), /Take the train/)
})

test('Cached previews are bounded and cleared when the spaces change or the account is erased', () => {
  cacheEvent('account.erased')
  const staleRead = noteCache.notePreviewWriter('old-space', 'stale')
  for (let id = 0; id <= 20; id++) {
    noteCache.notePreviewWriter('old-space', String(id))('Title', 'x'.repeat(10_000))
  }
  assert.equal(noteCache.getNotePreview('old-space', '0'), undefined)
  assert.equal(noteCache.getNotePreview('old-space', '20').text.length, 2048)
  cacheEvent('spaces.changed')
  staleRead('Stale note', 'Stale body')
  assert.equal(noteCache.getNotePreview('old-space', '20'), undefined)
  assert.equal(noteCache.getNotePreview('old-space', 'stale'), undefined)
  noteCache.notePreviewWriter('new-space', 'note')('New title', 'New body')
  cacheEvent('account.erased')
  assert.equal(noteCache.getNotePreview('new-space', 'note'), undefined)
})

test('A renderer that dies before the note loads remounts without touching the recovery journal', async () => {
  const load = Promise.withResolvers()
  const screen = setupEditor((method) => (method === 'notes.get' ? load.promise : undefined), { noteId: 'early-death' })
  const dead = screen.web()
  dead.onRenderProcessGone()
  const replacement = screen.commit()
  screen.receive(dead, 'ready')
  assert.ok(replacement.key > dead.key)
  assert.equal(screen.disk.size, 0)
  load.resolve(editorNote)
  await flush()
  screen.commit()
  assert.equal(
    screen.messages.some(({ type }) => type === 'open'),
    false
  )
  screen.ready()
  assert.equal(screen.messages.filter(({ type }) => type === 'open').length, 1)
  assert.equal(
    screen.calls.some(([method]) => method === 'notes.diff'),
    false
  )
})

test('A temporary note load error gives its reason, Back and a working Try again', async () => {
  let failed = false
  const screen = setupEditor((method) => {
    if (method !== 'notes.get') return
    if (failed) return editorNote
    failed = true
    throw new EditorApiError('BUSY', 'The app is busy. Try again in a moment.')
  })
  await flush()
  const tree = screen.render()
  assert.match(text(tree), /Couldn't load this note.*The app is busy/)
  assert.ok(find(tree, (node) => node.props?.accessibilityLabel === 'Go back'))
  find(tree, (node) => node.props?.accessibilityLabel === 'Try again').props.onPress()
  await flush()
  assert.ok(screen.web())
  assert.equal(screen.calls.filter(([method]) => method === 'notes.get').length, 2)
})

test('A missing or deleted note offers Back', async () => {
  for (const deleted of [false, true]) {
    const screen = setupEditor((method) => {
      if (method !== 'notes.get') return
      if (deleted) return { ...editorNote, deleted: true }
      throw new EditorApiError('NOT_FOUND', 'Note not found')
    })
    await flush()
    const tree = screen.render()
    assert.match(text(tree), /This note is no longer available/)
    assert.equal(
      nodes(tree).some((node) => node.props?.accessibilityLabel === 'Try again'),
      false
    )
    find(tree, (node) => node.props?.accessibilityLabel === 'Go back').props.onPress()
    await flush()
    assert.deepEqual(screen.back, ['pop'])
  }
})

test('A dead renderer saves queued edits, restores the view and stops after three deaths', async () => {
  const ack = Promise.withResolvers()
  const screen = setupEditor((method) => {
    if (method === 'notes.get') return editorNote
    if (method === 'notes.diff') return { update: 'engine-state' }
    if (method === 'notes.update') return ack.promise
  })
  await flush()
  const view = screen.ready()
  const position = { line: 8, anchor: 37, head: 37 }
  screen.receive(view, 'scrollPosition', { position })
  screen.receive(view, 'localUpdate', { updateB64: 'inflight' })
  await flush()
  screen.receive(view, 'localUpdate', { updateB64: 'queued' })
  find(screen.render(), (node) => node.props?.label === 'Read').props.onPress()
  const readingView = screen.commit()
  screen.messages.length = 0
  readingView.onRenderProcessGone()
  assert.deepEqual(JSON.parse([...screen.disk.values()][0]).updates, ['inflight', 'queued'])
  assert.equal(screen.web(), undefined)
  ack.resolve()
  await flush()
  const rebuilt = screen.ready()
  const open = screen.messages.findLast(({ type }) => type === 'open')
  assert.deepEqual(open.payload, { stateB64: 'engine-state', pendingUpdates: ['inflight', 'queued'] })
  assert.ok(screen.messages.some(({ payload }) => payload?.name === 'mode:reading'))
  assert.ok(
    screen.messages.some(
      ({ payload }) => payload?.name === 'restorePosition' && payload.arg === JSON.stringify(position)
    )
  )

  rebuilt.onContentProcessDidTerminate()
  await flush()
  screen.ready().onRenderProcessGone()
  await flush()
  assert.equal(screen.web(), undefined)
  assert.match(text(screen.render()), /The editor keeps closing/)
  assert.equal(screen.calls.filter(([method]) => method === 'notes.diff').length, 2)
  find(screen.render(), (node) => node.props?.accessibilityLabel === 'Try again').props.onPress()
  await flush()
  assert.ok(screen.web())
})

test('Back stops waiting for a flush reply when the renderer dies', async () => {
  const screen = setupEditor((method) => (method === 'notes.get' ? editorNote : undefined))
  await flush()
  const view = screen.ready()
  const leave = screen.beforePop()
  assert.ok(screen.messages.some(({ payload }) => payload?.name === 'flush' && payload.arg === 'leave'))
  view.onRenderProcessGone()
  assert.equal(await leave, true)
})

test('New notes and the Reading Edit button still focus the body', async () => {
  const respond = (method) => (method === 'notes.get' ? editorNote : undefined)
  const draft = setupEditor(
    (method) => (method === 'notes.get' ? { ...editorNote, name: 'Untitled', body: '' } : undefined),
    { noteId: 'empty-draft', draft: true, focus: 'body' }
  )
  assert.equal(
    nodes(draft.render()).some((node) => node.type === 'ActivityIndicator'),
    false
  )
  await flush()
  assert.doesNotMatch(text(draft.render()), /Untitled/)
  draft.ready()
  assert.equal(draft.messages.filter(({ type }) => type === 'focus').length, 1)

  const reading = setupEditor(respond, { resume: 1 })
  await flush()
  reading.ready()
  assert.ok(!reading.messages.some(({ type }) => type === 'focus'))
  find(reading.render(), (node) => node.props?.label === 'Edit').props.onPress()
  reading.commit()
  assert.equal(reading.messages.filter(({ type }) => type === 'focus').length, 1)
})

function setup(name, options) {
  const calls = []
  const alerts = []
  const routes = []
  const current = { params: options.params }
  let refreshAccess
  const screen = component('../src/screens/' + name + '.tsx', {
    ...common,
    'react-native': { ...native, Alert: { alert: (...args) => alerts.push(args) } },
    '../nav': {
      useBackHandler() {},
      useNav: () => ({
        current,
        stack: options.stack ?? [],
        push: (...args) => routes.push(args),
        reset: (...args) => routes.push(['reset', ...args]),
        pop: () => routes.push(['pop'])
      })
    },
    '../api': {
      call: async (method, params) => {
        calls.push([method, params])
        assert.ok(method in options.responses, 'Unexpected RPC ' + method)
        return options.responses[method]
      }
    },
    '../hooks/useLiveRefresh': { useLiveRefresh: (refresh) => (refreshAccess = refresh) },
    ...options.mocks
  })
  function commit() {
    const tree = screen.render()
    screen.effects()
    return tree
  }
  commit()
  return {
    ...screen,
    commit,
    calls,
    alerts,
    routes,
    refreshAccess: () => {
      refreshAccess()
      commit()
    },
    control: (label) => find(screen.render(), (node) => node.props?.accessibilityLabel === label)
  }
}

test('Today previews the chosen day and creates or opens it only when pressed', async () => {
  const day = new Date()
  day.setDate(day.getDate() - 1)
  const date = [
    day.getFullYear(),
    String(day.getMonth() + 1).padStart(2, '0'),
    String(day.getDate()).padStart(2, '0')
  ].join('-')
  const screen = setup('Today', {
    mocks: { '../screenMemory': { getTodayDate, setTodayDate } },
    responses: {
      'spaces.list': [
        { spaceId: 'shared', writable: true },
        { spaceId: 'personal', kind: 'personal', writable: true, name: 'Personal' }
      ],
      'folders.list': [{ folderId: 'daily', name: 'Daily', parentId: null }],
      'notes.list': [{ folderId: 'daily', name: date, excerpt: 'Yesterday’s entry' }],
      'daily.open': { noteId: 'daily-note' }
    }
  })
  await flush()
  assert.ok(text(screen.render()).includes('Start writing…'))
  screen.control('Previous day').props.onPress()
  assert.ok(text(screen.render()).includes('Yesterday’s entry'))
  assert.equal(
    screen.calls.some(([method]) => method === 'daily.open'),
    false
  )
  screen.control('Open daily note').props.onPress()
  await flush()
  assert.deepEqual(screen.calls.at(-1), ['daily.open', { spaceId: 'personal', date }])
  assert.deepEqual(screen.routes.at(-1), ['editor', { spaceId: 'personal', noteId: 'daily-note' }])
  screen.control('Return to today').props.onPress()
  assert.ok(screen.control('Open today’s note'))
  screen.control('Open Library').props.onPress()
  assert.deepEqual(screen.routes.at(-1), ['reset', 'home', { openLibrary: true }])
})

const version = {
  versionId: 'v1',
  text: 'Take the second ferry.',
  deviceId: 'device',
  deviceName: 'Tablet',
  kind: 'auto'
}

test('History opens the selected version and still saves a named snapshot', async () => {
  const spaces = [{ spaceId: 's', writable: true, access: 'edit' }]
  const screen = setup('History', {
    params: { spaceId: 's', noteId: 'n' },
    responses: {
      'spaces.list': spaces,
      'notes.history': [
        { ...version, createdAt: 1 },
        { ...version, versionId: 'v2', kind: 'restore', createdAt: 2 }
      ],
      'notes.saveVersion': {}
    }
  })
  await flush()
  const list = find(screen.render(), (node) => node.type === 'FlatList').props
  const row = list.renderItem({ item: list.data[0] })
  const control = row.type(row.props)
  assert.equal(control.props.accessibilityLabel, 'Restored, Tablet, Today 09:29')
  control.props.onPress()
  assert.deepEqual(screen.routes.at(-1), ['revision', { spaceId: 's', noteId: 'n', versionId: 'v2' }])
  screen.control('Save version').props.onPress()
  screen.control('Name (optional)').props.onChangeText('  Draft  ')
  screen.control('Save').props.onPress()
  await flush()
  assert.ok(screen.calls.some(([method, params]) => method === 'notes.saveVersion' && params.label === 'Draft'))
  spaces[0] = { ...spaces[0], access: 'removed' }
  screen.refreshAccess()
  await flush()
  assert.match(text(screen.render()), /This device was removed/)
  spaces[0] = { ...spaces[0], access: 'person-removed' }
  screen.refreshAccess()
  await flush()
  assert.match(text(screen.render()), /You no longer have access to this space\./)
  assert.ok(!nodes(screen.render()).some((node) => node.props?.accessibilityLabel === 'Save version'))
})

for (const role of ['editor', 'viewer']) {
  test('Revision compares snapshots and keeps write actions gated for ' + role, async () => {
    const spaces = [{ spaceId: 's', writable: true, role, access: role === 'viewer' ? 'viewer' : 'edit' }]
    const screen = setup('Revision', {
      params: { spaceId: 's', noteId: 'n', versionId: 'v1' },
      stack: [{ name: 'editor' }, { name: 'history' }, { name: 'revision' }],
      responses: {
        'notes.version': version,
        'notes.get': { name: 'Trip to Lisbon', body: 'Take the first ferry.' },
        'spaces.list': spaces,
        'notes.restoreVersion': {},
        'notes.copyVersionAsNote': { noteId: 'copy' }
      },
      mocks: { './History': { VersionDevice: 'VersionDevice', versionLabel: () => 'Saved' } }
    })
    await flush()
    const marked = nodes(screen.render()).filter((node) => node.props?.style?.textDecorationLine)
    assert.deepEqual(
      marked.map((node) => [node.props.style.textDecorationLine, text(node)]),
      [
        ['line-through', 'second'],
        ['underline', 'first']
      ]
    )
    assert.match(text(screen.render()), /Trip to Lisbon.*Before.*Removed.*After.*Added/)
    assert.ok(!text(screen.render()).includes(version.text))
    screen.control('Show full version').props.onPress()
    assert.ok(text(screen.render()).includes(version.text))
    if (role === 'viewer') {
      assert.ok(!nodes(screen.render()).some((node) => node.props?.accessibilityLabel === 'Restore this version'))
      assert.ok(!nodes(screen.render()).some((node) => node.props?.accessibilityLabel === 'Copy as new note'))
      assert.match(text(screen.render()), /Ask an admin/)
      spaces[0] = { ...spaces[0], role: 'editor', access: 'edit' }
      screen.refreshAccess()
      await flush()
      assert.ok(screen.control('Restore this version'))
      return
    }
    screen.control('Copy as new note').props.onPress()
    await flush()
    assert.deepEqual(screen.routes.at(-1), ['editor', { spaceId: 's', noteId: 'copy' }])
    screen.control('Restore this version').props.onPress()
    assert.match(screen.alerts.at(-1)[1], /saved to history first/)
    screen.alerts
      .at(-1)[2]
      .find(({ text: label }) => label === 'Restore')
      .onPress()
    await flush()
    assert.deepEqual(screen.calls.at(-1), ['notes.restoreVersion', { spaceId: 's', noteId: 'n', versionId: 'v1' }])
    assert.deepEqual(screen.routes.slice(-2), [['pop'], ['pop']])
  })
}

test('History displays the empty state and still offers a manual snapshot', async () => {
  const screen = setup('History', {
    params: { spaceId: 's', noteId: 'n' },
    responses: { 'spaces.list': [{ spaceId: 's', writable: true }], 'notes.history': [] }
  })
  await flush()
  const list = find(screen.render(), (node) => node.type === 'FlatList').props
  assert.match(text(list.ListEmptyComponent), /No versions yet/)
  assert.ok(screen.control('Save version'))
})

test('Image viewer reuses loaded bytes for share, save and copy and keeps Android pinch zoom', async () => {
  const operations = []
  const actions = {}
  let grantStorage = true
  const actionMocks = {
    '@peernotes/shared/ink': ink,
    'react-native': native,
    'expo-clipboard': { setImageAsync: async (bytes) => operations.push(['copy', bytes]) },
    'expo-file-system': {},
    'expo-print': {},
    './components/NoteExporter': {},
    './components/noteinfo/attachmentFileName': {},
    './settings': {},
    'expo-file-system/legacy': {
      cacheDirectory: 'file://cache/',
      EncodingType: { Base64: 'base64' },
      StorageAccessFramework: {
        requestDirectoryPermissionsAsync: async () => ({ granted: grantStorage, directoryUri: 'content://folder' }),
        createFileAsync: async (...args) => {
          operations.push(['create', ...args])
          return 'content://saved'
        }
      },
      writeAsStringAsync: async (...args) => operations.push(['write', ...args])
    },
    'expo-sharing': {
      isAvailableAsync: async () => true,
      shareAsync: async (uri) => operations.push(['share', uri])
    },
    '@peernotes/shared/note-info': markdown,
    './api': {}
  }
  new Function('require', 'exports', compile(read('../src/noteActions.ts')))((module) => {
    assert.ok(module in actionMocks, 'Unexpected module ' + module)
    return actionMocks[module]
  }, actions)
  const screen = setup('ImageViewer', {
    params: { spaceId: 's', hash: '1234' },
    responses: { 'attachment.get': { mime: 'image/jpeg', name: 'Ferry.jpg', data: 'bytes' } },
    mocks: { '../noteActions': actions }
  })
  await flush()
  for (const action of ['Share image', 'Save image', 'Copy image']) {
    screen.control(action).props.onPress()
    await flush()
  }
  assert.deepEqual(operations, [
    ['write', 'file://cache/image-1234.jpg', 'bytes', { encoding: 'base64' }],
    ['share', 'file://cache/image-1234.jpg'],
    ['create', 'content://folder', 'Ferry.jpg', 'image/jpeg'],
    ['write', 'content://saved', 'bytes', { encoding: 'base64' }],
    ['copy', 'bytes']
  ])
  assert.equal(screen.calls.filter(([method]) => method === 'attachment.get').length, 1)
  const image = screen.control('Ferry.jpg')
  const fingers = (distance) => ({
    nativeEvent: {
      touches: [
        { pageX: 0, pageY: 0 },
        { pageX: distance, pageY: 0 }
      ]
    }
  })
  const gestureSurface = find(screen.render(), (node) => typeof node.props?.onTouchMove === 'function')
  gestureSurface.props.onTouchStart(fingers(20))
  gestureSurface.props.onTouchMove(fingers(200))
  const photo = find(screen.render(), (node) => node.type === 'Image')
  assert.equal(photo.props.style.at(-1).transform.at(-1).scale, 4)
  assert.equal(image.props.onLongPress, undefined)
  assert.deepEqual(screen.alerts, [['Image saved']])

  grantStorage = false
  screen.control('Save image').props.onPress()
  await flush()
  assert.deepEqual(
    screen.alerts,
    [['Image saved']],
    'Cancelling the folder picker must never claim the image was saved'
  )
  assert.equal(operations.length, 5)

  await actions.performImageAction('Share', { mime: 'image/svg+xml', data: 'svg bytes' }, '1234')
  assert.deepEqual(operations.slice(5), [
    ['write', 'file://cache/image-1234.svg', 'svg bytes', { encoding: 'base64' }],
    ['share', 'file://cache/image-1234.svg']
  ])
})

test('Folder moves preview a destination and commit only after confirmation', async () => {
  const folders = [
    { folderId: 'a', name: 'Travel', parentId: null },
    { folderId: 'child', name: 'Portugal', parentId: 'a' },
    { folderId: 'b', name: 'Plans', parentId: null }
  ]
  const screen = setup('Folders', {
    params: { spaceId: 's', spaceName: 'Family' },
    responses: { 'spaces.list': [{ spaceId: 's', writable: true }], 'folders.list': folders, 'folders.update': {} },
    mocks: { '../folderTree': { flattenFolders }, '../hooks/useLiveRefresh': { useLiveRefresh() {} } }
  })
  await flush()
  let list = find(screen.render(), (node) => node.type === 'FlatList').props
  const row = list.renderItem({ item: list.data[0] })
  find(row.type(row.props), (node) => node.props.accessibilityLabel === 'Travel').props.onLongPress()
  screen.alerts
    .at(-1)[2]
    .find(({ text: label }) => label === 'Move')
    .onPress()

  const modal = find(screen.render(), (node) => node.type === 'Modal')
  list = find(modal, (node) => node.type === 'FlatList').props
  assert.deepEqual(
    list.data.map(({ folder }) => folder.folderId),
    ['b']
  )
  const pick = list.renderItem({ item: list.data[0] })
  find(pick.type(pick.props), (node) => node.props.accessibilityLabel === 'Plans').props.onPress()
  assert.match(text(screen.render()), /Family › Plans/)
  assert.ok(!screen.calls.some(([method]) => method === 'folders.update'))
  screen.control('Move here').props.onPress()
  await flush()
  assert.ok(
    screen.calls.some(
      ([method, params]) => method === 'folders.update' && params.folderId === 'a' && params.parentId === 'b'
    )
  )
})
