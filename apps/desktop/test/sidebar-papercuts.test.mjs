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

// ---------- a focused note row owns Delete and F2 ----------
const noteList = read('shell/NoteList.tsx')
assert.match(noteList, /e\.key === 'Delete'\) onDelete\(\)/, 'Delete on a note row deletes that row')
assert.match(noteList, /aria-current=\{selected \? 'true' : undefined\}/, 'the open note is announced')

// ---------- a failed note load is not shown as an empty folder ----------
assert.ok(
  noteList.indexOf('noteLoadError && notes.length === 0') < noteList.indexOf('This folder is empty.'),
  'the load error is checked before the empty state'
)
assert.match(app, /setNoteLoadError\(true\)/, 'loadNotes records a failure')

// ---------- the overlay stays open until a note is picked ----------
assert.doesNotMatch(
  app,
  /selectFolderFromSidebar|selectSpaceFromSidebar/,
  'choosing a space or folder keeps the overlay'
)
assert.match(
  app,
  /onSelectNote: async \(noteId: string\) => \{\s*await openNoteInTabs\(noteId\)\s*if \(!leftInline\) setSidebarOpen\(false\)/,
  'choosing a note closes the overlay'
)

// ---------- other spaces' collapsed folders are kept ----------
assert.doesNotMatch(
  app,
  /\[\.\.\.prev\]\.filter\(\(id\) => byId\.has\(id\)\)/,
  'collapsed folders are not pruned per space'
)

// ---------- long lists: foldable sections, one-line spaces, selected rows in view ----------
assert.match(sidebar, /peernotes\.sidebarClosedSections/, 'folded sections are remembered')
assert.match(
  sidebar,
  /spaces\.filter\(\(s\) => s\.spaceId === selectedSpaceId\)/,
  'folded Spaces still shows the open space'
)
assert.doesNotMatch(sidebar, /sidebar-space-description/, 'space rows are one line')
assert.match(sidebar, /\.sidebar-space-row\.selected'\)\?\.scrollIntoView/, 'the open space scrolls into view')
assert.match(sidebar, /rows\.current\.get\(selectedFolderId\)\?\.scrollIntoView/, 'the open folder scrolls into view')
assert.match(sidebar, /foldersLoading \? \(/, 'folders show a loading state, not "No folders yet"')
assert.match(sidebar, /run\('search\.full'\)/, 'the sidebar search button searches note text')

console.log('sidebar papercut tests passed')
