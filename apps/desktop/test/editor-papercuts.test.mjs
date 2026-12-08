// Regression checks for desktop editor fixes; they run in `npm test` without Electron.
// The editor-engine side (read-only guards, line anchors, formatting) is tested
// in packages/editor/test; these check the desktop wiring around it.
//   cd apps/desktop && npm test
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { stripTypeScriptTypes } from 'node:module'

const here = path.dirname(fileURLToPath(import.meta.url))
const read = (file) => fs.readFileSync(path.join(here, '..', 'src', file), 'utf8')

const styles = read('styles.css')
assert.match(styles, /@import .*reading\.css/, 'desktop loads the shared Reading styles')
const reading = fs.readFileSync(path.join(here, '../../../packages/editor/src/reading.css'), 'utf8')
assert.match(reading, /\.pn-table-scroll\s*\{[^}]*overflow-x: auto/, 'wide tables scroll locally')
assert.match(reading, /\.callout-title::before/, 'callout titles have type icons')
assert.match(reading, /\.hljs-keyword/, 'fenced code uses theme-aware syntax colours')
assert.match(styles, /\.pn-code-block:hover \.pn-code-copy/, 'desktop reveals Copy on hover')
assert.match(styles, /\.pn-code-block:focus-within \.pn-code-copy/, 'desktop reveals Copy on keyboard focus')

const app = read('App.tsx')
const start = app.indexOf('async function openWikilink(')
assert.ok(start >= 0, 'openWikilink exists')
const openWikilink = app.slice(start, app.indexOf('function openLink(', start))

// A viewer (read-only space) can follow a [[link]] to an existing note; only
// creating a missing note needs write access.
assert.doesNotMatch(openWikilink, /if \(!selectedSpaceId \|\| !writable\) return/, 'viewers can follow links')
assert.ok(
  openWikilink.indexOf('if (!writable)') > openWikilink.indexOf('if (match)'),
  'the write check comes after an existing note is opened'
)
// [[Note#Heading]] jumps to the heading.
assert.match(openWikilink, /pendingHeadingRef\.current = heading/, 'the heading is kept for the opened note')
assert.match(app, /headingLineFor\(selectedNote\.body, pending\.heading\)/, 'the opened note scrolls to the heading')

test('Desktop asks before creating a missing wikilink and leaves viewers read-only', async () => {
  const source = openWikilink.slice(0, openWikilink.indexOf('\n  }') + 4)
  const run = new Function(
    'deps',
    stripTypeScriptTypes(`
    const { selectedSpaceId, spaceIdRef, writable, call, jumpToHeading, noteIdRef, pendingHeadingRef,
      openNoteInTabs, resolveWriteFolder, selectFolder, loadNotes, loadSpaceNotes,
      addToast, setError, setPendingWikilink } = deps
    ${source}
  `) + '\nreturn openWikilink'
  )
  const calls = []
  const toasts = []
  let pending
  const deps = {
    selectedSpaceId: 'space',
    spaceIdRef: { current: 'space' },
    writable: true,
    call: async (method, params) => {
      calls.push([method, params])
      return method === 'notes.list' ? [] : { noteId: 'created' }
    },
    resolveWriteFolder: async () => 'folder',
    selectFolder: async () => {},
    loadNotes: async () => {},
    loadSpaceNotes: async () => {},
    openNoteInTabs: async () => {},
    addToast: ({ message }) => toasts.push(message),
    setError: (error) => assert.fail(error),
    setPendingWikilink: (value) => {
      pending = value
    }
  }
  await run(deps)('Typo#Heading')
  assert.deepEqual(
    calls.map(([method]) => method),
    ['notes.list']
  )
  assert.equal(pending.name, 'Typo')
  assert.match(app, /onCancel=\{\(\) => \{\s*setPendingWikilink\(null\)/)
  await run(deps)(pending.target, true)
  assert.deepEqual(calls.at(-1), ['notes.createText', { spaceId: 'space', folderId: 'folder', name: 'Typo', text: '' }])
  pending = null
  await run({ ...deps, writable: false })('Missing')
  assert.equal(pending, null)
  assert.equal(toasts.at(-1), 'There’s no note called “Missing”.')
  assert.equal(calls.filter(([method]) => method === 'notes.createText').length, 1)
})

const editor = read('components/NoteEditor.tsx')
// A read-only note offers no "Reset size" (it would edit the note).
assert.match(editor, /imageMenu\?\.hasSize && !disabled/, 'Reset size is hidden for viewers')
// A failed image load clears the hash, so clicking the same image again retries.
const viewer = editor.slice(editor.indexOf('if (!openAttachment || !spaceId)'), editor.indexOf('const closeImage ='))
assert.match(viewer, /\(e\) => \{[\s\S]*setOpenAttachment\(null\)/, 'failed loads reset the open request')
assert.match(editor, /'peernotes:open-attachment', onAttachmentEvent/, 'wiki file cards open the attachment viewer')
// The image menu and viewer close with Esc.
assert.match(editor, /onKeyDown=\{onImageMenuKeyDown\}/, 'the image menu handles keys')
assert.match(editor, /e\.key !== 'Escape'/, 'the image viewer closes on Esc')

assert.match(read('main.tsx'), /^import 'katex\/dist\/katex\.min\.css'$/m, 'Reading loads the KaTeX stylesheet')

console.log('PASS editor-papercuts.test.mjs')
