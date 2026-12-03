import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'
import { buildTree } from '../src/folderTree.ts'

const sidebar = readFileSync(new URL('../src/shell/Sidebar.tsx', import.meta.url), 'utf8')
const handler = sidebar.slice(sidebar.indexOf('  function onTreeKey('), sidebar.indexOf('  const SearchIcon'))
const compiled = ts.transpileModule(handler, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
const folder = (folderId, parentId = null) => ({ folderId, parentId, name: folderId, order: folderId, deleted: false })
const roots = buildTree([folder('a'), folder('b', 'a'), folder('c', 'b'), folder('d')])
const visible = [roots[0], roots[0].children[0], roots[0].children[0].children[0], roots[1]]
function press(id, key, { writable = true, collapsed = [] } = {}) {
  const events = []
  const bindings = {
    visible,
    writable,
    collapsedFolders: new Set(collapsed),
    rows: {
      current: new Map(
        visible.map((n) => [n.folder.folderId, { focus: () => events.push(['focus', n.folder.folderId]) }])
      )
    },
    setFocusedId: () => {},
    onToggleFolderCollapsed: (id) => events.push(['toggle', id]),
    onSelectFolder: (id) => events.push(['select', id]),
    onRenameFolder: (folder) => events.push(['rename', folder.folderId]),
    onDeleteFolder: (folder) => events.push(['delete', folder.folderId])
  }
  const onTreeKey = new Function(...Object.keys(bindings), compiled + '\nreturn onTreeKey')(...Object.values(bindings))
  let prevented = false,
    stopped = false
  onTreeKey(
    {
      key,
      preventDefault: () => {
        prevented = true
      },
      stopPropagation: () => {
        stopped = true
      }
    },
    visible.find((n) => n.folder.folderId === id)
  )
  assert.ok(prevented && stopped, 'tree keys do not also run global shortcuts')
  return events
}
for (const [id, key, target] of [
  ['a', 'ArrowDown', 'b'],
  ['b', 'ArrowUp', 'a'],
  ['d', 'Home', 'a'],
  ['a', 'End', 'd'],
  ['a', 'ArrowRight', 'b'],
  ['c', 'ArrowLeft', 'b']
]) {
  assert.deepEqual(press(id, key), [['focus', target]])
}
assert.deepEqual(press('a', 'ArrowRight', { collapsed: ['a'] }), [['toggle', 'a']])
assert.deepEqual(press('b', 'ArrowLeft'), [['toggle', 'b']])
assert.deepEqual(press('b', 'Enter'), [['select', 'b']])
assert.deepEqual(press('b', ' '), [['select', 'b']])
assert.deepEqual(press('b', 'F2'), [['rename', 'b']])
assert.deepEqual(press('b', 'Delete'), [['delete', 'b']])
assert.deepEqual(press('b', 'F2', { writable: false }), [])
assert.deepEqual(press('b', 'Delete', { writable: false }), [])
assert.match(sidebar, /role="tree"/)
assert.match(sidebar, /tabIndex=\{folderId === actions.tabStop \? 0 : -1\}/)
console.log('folder keyboard: arrows, Home/End, Enter, F2, Delete, viewer guards and roving focus passed')
