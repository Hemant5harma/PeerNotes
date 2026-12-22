import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'
import { fallbackSelection, sortSiblings, isSelfOrDescendant } from '../src/folderTree.ts'
import { tabsAfterList } from '../src/tabsAfterList.ts'

// Execute the actual App callbacks with controlled RPC promises. This exercises
// response ordering without requiring an Electron window or a mocked copy.
const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8')
const callbacks = app.slice(
  app.indexOf('  const loadFolders = useCallback'),
  app.indexOf('  const releaseTitle = useCallback')
)
const compiled = ts.transpileModule(callbacks, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
function setup() {
  const state = { folders: [], notes: [], spaceNotes: [], error: false, selected: null, tabLists: [] }
  const refs = {
    folderRequest: { current: 0 },
    noteRequest: { current: 0 },
    spaceNoteRequest: { current: 0 },
    spaceIdRef: { current: 's1' },
    selectedFolderIdRef: { current: null },
    foldersRef: { current: [] },
    tabsRef: { current: { s1: { ids: ['live', 'deleted'], active: 'deleted', preview: null } } },
    flushEditorsRef: {
      current: async () => {
        state.flushed = true
      }
    }
  }
  const pending = []
  const bindings = {
    ...refs,
    useCallback: (cb) => cb,
    call: (method, params) => new Promise((resolve, reject) => pending.push({ method, params, resolve, reject })),
    fallbackSelection,
    sortSiblings,
    setFolders: (list) => {
      state.folders = list
    },
    setFolderLoadError: (error) => {
      state.error = error
    },
    setNoteLoadError: (error) => {
      state.noteError = error
    },
    setFolderLoadedSpace: (id) => {
      state.loadedSpace = id
    },
    setSelectedFolderId: (id) => {
      state.selected = id
    },
    setSelectedNoteId: (id) => {
      state.noteId = id
    },
    setSelectedNote: (note) => {
      state.note = note
    },
    setNotes: (notes) => {
      state.notes = notes
    },
    setSpaceNotes: (notes) => {
      state.spaceNotes = notes
    },
    setTabs: (update) => {
      assert.equal(state.flushed, true, 'a successful list flushes before removing an open note')
      refs.tabsRef.current = update(refs.tabsRef.current)
      state.tabLists.push(refs.tabsRef.current)
    },
    tabsAfterList
  }
  const loaders = new Function(
    ...Object.keys(bindings),
    compiled + '\nreturn { loadFolders, loadNotes, loadSpaceNotes }'
  )(...Object.values(bindings))
  return { state, pending, ...refs, ...loaders }
}
const f = (folderId, parentId = null, order = 'a0') => ({ folderId, parentId, order, name: folderId, deleted: false })
{
  const h = setup()
  const old = h.loadFolders('s1')
  h.spaceIdRef.current = 's2'
  const fresh = h.loadFolders('s2')
  h.pending[1].resolve([f('new')])
  await fresh
  h.pending[0].resolve([f('old')])
  assert.equal(await old, null)
  assert.deepEqual(
    h.state.folders.map((f) => f.folderId),
    ['new']
  )
  assert.equal(h.state.selected, 'new')
  const fail = h.loadFolders('s2')
  h.pending[2].reject(new Error('Offline'))
  assert.equal(await fail, null)
  assert.equal(h.state.error, true)
  assert.equal(h.state.folders[0].folderId, 'new')
  const retry = h.loadFolders('s2')
  h.pending[3].resolve([f('new')])
  await retry
  assert.equal(h.state.error, false)
}
{
  const h = setup()
  const first = h.loadFolders('s1'),
    second = h.loadFolders('s1')
  h.pending[1].resolve([f('latest')])
  await second
  h.pending[0].reject(new Error('Old failure'))
  await first
  assert.equal(h.state.error, false)
  assert.equal(h.state.folders[0].folderId, 'latest')
}
{
  const h = setup()
  h.foldersRef.current = [f('root'), f('parent', 'root'), f('selected', 'parent')]
  h.selectedFolderIdRef.current = 'selected'
  const response = h.loadFolders('s1')
  h.pending[0].resolve([f('root'), f('parent', 'root')])
  await response
  assert.equal(h.state.selected, 'parent')
  assert.deepEqual(h.state.notes, [])
  assert.equal(h.state.note, null)
  const remote = h.loadFolders('s1')
  h.pending[1].resolve([f('root')])
  await remote
  assert.equal(h.state.selected, 'root')
}
{
  const h = setup()
  h.selectedFolderIdRef.current = 'a'
  const old = h.loadNotes('s1', 'a')
  h.selectedFolderIdRef.current = 'b'
  const fresh = h.loadNotes('s1', 'b')
  h.pending[1].resolve([{ noteId: 'b-note' }])
  await fresh
  h.pending[0].resolve([{ noteId: 'a-note' }])
  await old
  assert.equal(h.state.notes[0].noteId, 'b-note')
  const failed = h.loadNotes('s1', 'b')
  h.pending[2].reject(new Error('Offline'))
  await failed
  assert.equal(h.state.notes[0].noteId, 'b-note')
  assert.equal(h.state.noteError, true, 'a failed load is reported, not shown as an empty folder')
  const stale = h.loadNotes('s1', 'b')
  const retry = h.loadNotes('s1', 'b')
  assert.equal(h.state.noteError, false, 'a new load clears the error')
  h.pending[3].reject(new Error('Offline'))
  await stale
  assert.equal(h.state.noteError, false, 'a superseded failure does not show the error')
  h.pending[4].resolve([{ noteId: 'b-note' }])
  await retry
}
{
  const h = setup()
  const old = h.loadSpaceNotes('s1'),
    fresh = h.loadSpaceNotes('s1')
  h.pending[1].resolve([{ noteId: 'live' }, { noteId: 'deleted', deleted: true }])
  await fresh
  h.pending[0].resolve([])
  assert.equal(await old, null)
  assert.deepEqual(h.state.spaceNotes, [{ noteId: 'live' }])
  assert.equal(h.state.tabLists.length, 1)
  assert.deepEqual(h.state.tabLists[0].s1.ids, ['live'])
  const failed = h.loadSpaceNotes('s1')
  h.pending[2].reject(new Error('Offline'))
  assert.equal(await failed, null)
  assert.equal(h.state.tabLists.length, 1)
  assert.equal(h.state.spaceNotes[0].noteId, 'live')
}
assert.match(app, /const writable = .*selectedSpace\?\.role !== 'viewer'/)
const newFolderCommand = app.slice(
  app.indexOf("registerCommand('folder.new'"),
  app.indexOf("registerCommand('note.pin'")
)
assert.match(newFolderCommand, /if \(!selectedSpaceId \|\| !writable\) return/)
assert.match(newFolderCommand, /parentId: null/)
assert.doesNotMatch(newFolderCommand, /selectedFolderId/)
const palette = readFileSync(new URL('../src/components/CommandPalette.tsx', import.meta.url), 'utf8')
assert.match(palette, /disabled=\{item.id === 'folder.new' && !canWriteFolders\}/)
assert.doesNotMatch(
  palette,
  /item.id === 'folder.new' && !commandContext.editable/,
  'folder creation remains available to editors with no open note or while reading a note'
)
assert.match(app, /notes=\{spaceNotes\}/, 'the palette receives refreshed space-wide notes')
assert.match(palette, /liveIds.has\(n.noteId\)/, 'cached search results exclude remotely deleted folder notes')
const resultsStart = palette.indexOf('  const searchResults = useMemo')
const resultsCallback = palette.slice(resultsStart, palette.indexOf('  const query = value.trim()', resultsStart))
const resultsCode = ts.transpileModule(resultsCallback, {
  compilerOptions: { target: ts.ScriptTarget.ES2022 }
}).outputText
const filtered = new Function(
  'useMemo',
  'searchIds',
  'searchNotes',
  'visibleNotes',
  resultsCode + '\nreturn searchResults'
)((cb) => cb(), ['removed', 'live'], [{ noteId: 'removed' }, { noteId: 'live' }], [{ noteId: 'live' }])
assert.deepEqual(filtered, [{ noteId: 'live' }])
assert.match(
  app,
  /if \(!folderLoadedSpace \|\| folderLoadError \|\| folderLoadedSpace !== selectedSpaceId\) return/,
  'startup and failed loads must not erase persisted collapsed folders'
)
const dragCallbacks = app.slice(
  app.indexOf('  const isFolderDescendant = useCallback'),
  app.indexOf('  function requestRenameFolder')
)
const compiledDrag = ts.transpileModule(dragCallbacks, {
  compilerOptions: { target: ts.ScriptTarget.ES2022 }
}).outputText
function drop(dragPayload, target, writable = true) {
  const sent = [],
    targets = []
  const bindings = {
    folders: [f('a'), f('b', 'a'), f('c', 'b')],
    useCallback: (cb) => cb,
    writable,
    dragPayload,
    isSelfOrDescendant,
    dropTarget: null,
    handleDragEnd: () => {},
    setDropTarget: (value) => targets.push(value),
    moveFolderToParent: (folderId, parentId) => sent.push({ folderId, parentId }),
    moveNoteToFolder: (noteId, folderId) => sent.push({ noteId, folderId })
  }
  const handlers = new Function(
    ...Object.keys(bindings),
    compiledDrag + '\nreturn { handleFolderDragOver, handleFolderDrop, handleRootDragOver, handleRootDrop }'
  )(...Object.values(bindings))
  const e = { preventDefault() {}, stopPropagation() {}, dataTransfer: { dropEffect: 'none' } }
  if (target === null) {
    handlers.handleRootDragOver(e)
    handlers.handleRootDrop(e)
  } else {
    handlers.handleFolderDragOver(e, target)
    handlers.handleFolderDrop(e, target)
  }
  return { sent, targets, effect: e.dataTransfer.dropEffect }
}
assert.deepEqual(drop({ kind: 'folder', folderId: 'c' }, 'a').sent, [{ folderId: 'c', parentId: 'a' }])
assert.deepEqual(drop({ kind: 'folder', folderId: 'c' }, null).sent, [{ folderId: 'c', parentId: null }])
for (const target of ['a', 'b', 'c']) {
  const blocked = drop({ kind: 'folder', folderId: 'a' }, target)
  assert.deepEqual(blocked.sent, [])
  assert.equal(blocked.effect, 'none')
}
assert.deepEqual(drop({ kind: 'folder', folderId: 'c' }, 'a', false).sent, [])
assert.deepEqual(drop({ kind: 'note', noteId: 'n' }, 'a').sent, [{ noteId: 'n', folderId: 'a' }])
console.log(
  'folder loaders: stale responses, space/folder switches, retry, deletion fallback, tabs and viewer command guards passed'
)
console.log('folder drops: ancestors/root allowed, self/descendants blocked with no RPC, viewers blocked')
