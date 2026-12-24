// Desktop coverage tests.
//
//   cd apps/desktop && npm test
//
// Commands
//   (a) every shared command marked available on desktop has a desktop handler
//       (and no handler exists for a command that is not available on desktop);
//   (b) every shortcut maps to a known, available, handled command, and every
//       shortcut shown in the UI text matches the registry;
//   (c) every command id used in apps/desktop/src (run('...'), registerCommand
//       ('...'), id literals) is a known command.
// Settings
//   (d) every setting the schema says desktop shows has a registered applier,
//       every applier belongs to a shown setting, the dialog only references
//       schema keys, and applying different values visibly changes something.
//
// The two sides of every comparison come from different places (the shared
// schema/command list vs. the desktop source text and registered appliers), so
// the checks cannot pass by comparing a set with itself. Each check also runs
// once against a deliberately broken fixture to prove it can fail.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { test } from 'node:test'
import { chordFromEvent } from '../src/shortcuts.ts'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const srcDir = path.join(here, '..', 'src')

// ---------- minimal browser stubs (the appliers touch document / window) ----------
const rootState = { dataset: {}, style: {}, zoom: null, invoked: [] }
globalThis.document = {
  documentElement: {
    dataset: rootState.dataset,
    style: {
      setProperty: (k, v) => {
        rootState.style[k] = v
      }
    }
  },
  querySelectorAll: () => []
}
globalThis.window = {
  dispatchEvent: () => true,
  peernotes: {
    invoke: async (method, params) => {
      rootState.invoked.push(method + ':' + JSON.stringify(params))
      return { ok: true, result: method === 'app.getSettings' ? { startAtLogin: false } : {} }
    },
    setZoomFactor: (f) => {
      rootState.zoom = f
    }
  }
}

const shared = await import('@peernotes/shared/commands')
const sharedShortcuts = await import('@peernotes/shared/shortcuts')
const sharedSettings = await import('@peernotes/shared/settings')
const desktopCommands = await import('../src/commands.ts')
await import('../src/settings-appliers.ts')
const store = await import('../src/settings-store.ts')

// ---------- source scanning ----------
function walk(dir, out = []) {
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name)
    if (fs.statSync(full).isDirectory()) walk(full, out)
    else if (/\.(ts|tsx)$/.test(name)) out.push(full)
  }
  return out
}
const sources = walk(srcDir).map((file) => ({
  file: path.relative(srcDir, file).replace(/\\/g, '/'),
  text: fs.readFileSync(file, 'utf8')
}))

function matchAll(text, regex) {
  return [...text.matchAll(regex)].map((m) => m[1])
}

/** Ids registered with registerCommand('id', ...) anywhere in the desktop source. */
export function scanHandlers(srcs) {
  return new Set(srcs.flatMap((s) => matchAll(s.text, /\bregisterCommand\(\s*['"]([^'"]+)['"]/g)))
}

const COMMAND_PREFIX =
  '(?:note|folder|palette|quick|search|settings|mode|sidebar|layout|space|members|attachments|fmt|task|nav|tab|panel|daily)'
// RPC and event names that share a command prefix but are not commands.
const NOT_COMMANDS = new Set(['space.changed', 'note.remoteUpdate', 'note.reload', 'search.query', 'search.build'])

/** Command-id-looking literals and call-site arguments that are not known ids. */
export function scanUnknownIds(srcs, knownIds) {
  const bad = new Set()
  for (const s of srcs) {
    if (s.file === 'commands.ts') continue
    const callSite = matchAll(
      s.text,
      /\b(?:run|runOn|registerCommand|hasHandler|getCommand|shortcutLabel)\(\s*['"]([^'"]+)['"]/g
    )
    const literals = matchAll(s.text, new RegExp(`['"](${COMMAND_PREFIX}\\.[A-Za-z0-9]+)['"]`, 'g'))
    // Strings handed to call() / useBackendEvent() are RPC and event names, not commands.
    const rpc = new Set(matchAll(s.text, /\b(?:call|useBackendEvent)(?:<[^>(]*>)?\(\s*['"]([^'"]+)['"]/g))
    for (const id of [...callSite, ...literals.filter((l) => !rpc.has(l))]) {
      if (!knownIds.has(id) && !NOT_COMMANDS.has(id)) bad.add(`${s.file}: ${id}`)
    }
  }
  return [...bad]
}

/** "Ctrl+X" style shortcut hints written by hand in the UI text. */
export function scanShortcutLiterals(srcs) {
  const found = []
  for (const s of srcs) {
    if (s.file === 'commands.ts' || s.file === 'shortcuts.ts' || s.file.startsWith('shared/')) continue
    for (const m of s.text.matchAll(
      /(?<![\w])((?:Ctrl|Alt|Cmd)\+(?:Shift\+|Alt\+)?(?:[A-Z0-9,\\]|Arrow[A-Za-z]+|F\d+|Del))(?![A-Za-z0-9])/g
    ))
      found.push({ file: s.file, chord: m[1] })
  }
  return found
}

const allIds = new Set([...shared.COMMANDS, ...desktopCommands.WRITING_COMMANDS].map((c) => c.id))
// The source registers a handler for every command a development build offers,
// including developer-only ones (the UI gallery), so compare against that set;
// dev-only-gallery.test.mjs checks that production builds drop them.
const desktopIds = new Set(
  [...shared.commandsFor('desktop', true), ...desktopCommands.WRITING_COMMANDS].map((c) => c.id)
)
assert.ok(
  desktopIds.has('ui.gallery') && !shared.commandsFor('desktop').some((c) => c.id === 'ui.gallery'),
  'ui.gallery is a dev-only command'
)

// ---------- (a) handlers ----------
function checkHandlers(handlers, available) {
  const problems = []
  for (const id of available) if (!handlers.has(id)) problems.push('no desktop handler for available command: ' + id)
  for (const id of handlers)
    if (!available.has(id)) problems.push('handler registered for a command not available on desktop: ' + id)
  return problems
}
const handlers = scanHandlers(sources)
assert.deepEqual(checkHandlers(handlers, desktopIds), [], 'command handler coverage')
assert.ok(desktopIds.size >= 25, 'desktop has a meaningful number of commands (' + desktopIds.size + ')')
// negative control: a missing handler and a handler for an unavailable command are both reported
assert.equal(checkHandlers(new Set([...handlers].filter((id) => id !== 'note.new')), desktopIds).length, 1)
assert.equal(checkHandlers(new Set([...handlers, 'note.saveVersion']), desktopIds).length, 1)
// the removed features really are unavailable on desktop
for (const id of ['note.saveVersion', 'space.settings']) {
  assert.ok(allIds.has(id), id + ' stays in the shared list')
  assert.ok(!desktopIds.has(id), id + ' is not available on desktop')
}
// Tabs are now a desktop feature.
for (const id of ['tab.new', 'tab.close', 'tab.next', 'tab.previous', 'tab.1', 'tab.9']) {
  assert.ok(desktopIds.has(id), id + ' is available on desktop')
}
// space.delete is admin-only: its `when` is the dedicated spaceAdmin condition,
// so the palette never offers it to non-admins (the handler re-checks the role).
assert.equal(shared.getCommand('space.delete')?.when, 'spaceAdmin', 'space.delete is gated on spaceAdmin')
// "+" / Ctrl+T (tab.new) opens the new note in a new tab, not the active tab.
{
  const appSource = sources.find((s) => s.file === 'App.tsx').text
  assert.ok(/createNote\(\s*\{\s*newTab:\s*true\s*\}\)/.test(appSource), 'tab.new passes newTab: true to createNote')
}
// Confirm-before-delete: every note delete goes through one path that honours
// the notes.confirmDelete setting.
{
  const appSource = sources.find((s) => s.file === 'App.tsx').text
  assert.ok(/function requestDeleteNote\(/.test(appSource), 'note delete has one entry point (requestDeleteNote)')
  assert.ok(/if \(confirmDelete\)/.test(appSource), 'note delete honours notes.confirmDelete')
  assert.ok(
    /deleteNoteById\(note: NoteSummary\)[\s\S]{0,200}requestDeleteNote\(/.test(appSource),
    'deleteNoteById routes through requestDeleteNote'
  )
}

// ---------- (b) shortcuts ----------
function checkShortcuts(shortcutMap, handled) {
  const problems = []
  for (const [action, sc] of Object.entries(shortcutMap)) {
    const cmd = desktopCommands.getCommand(action)
    if (!cmd) {
      problems.push('shortcut for unknown command: ' + action)
      continue
    }
    if (!desktopIds.has(action)) {
      problems.push('shortcut for a command not available on desktop: ' + action)
      continue
    }
    if (!handled.has(action)) problems.push('shortcut for a command with no handler: ' + action)
    if (!sc.key) problems.push('shortcut without a key: ' + action)
  }
  return problems
}
// Merge the shared shortcut registry with the keymap the desktop keyboard handler really uses.
const keymap = desktopCommands.buildKeymap(false)
const macKeymap = desktopCommands.buildKeymap(true)
const fromKeymap = Object.fromEntries([...keymap].map(([chord, id]) => [id, { key: chord }]))
assert.deepEqual(
  checkShortcuts({ ...sharedShortcuts.defaultShortcuts, ...fromKeymap }, handlers),
  [],
  'shortcuts map to real commands'
)
assert.ok(keymap.size >= 20, 'keymap has a meaningful number of shortcuts (' + keymap.size + ')')
assert.equal(new Set(keymap.keys()).size, keymap.size)
// no two commands share a chord
const chords = [...keymap.keys()]
assert.equal(
  new Set(chords).size,
  desktopCommands.desktopCommands().filter((c) => c.shortcut).length,
  'no shortcut conflicts'
)
// negative controls
assert.equal(checkShortcuts({ 'note.saveVersion': { key: 'Ctrl+Shift+S' } }, handlers).length, 1)
assert.equal(checkShortcuts({ 'made.up': { key: 'Ctrl+Q' } }, handlers).length, 1)
assert.equal(checkShortcuts({ 'note.new': { key: 'Ctrl+N' } }, new Set()).length, 1)
// removed shortcuts are gone from the keyboard handler
for (const chord of ['Ctrl+Shift+S', 'Ctrl+U']) {
  assert.ok(!keymap.has(chord), chord + ' must not be bound on desktop')
}
// tab shortcuts are bound
for (const chord of ['Ctrl+T', 'Ctrl+W', 'Ctrl+Tab', 'Ctrl+Shift+Tab', 'Ctrl+1', 'Ctrl+9']) {
  assert.ok(keymap.has(chord), chord + ' is bound on desktop')
}
// chord <-> command mapping the keyboard handler relies on
const press = (key, mods = {}) => desktopCommands.chordForEvent({ key, ...mods }, false)
assert.equal(keymap.get(press('n', { ctrlKey: true })), 'note.new')
assert.equal(keymap.get(press('N', { ctrlKey: true, shiftKey: true })), 'folder.new')
assert.equal(keymap.get(press('b', { ctrlKey: true })), 'fmt.bold')
assert.equal(keymap.get(press('ArrowLeft', { altKey: true })), 'nav.back')
assert.equal(keymap.get(press('1', { ctrlKey: true, altKey: true, code: 'Digit1' })), 'fmt.h1')
assert.equal(keymap.get(press('Delete')), 'note.delete')
assert.equal(keymap.get(press(',', { ctrlKey: true })), 'settings.open')
// Regression: on macOS Cmd stands in for Ctrl (Cmd+B bolds), and labels say Cmd.
assert.equal(macKeymap.get(desktopCommands.chordForEvent({ key: 'b', metaKey: true }, true)), 'fmt.bold')
assert.equal(
  macKeymap.get(desktopCommands.chordForEvent({ key: 'N', metaKey: true, shiftKey: true }, true)),
  'folder.new'
)
assert.equal(desktopCommands.chordForEvent({ key: 'b', metaKey: true }, false), 'Cmd+B', 'Windows key stays separate')
assert.equal(desktopCommands.shortcutLabel('note.new', true), 'Cmd+N')
assert.equal(desktopCommands.shortcutLabel('note.new', false), 'Ctrl+N')
{
  const name = 'the daily note uses Ctrl/Cmd+Shift+D and leaves Ctrl/Cmd+D to the editor'
  for (const mac of [false, true]) {
    const modifier = mac ? { metaKey: true } : { ctrlKey: true }
    const plain = desktopCommands.chordForEvent({ key: 'd', ...modifier }, mac)
    const shifted = desktopCommands.chordForEvent({ key: 'D', shiftKey: true, ...modifier }, mac)
    const map = mac ? macKeymap : keymap
    assert.equal(map.has(plain), false, name)
    assert.equal(map.get(shifted), 'daily.open', name)
    assert.equal(desktopCommands.shortcutLabel('daily.open', mac), mac ? 'Cmd+Shift+D' : 'Ctrl+Shift+D', name)
  }
}
// shortcut hints typed by hand in the UI must equal a registry shortcut
const registryChords = new Set(
  desktopCommands
    .desktopCommands()
    .filter((c) => c.shortcut)
    .map((c) => sharedShortcuts.normalizeKey(c.shortcut))
)
const handTyped = scanShortcutLiterals(sources)
const wrongHints = handTyped.filter((h) => !registryChords.has(sharedShortcuts.normalizeKey(h.chord)))
assert.deepEqual(wrongHints, [], 'hand-typed shortcut hints match the command registry')
assert.equal(
  scanShortcutLiterals([{ file: 'x.tsx', text: '<span>Ctrl+Q</span>' }]).filter(
    (h) => !registryChords.has(sharedShortcuts.normalizeKey(h.chord))
  ).length,
  1,
  'negative control: a wrong hint is detected'
)

// ---------- (c) command id literals ----------
assert.deepEqual(scanUnknownIds(sources, allIds), [], 'every command id in apps/desktop/src exists')
assert.deepEqual(
  scanUnknownIds(
    [{ file: 'x.tsx', text: "run('note.nope'); registerCommand('fmt.bld', f); const id = 'mode.liv'" }],
    allIds
  ).length,
  3,
  'negative control: unknown ids are detected'
)
// every command icon used by an available command has a mapping in command-icons.tsx
const iconSource = fs.readFileSync(path.join(srcDir, 'command-icons.tsx'), 'utf8')
const iconKeys = new Set([...iconSource.matchAll(/^\s*'?([a-z0-9-]+)'?:\s*[A-Za-z0-9]+,?$/gm)].map((m) => m[1]))
const missingIcons = shared
  .commandsFor('desktop', true)
  .filter((c) => c.icon && !iconKeys.has(c.icon))
  .map((c) => c.id + ':' + c.icon)
assert.deepEqual(missingIcons, [], 'every command icon is mapped')

// ---------- (d) settings ----------
const shown = sharedSettings.settingsFor('desktop').map((e) => e.key)
for (const key of [
  'appearance.lineSpacing',
  'appearance.margins',
  'editor.focusMode',
  'editor.focusUnit',
  'editor.typewriterScrolling'
]) {
  assert.ok(shown.includes(key), 'desktop exposes the writing setting: ' + key)
}
assert.equal(keymap.get('Ctrl+Shift+F'), 'search.full')
assert.equal(keymap.get('Ctrl+Alt+Shift+F'), 'editor.toggleFocus')
assert.equal(
  desktopCommands.settingShortcutLabel('editor.focusMode'),
  desktopCommands.shortcutLabel('editor.toggleFocus')
)
assert.equal(keymap.get('Ctrl+Alt+T'), 'editor.toggleTypewriter')
const applied = store.appliedKeys()
assert.ok(shown.length >= 8, 'desktop shows a meaningful number of settings (' + shown.length + ')')
assert.deepEqual(sharedSettings.missingApplies(shown, new Set(applied)), [], 'every shown setting has an applier')
assert.deepEqual(
  applied.filter((k) => !shown.includes(k)),
  [],
  'every applier belongs to a setting that desktop shows'
)
assert.deepEqual(sharedSettings.unknownSettings(applied, sharedSettings.settingsSchema), [], 'appliers use schema keys')
// negative controls
assert.deepEqual(sharedSettings.missingApplies([...shown, 'appearance.nope'], new Set(applied)), ['appearance.nope'])
assert.deepEqual(sharedSettings.missingApplies(shown, new Set(applied.slice(1))), [applied[0]])

// the UI only references keys that exist in the schema
const KEY_PREFIX = '(?:appearance|editor|privacy)'
const referenced = []
for (const s of sources) {
  if (s.file === 'settings-appliers.ts') continue // checked above through appliedKeys()
  for (const key of matchAll(
    s.text,
    /(?:useSetting|getSetting|setSetting|registerSetting)(?:<[^>(]*>)?\(\s*['"]([^'"]+)['"]/g
  ))
    referenced.push(`${s.file}: ${key}`)
}
assert.ok(referenced.length > 0, 'the UI references at least one setting key (e.g. useSetting)')
const unknownRefs = referenced.filter((r) => !(r.split(': ')[1] in sharedSettings.settingsSchema))
assert.deepEqual(unknownRefs, [], 'UI references only schema keys')
// the dialog itself must not hard-code keys (it renders from the schema)
const dialogText = sources.find((s) => s.file === 'components/SettingsDialog.tsx').text
assert.ok(/settingsFor\('desktop'\)/.test(dialogText), 'the dialog renders settingsFor(desktop)')
assert.ok(!new RegExp(`['"]${KEY_PREFIX}\\.[A-Za-z0-9]+['"]`).test(dialogText), 'the dialog hard-codes no setting keys')
assert.ok(!/\bkey\}?<\/code>|settings-row-key/.test(dialogText), 'the dialog never prints raw keys')
// removed keys are gone from the schema; old stored values for them are ignored
for (const gone of [
  'appearance.layout',
  'appearance.sidebarWidth',
  'appearance.zoom',
  'appearance.density',
  'storage.cacheLimitGb',
  'advanced.safeMode'
]) {
  assert.ok(!(gone in sharedSettings.settingsSchema), gone + ' removed')
}

// every shown setting has labels, help, a control and human option labels (no raw values)
for (const e of sharedSettings.settingsFor('desktop')) {
  assert.ok(e.label.length > 0 && e.description.length > 0, 'label and help: ' + e.key)
  assert.ok(['segmented', 'cards', 'toggle', 'dots', 'multiselect', 'stepper'].includes(e.control), 'control: ' + e.key)
  assert.ok(!/[a-z]+\.[A-Za-z]+/.test(e.label + e.description), 'no raw key in the text of ' + e.key)
  if (e.type === 'enum') {
    for (const opt of e.options) assert.ok(e.optionLabels && e.optionLabels[opt], `human label for ${e.key}=${opt}`)
  }
}

// Visible effect: for every shown setting, two different values must leave the
// page in two different states (a DOM attribute, a CSS variable, a zoom factor
// or a call to the main process). Old/invalid stored values fall back to defaults.
const snapshot = () =>
  JSON.stringify({ d: rootState.dataset, s: rootState.style, z: rootState.zoom, i: rootState.invoked.slice(-1) })
await store.initSettings({ 'appearance.layout': 'zen', 'appearance.theme': 'not-a-theme', 'editor.openIn': 'source' })
assert.equal(store.getSetting('appearance.theme'), 'default', 'invalid stored value falls back to the default')
assert.equal(store.getSetting('editor.openIn'), 'source', 'valid stored value is restored')
assert.equal(rootState.dataset.theme, 'default', 'init applied the default family')
assert.equal(rootState.dataset.mode, 'system', 'init applied the default mode')
assert.equal(rootState.dataset.openIn, 'source', 'init applied the stored value')
assert.equal(store.getSetting('appearance.layout'), undefined, 'removed keys from old profiles are ignored')

for (const entry of sharedSettings.settingsFor('desktop')) {
  const values =
    entry.type === 'boolean'
      ? [false, true]
      : entry.type === 'stringList'
        ? [[], ['en-US']]
        : entry.type === 'number'
          ? entry.allowedValues
          : [...entry.options]
  const seen = new Set()
  for (const v of values) {
    await store.setSetting(entry.key, v)
    assert.deepEqual(store.getSetting(entry.key), v, 'value stored: ' + entry.key)
    seen.add(snapshot())
  }
  assert.ok(
    seen.size === values.length,
    `changing ${entry.key} must visibly change something (${seen.size} distinct states for ${values.length} values)`
  )
  // reset puts the default back and applies it
  await store.resetSettings([entry.key])
  assert.deepEqual(store.getSetting(entry.key), entry.default, 'reset to default: ' + entry.key)
}
// invalid values are rejected, not applied
const before = snapshot()
await store.setSetting('appearance.theme', 'plaid')
assert.equal(snapshot(), before)
assert.equal(store.getSetting('appearance.theme'), 'default')
// theme and the web-images switch reach the places the editor and main process read
await store.setSetting('appearance.theme', 'nord')
assert.equal(rootState.dataset.theme, 'nord')
assert.ok(
  rootState.invoked.some((c) => c === 'app.setPref:' + JSON.stringify({ key: 'appearance.theme', value: 'nord' })),
  'theme is persisted through the main process'
)
await store.setSetting('privacy.webImages', true)
assert.equal(rootState.dataset.webImages, 'on')
await store.setSetting('appearance.textSize', 'xl')
assert.ok(
  rootState.zoom > 1 && rootState.style['--editor-font-size'] === '20px',
  'text size scales the app and the editor'
)
await store.resetSettings(shown)

// ---------- (e) stored layout + note-list sort ----------
// Stored layout values are read back as they are; anything else is ignored.
const shellLayout = await import('../src/shell/layout.ts')
assert.equal(shellLayout.readStoredLayout('three'), 'three', 'stored values pass through')
assert.equal(shellLayout.readStoredLayout('A'), null, 'unknown stored value is null')
assert.equal(shellLayout.readStoredLayout('focus'), 'focus')
assert.equal(shellLayout.readStoredLayout(null), null, 'nothing stored is null')
assert.equal(shellLayout.readStoredLayout('D'), null, 'unknown stored value is null, not a guess')
assert.equal(shellLayout.readStoredLayout(''), null)
assert.deepEqual(
  ['layout.three', 'layout.two', 'layout.focus', 'note.history', 'note.export'].filter((id) => !desktopIds.has(id)),
  [],
  'the layout commands exist and are available on desktop'
)
assert.equal(keymap.get('Ctrl+.'), 'layout.focus', 'Ctrl+. toggles focus mode')
// Panel sizes: only the three/two keys are read; unknown keys fall back to defaults.
const unknownPanels = shellLayout.readStoredPanelLayouts({ A: { sidebar: 35, notes: 20, editor: 45 } })
assert.deepEqual(
  unknownPanels.three,
  shellLayout.DEFAULT_PANEL_LAYOUTS.three,
  'unknown keys are ignored, defaults used'
)
assert.deepEqual(
  shellLayout.readStoredPanelLayouts(null).three,
  shellLayout.DEFAULT_PANEL_LAYOUTS.three,
  'no stored sizes falls back to defaults'
)
// normalized sizes always cover the mounted panes and never leave an empty column (A15)
assert.deepEqual(
  shellLayout.normalizePanelSizes({ sidebar: 20, notes: 24, editor: 56 }, ['sidebar', 'notes', 'editor']),
  { sidebar: 20, notes: 24, editor: 56 }
)
assert.deepEqual(
  shellLayout.normalizePanelSizes({}, ['notes', 'editor']),
  { notes: 50, editor: 50 },
  'no sizes means an equal share'
)
assert.deepEqual(
  shellLayout.normalizePanelSizes(null, ['editor']),
  { editor: 100 },
  'a single pane takes the whole row'
)
assert.equal(
  Object.values(shellLayout.normalizePanelSizes({ notes: 25, editor: 75 }, ['notes', 'editor'])).reduce(
    (a, b) => a + b,
    0
  ),
  100,
  'sizes always sum to 100'
)
// note-list sort: pinned first, then Edited / Created / Title
const sortFixture = [
  { name: 'Zulu', updatedAt: 5, order: 'z', pinned: false },
  { name: 'alpha', updatedAt: 9, order: 'y', pinned: true },
  { name: 'Mike', updatedAt: 7, order: 'x', pinned: false },
  { name: 'Bravo', updatedAt: 1, order: 'w', pinned: false }
]
assert.deepEqual(
  shellLayout.sortNotes(sortFixture, 'edited').map((n) => n.name),
  ['alpha', 'Mike', 'Zulu', 'Bravo'],
  'edited: pinned first, newest edit next'
)
assert.deepEqual(
  shellLayout.sortNotes(sortFixture, 'created').map((n) => n.name),
  ['alpha', 'Zulu', 'Mike', 'Bravo'],
  'created: pinned first, newest note next'
)
assert.deepEqual(
  shellLayout.sortNotes(sortFixture, 'title').map((n) => n.name),
  ['alpha', 'Bravo', 'Mike', 'Zulu'],
  'title: pinned first, then A to Z'
)
assert.equal(shellLayout.isNoteSort('edited'), true)
assert.equal(shellLayout.isNoteSort('bogus'), false, 'unknown stored sort falls back')

console.log(
  'PASS coverage.test.mjs (' +
    desktopIds.size +
    ' commands, ' +
    keymap.size +
    ' shortcuts, ' +
    shown.length +
    ' settings)'
)

test('Writing Focus and Replace use distinct shortcuts', () => {
  for (const mac of [false, true]) {
    const map = desktopCommands.buildKeymap(mac)
    const mod = mac ? { metaKey: true } : { ctrlKey: true }
    const replace = mac ? { key: 'f', code: 'KeyF', altKey: true } : { key: 'h', code: 'KeyH' }
    assert.equal(map.has(desktopCommands.chordForEvent({ ...mod, ...replace }, mac)), false)
    const focus = { ...mod, key: mac ? '\u00cf' : 'F', code: 'KeyF', altKey: true, shiftKey: true }
    assert.equal(map.get(desktopCommands.chordForEvent(focus, mac)), 'editor.toggleFocus')
  }
})

test('macOS shortcuts preserve Control text bindings and Option-arrow word movement', () => {
  const map = desktopCommands.buildKeymap(true)
  for (const key of ['b', 'n', 'k']) {
    assert.equal(map.has(desktopCommands.chordForEvent({ key, ctrlKey: true }, true)), false)
  }
  for (const [key, command] of [
    ['ArrowLeft', 'nav.back'],
    ['ArrowRight', 'nav.forward']
  ]) {
    assert.equal(map.has(desktopCommands.chordForEvent({ key, altKey: true }, true)), false)
    assert.equal(map.get(desktopCommands.chordForEvent({ key, altKey: true, metaKey: true }, true)), command)
  }
})

test('the shortcut recorder preserves Shift on letter chords', () => {
  assert.equal(chordFromEvent({ key: 'N', metaKey: true, shiftKey: true }), 'Cmd+Shift+N')
})

test('the palette hides mutations for viewers and writing controls in Reading', () => {
  const mutations = [
    'note.new',
    'folder.new',
    'note.pin',
    'note.rename',
    'note.move',
    'note.delete',
    'tab.new',
    'daily.open'
  ]
  const writing = ['editor.toggleFocus', 'editor.toggleTypewriter']
  for (const id of [...mutations, ...writing, 'mode.reading', 'note.export'])
    desktopCommands.registerCommand(id, () => {})
  const context = {
    space: true,
    note: true,
    editable: false,
    navBack: false,
    navForward: false,
    spaceAdmin: false,
    writable: false,
    reading: false
  }
  const titles = (ctx) => new Map(desktopCommands.availableCommands(ctx).map(({ id, title }) => [id, title]))
  const viewer = titles(context)
  for (const id of mutations) assert.equal(viewer.has(id), false, id)
  assert.equal(viewer.has('note.export'), true)
  const reading = titles({ ...context, writable: true, reading: true })
  for (const id of mutations) assert.equal(reading.has(id), true, id)
  for (const id of writing) assert.equal(reading.has(id), false, id)
  assert.equal(reading.get('mode.reading'), 'Toggle Reading mode')
  const editing = titles({ ...context, writable: true, editable: true })
  for (const id of writing) assert.equal(editing.has(id), true, id)
})

test('desktop handwriting keeps note actions but skips text editing and AI writing in the palette and shortcuts', () => {
  const previous = desktopCommands.getCommandContext()
  const text = { ...previous, note: true, writable: true, editable: true }
  const ink = { ...text, handwritten: true, editable: false }
  const writing = [
    'aiWriting.open',
    'aiWriting.summary',
    'mode.source',
    'mode.reading',
    'fmt.bold',
    'editor.toggleFocus'
  ]
  const actions = ['note.history', 'note.pin', 'note.move']
  const ran = []
  for (const id of [...writing, ...actions]) desktopCommands.registerCommand(id, () => ran.push(id))
  try {
    desktopCommands.setCommandContext(ink)
    const palette = desktopCommands.availableCommands().map((command) => command.id)
    for (const id of writing) {
      assert.equal(palette.includes(id), false, id)
      assert.equal(desktopCommands.run(id), false, id)
    }
    for (const id of actions) {
      assert.ok(palette.includes(id), id)
      assert.ok(desktopCommands.run(id), id)
    }
    desktopCommands.setCommandContext(text)
    for (const id of writing) assert.ok(desktopCommands.run(id), id)
    assert.deepEqual(ran, [...actions, ...writing])
  } finally {
    desktopCommands.setCommandContext(previous)
  }
})
