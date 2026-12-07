// Regression checks for desktop editor fixes; they run in `npm test` without Electron.
// The editor-engine side (read-only guards, line anchors, formatting) is tested
// in packages/editor/test; these check the desktop wiring around it.
//   cd apps/desktop && npm test
import assert from 'node:assert/strict'
import { test } from 'node:test'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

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

test('the desktop editor reports note statistics to the status bar', () => {
  assert.match(editor, /onWritingStats:/)
  assert.match(read('shell/EditorPane.tsx'), /onWritingStats=\{onWritingStats\}/)
  assert.match(app, /onWritingStats=\{setWritingStats\}/)
  assert.match(read('shell/StatusBar.tsx'), /<button[\s\S]*?className="status-writing-stats"/)
})

test('desktop writing focus and typewriter settings reach the open editor', () => {
  assert.match(editor, /setWritingModes\(focusMode \? focusUnit : null, typewriter\)/)
  assert.match(editor, /pn-typewriter/)
  assert.match(read('components/SettingsDialog.tsx'), /entry\.control === 'stepper'/)
})

test('the shared editor names its textbox for desktop screen readers', () => {
  const engine = fs.readFileSync(path.join(here, '../../../packages/editor/src/editor.ts'), 'utf8')
  assert.match(engine, /EditorView\.contentAttributes\.of\(\{ 'aria-label': 'Note body' \}\),\s*\.\.\.\(this\.mobile/)
})
