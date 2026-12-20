import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compile, component, find, flush, nodes, read, text } from './component-harness.mjs'
import { flattenFolders } from '../src/folderTree.ts'
import { getTodayDate, setTodayDate } from '../src/screenMemory.ts'
import * as markdown from '../../../packages/shared/src/note-info.ts'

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

function setup(name, options) {
  const calls = []
  const alerts = []
  const routes = []
  const current = { params: options.params }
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
  const screen = setup('History', {
    params: { spaceId: 's', noteId: 'n' },
    responses: {
      'spaces.list': [{ spaceId: 's', writable: true }],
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
})

for (const role of ['editor', 'viewer']) {
  test('Revision compares snapshots and keeps write actions gated for ' + role, async () => {
    const screen = setup('Revision', {
      params: { spaceId: 's', noteId: 'n', versionId: 'v1' },
      stack: [{ name: 'editor' }, { name: 'history' }, { name: 'revision' }],
      responses: {
        'notes.version': version,
        'notes.get': { name: 'Trip to Lisbon', body: 'Take the first ferry.' },
        'spaces.list': [{ spaceId: 's', writable: true, role }],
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
