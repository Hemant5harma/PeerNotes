// Regression checks for the sidebar fixes; they run in `npm test` without Electron.
// The end-to-end versions (real clicks and measured widths) live in
// test/folder-sidebar-renderer.cjs.
//   cd apps/desktop && npm test
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const read = (file) => fs.readFileSync(path.join(here, '..', 'src', file), 'utf8')

// ---------- re-selecting the open space or folder is a no-op ----------
// selectSpace/selectFolder clear the lists, and the effects that reload them only
// run when the selected id changes. Re-selecting the same id used to leave them empty.
const app = read('App.tsx')
function body(name) {
  const start = app.indexOf(`const ${name} = useCallback(`)
  assert.ok(start >= 0, `${name} exists`)
  return app.slice(start, app.indexOf('[flush]', start))
}
const space = body('selectSpace')
assert.match(space, /if \(spaceId === spaceIdRef\.current\) return/, 'selectSpace returns early for the open space')
assert.ok(space.indexOf('return') < space.indexOf('setFolders([])'), 'selectSpace returns before clearing folders')
const folder = body('selectFolder')
assert.match(
  folder,
  /if \(folderId === selectedFolderIdRef\.current\) return/,
  'selectFolder returns early for the open folder'
)
assert.ok(folder.indexOf('return') < folder.indexOf('setNotes([])'), 'selectFolder returns before clearing notes')

// ---------- button rows span the full width ----------
// Rows that are <button> elements shrink to their text with width: auto.
// The last width declared for each selector is the one that applies.
const css = read('styles.css').replace(/\/\*[\s\S]*?\*\//g, '')
function lastWidth(selector) {
  let width = null
  for (const m of css.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
    const selectors = m[1].split(',').map((s) => s.trim())
    if (!selectors.includes(selector)) continue
    const w = m[2].match(/(?:^|;)\s*width:\s*([^;]+)/)
    if (w) width = w[1].trim()
  }
  return width
}
for (const selector of ['.note-item', '.sidebar-footer-item', '.sidebar-space-row']) {
  assert.equal(lastWidth(selector), 'calc(100% - 16px)', `${selector} rows are full width`)
}

// ---------- one button for Share & members ----------
const sidebar = read('shell/Sidebar.tsx')
const actions = sidebar.slice(
  sidebar.indexOf('sidebar-space-actions'),
  sidebar.indexOf('</div>', sidebar.indexOf('sidebar-space-actions'))
)
assert.equal((actions.match(/<button/g) || []).length, 1, 'the selected space shows one action button')
assert.match(actions, /aria-label="Share & members"/, 'the button is labelled Share & members')

console.log('sidebar papercut tests passed')
