// Run the actual folder screens with controlled RPCs, native UI and timers.
import assert from 'node:assert/strict'
import { component, nodes, find, text, flush, compile, read } from './component-harness.mjs'
import { flattenFolders } from '../src/folderTree.ts'

class ApiError extends Error {
  constructor(code) {
    super(code)
    this.code = code
  }
}
const labels = {}
new Function('require', 'exports', compile(read('../src/labels.ts')))(() => ({ ApiError }), labels)
const theme = { colors: new Proxy({}, { get: () => 'theme-color' }), elevation: { raised: {}, overlay: {} } }
const alerts = []
const native = Object.fromEntries(
  ['View', 'Text', 'TextInput', 'TouchableOpacity', 'ScrollView', 'FlatList', 'KeyboardAvoidingView'].map((name) => [
    name,
    name
  ])
)
Object.assign(native, {
  StyleSheet: { create: (s) => s, hairlineWidth: 1 },
  Platform: { OS: 'android' },
  Alert: { alert: (...args) => alerts.push(args) }
})
const common = {
  'react-native': native,
  'react-native-safe-area-context': { SafeAreaView: 'SafeAreaView' },
  '../theme': { useTheme: () => theme },
  '../labels': labels,
  '../folderTree': { flattenFolders }
}
const folder = (folderId, parentId = null, order = 'a0', name = folderId) => ({
  folderId,
  parentId,
  order,
  name,
  deleted: false
})
const parent = folder('parent', null, 'Zz', 'Projects')
const child = folder('child', 'parent')
const other = folder('other', null, 'a0')
const list = (tree) => find(tree, (n) => n.type === 'FlatList').props
const hasButton = (tree, label) => nodes(tree).some((n) => n.type === 'TouchableOpacity' && text(n) === label)
const button = (tree, label) => find(tree, (n) => n.type === 'TouchableOpacity' && text(n) === label)

// Engine order uses raw order strings, then name and id. Flattening must keep
// that order within each level, including ties and children before their parent
// in the RPC array. Deleted ancestors must not promote their children to roots.
assert.deepEqual(
  flattenFolders([child, parent, other, folder('tie-a'), folder('tie-b')]).map((r) => [r.folder.folderId, r.depth]),
  [
    ['parent', 0],
    ['child', 1],
    ['other', 0],
    ['tie-a', 0],
    ['tie-b', 0]
  ]
)
assert.deepEqual(flattenFolders([{ ...parent, deleted: true }, child]), [])

// Viewers cannot create, rename, move or delete, even if a stale writable flag
// says true. No create buttons flash while spaces.list is still loading.
for (const role of ['viewer', 'editor']) {
  let space = { spaceId: 'team', writable: true, role }
  let deleted = false
  let refresh
  let expireUndo
  const calls = []
  const pushes = []
  const screen = component('../src/screens/Folders.tsx', {
    ...common,
    '../nav': {
      useNav: () => ({
        current: { params: { spaceId: 'team' } },
        push: (...args) => pushes.push(args),
        pop() {},
        reset() {}
      })
    },
    '../hooks/useLiveRefresh': {
      useLiveRefresh: (cb) => {
        refresh = cb
      }
    },
    setTimeout: (cb) => {
      expireUndo = cb
      return 1
    },
    '../api': {
      call: async (method, params) => {
        calls.push({ method, params })
        if (method === 'spaces.list') return [space]
        if (method === 'folders.list') return deleted ? [other] : [parent, child, other]
        if (method === 'folders.delete') deleted = true
        else if (method === 'folders.restore') deleted = false
        else assert.fail(`Unexpected RPC ${method}`)
      }
    }
  })
  assert.equal(hasButton(screen.render(), '+'), false)
  screen.effects()
  await flush()
  let tree = screen.render()
  let props = list(tree)
  const row = props.renderItem({ item: props.data[0] })
  assert.equal(typeof row.props.onLongPress, role === 'viewer' ? 'undefined' : 'function')
  assert.equal(hasButton(tree, '+'), role !== 'viewer')
  assert.equal(hasButton(props.ListEmptyComponent, '+ New folder'), role !== 'viewer')
  if (role === 'viewer') {
    row.props.onPress()
    assert.equal(pushes.at(-1)[0], 'folderNotes')
    assert.equal(
      calls.some((c) => /folders\.(create|update|delete)/.test(c.method)),
      false
    )
    continue
  }
  row.props.onLongPress()
  assert.deepEqual(
    alerts.at(-1)[2].map((b) => b.text),
    ['Rename', 'Move', 'Delete']
  )
  alerts
    .at(-1)[2]
    .find((b) => b.text === 'Delete')
    .onPress()
  assert.equal(alerts.at(-1)[1], 'Delete “Projects” with its subfolders and notes? You can undo this.')
  alerts
    .at(-1)[2]
    .find((b) => b.text === 'Delete')
    .onPress()
  await flush()
  assert.deepEqual(calls.find((c) => c.method === 'folders.delete').params, { spaceId: 'team', folderId: 'parent' })
  tree = screen.render()
  assert.deepEqual(
    list(tree).data.map((r) => r.folder.folderId),
    ['other']
  )
  await button(tree, 'Undo').props.onPress()
  await flush()
  assert.deepEqual(calls.find((c) => c.method === 'folders.restore').params, { spaceId: 'team', folderId: 'parent' })
  tree = screen.render()
  assert.deepEqual(
    list(tree).data.map((r) => r.folder.folderId),
    ['parent', 'child', 'other']
  )
  assert.equal(hasButton(tree, 'Undo'), false)
  // The existing five-second snackbar pattern still expires.
  props = list(tree)
  props.renderItem({ item: props.data[0] }).props.onLongPress()
  alerts
    .at(-1)[2]
    .find((b) => b.text === 'Delete')
    .onPress()
  alerts
    .at(-1)[2]
    .find((b) => b.text === 'Delete')
    .onPress()
  await flush()
  expireUndo()
  assert.equal(hasButton(screen.render(), 'Undo'), false)
  space = { ...space, role: 'viewer' }
  refresh()
  await flush()
  tree = screen.render()
  assert.equal(hasButton(tree, '+'), false)
  assert.equal(list(tree).renderItem({ item: list(tree).data[0] }).props.onLongPress, undefined)
}

// Both create and rename validate the desktop rules and retain the exact input
// and screen on engine refusals. Direct navigation cannot bypass viewer gating.
for (const renaming of [false, true]) {
  let space = { spaceId: 'team', writable: true, role: 'editor' }
  let refusal = 'NAME_TAKEN'
  let refresh
  let pops = 0
  const calls = []
  const screen = component('../src/screens/CreateFolder.tsx', {
    ...common,
    '../nav': {
      useNav: () => ({
        current: { params: { spaceId: 'team', ...(renaming ? { folderId: 'parent', name: 'Projects' } : {}) } },
        pop: () => {
          pops++
        }
      })
    },
    '../hooks/useLiveRefresh': {
      useLiveRefresh: (cb) => {
        refresh = cb
      }
    },
    '../api': {
      call: async (method, params) => {
        if (method === 'spaces.list') return [space]
        calls.push({ method, params })
        if (refusal) throw new ApiError(refusal)
      }
    }
  })
  const label = renaming ? 'Save' : 'Create'
  assert.equal(hasButton(screen.render(), label), false)
  screen.effects()
  await flush()
  const input = () => find(screen.render(), (n) => n.type === 'TextInput')
  for (const value of ['', '   ', 'a'.repeat(201), ...'/\\:*?"<>|\u0001\u007f'.split('')]) {
    input().props.onChangeText(value)
    const tree = screen.render()
    assert.equal(button(tree, label).props.disabled, true, JSON.stringify(value))
    await button(tree, label).props.onPress()
  }
  assert.equal(calls.length, 0)
  for (const code of ['NAME_TAKEN', 'NOT_WRITABLE']) {
    refusal = code
    const value = '  ' + 'a'.repeat(200) + '  '
    input().props.onChangeText(value)
    assert.equal(button(screen.render(), label).props.disabled, false)
    await button(screen.render(), label).props.onPress()
    assert.equal(input().props.value, value)
    assert.ok(text(screen.render()).includes(labels.errorMessages[code]))
    assert.equal(pops, 0)
    assert.deepEqual(calls.at(-1), {
      method: renaming ? 'folders.update' : 'folders.create',
      params: { spaceId: 'team', name: 'a'.repeat(200), ...(renaming ? { folderId: 'parent' } : {}) }
    })
  }
  refusal = null
  input().props.onChangeText('Corrected')
  assert.equal(text(screen.render()).includes(labels.errorMessages.NOT_WRITABLE), false)
  await button(screen.render(), label).props.onPress()
  assert.equal(pops, 1)
  space = { ...space, role: 'viewer' }
  refresh()
  await flush()
  assert.equal(hasButton(screen.render(), label), false)
  assert.equal(input().props.editable, false)
}

// FolderNotes passes the filtered list summaries straight to the shared row.
{
  const calls = []
  const opened = []
  const note = (noteId, updatedAt, excerpt, deleted = false) => ({ noteId, updatedAt, excerpt, deleted })
  const summaries = [note('legacy', 1, ''), note('current', 2, 'Stored preview'), note('deleted', 3, 'Hidden', true)]
  const nav = {
    current: { name: 'folderNotes', params: { spaceId: 'team', folderId: 'parent' } },
    push: (...args) => opened.push(args)
  }
  const screen = component('../src/screens/FolderNotes.tsx', {
    ...common,
    'lucide-react-native': {},
    '../nav': { useNav: () => nav, useBackHandler() {} },
    '../confirm': {},
    './FabMenu': {},
    '../components/NoteRow': { NoteRow: 'NoteRow' },
    '../hooks/useLiveRefresh': { useLiveRefresh() {} },
    '../api': {
      call: async (method, params) => {
        calls.push([method, params])
        if (method === 'notes.list') return summaries
        if (method === 'spaces.list') return [{ spaceId: 'team', writable: true }]
        assert.fail(`Unexpected RPC ${method}`)
      }
    }
  })
  screen.render()
  screen.effects()
  await flush()
  const props = list(screen.render())
  const rows = props.data.map((item) => props.renderItem({ item }))
  assert.deepEqual(
    rows.map((row) => [row.type, row.props.note.noteId, row.props.note.excerpt]),
    [
      ['NoteRow', 'current', 'Stored preview'],
      ['NoteRow', 'legacy', '']
    ]
  )
  assert.ok(rows.every((row) => !('spaceId' in row.props)))
  assert.deepEqual(calls, [
    ['notes.list', { spaceId: 'team', folderId: 'parent' }],
    ['spaces.list', {}]
  ])
  rows[0].props.onOpen()
  assert.deepEqual(opened, [['editor', { spaceId: 'team', noteId: 'current' }]])
}

console.log('folders.test: ok')
