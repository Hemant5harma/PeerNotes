import assert from 'node:assert/strict'
import {
  buildTree,
  fallbackSelection,
  folderAncestry,
  isSelfOrDescendant,
  sortSiblings,
  validateFolderName
} from '../src/folderTree.ts'
import order from '../../../packages/core/lib/order.js'
const folder = (folderId, parentId = null, name = folderId, key = 'a0', deleted = false) => ({
  folderId,
  parentId,
  name,
  order: key,
  deleted
})
const a = folder('a'),
  b = folder('b', 'a'),
  c = folder('c', 'b'),
  d = folder('d', null, 'First', 'A')
const folders = [c, b, a, d]
const byId = new Map(folders.map((f) => [f.folderId, f]))
assert.equal(isSelfOrDescendant('a', 'a', byId), true)
assert.equal(isSelfOrDescendant('a', 'c', byId), true)
assert.equal(isSelfOrDescendant('c', 'a', byId), false)
assert.equal(isSelfOrDescendant('a', null, byId), false)
assert.equal(isSelfOrDescendant('a', 'd', byId), false)
assert.equal(buildTree(folders)[1].children[0].children[0].folder.folderId, 'c')
assert.deepEqual(buildTree([folder('a', null, 'A', 'a0', true), b, c, folder('orphan', 'missing')]), [])
const ancestry = (id, list) => folderAncestry(id, list).map((f) => f.folderId)
assert.deepEqual(ancestry('c', folders), ['a', 'b', 'c'])
assert.deepEqual(ancestry('d', folders), ['d'])
assert.deepEqual(ancestry(null, folders), [])
assert.deepEqual(ancestry('c', [b, c]), ['b', 'c'], 'a missing parent ends the path')
assert.deepEqual(ancestry('x', [folder('x', 'y'), folder('y', 'x')]), ['y', 'x'], 'a parent loop ends')
assert.equal(fallbackSelection('c', folders), 'b')
assert.equal(fallbackSelection('a', folders), 'd')
assert.equal(fallbackSelection('c', folders, [d]), 'd')
assert.equal(fallbackSelection('a', [a, b, c]), null)
const ties = [folder('z', null, 'ideas'), folder('b', null, 'Ideas'), folder('a', null, 'Apple')]
assert.deepEqual(
  [...ties].sort(sortSiblings).map((f) => f.folderId),
  ['a', 'b', 'z']
)
assert.deepEqual([...ties, d].sort(sortSiblings), [...ties, d].sort(order.compareFolders))
for (const bad of ['', ' ', 'a'.repeat(201), ...'/\\:*?"<>|'.split('').map((ch) => `a${ch}b`), 'a\u0000b'])
  assert.ok(validateFolderName(bad), bad)
assert.equal(validateFolderName('a'.repeat(200)), null)
assert.equal(validateFolderName('Caf\u00e9 plan'), null)
console.log('folder tree: drag guards, tree/order, selection fallback and name rules passed')
