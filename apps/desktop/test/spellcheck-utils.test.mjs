// Spell-check helpers (main/spellcheck-utils.js): the editor context menu and
// the language mapping, both pure so they run without Electron.
//
//   node apps/desktop/test/spellcheck-utils.test.mjs
import assert from 'node:assert/strict'
import path from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const {
  buildEditMenuTemplate,
  resolveSpellLanguages,
  allKnownLanguages,
  resolveDictionaryName,
  dictionaryFilePath,
  allowImageRequest
} = require('../main/spellcheck-utils.js')

const allFlags = { canCut: true, canCopy: true, canPaste: true, canSelectAll: true }
const base = { isEditable: true, mediaType: 'none', misspelledWord: '', dictionarySuggestions: [], editFlags: allFlags }
const labels = (items) => items.map((i) => (i.type === 'separator' ? '---' : i.label))

// misspelled word: up to five suggestions, Add, Ignore, separator, edit items
{
  const items = buildEditMenuTemplate({
    ...base,
    misspelledWord: 'recieve',
    dictionarySuggestions: ['receive', 'relieve', 'reprieve', 'recede', 'reeve', 'sixth-one']
  })
  assert.deepEqual(labels(items), [
    'receive',
    'relieve',
    'reprieve',
    'recede',
    'reeve',
    'Add to dictionary',
    'Ignore',
    '---',
    'Cut',
    'Copy',
    'Paste',
    'Select all'
  ])
  assert.deepEqual(items[0], { type: 'suggestion', label: 'receive', word: 'recieve' })
  assert.deepEqual(items[5], { type: 'action', id: 'addToDictionary', label: 'Add to dictionary', word: 'recieve' })
  assert.deepEqual(items[6], { type: 'action', id: 'ignore', label: 'Ignore', word: 'recieve' })
  assert.equal(items.filter((i) => i.type === 'suggestion').length, 5, 'at most five suggestions')
}

// misspelled word without suggestions still offers Add and Ignore
assert.deepEqual(labels(buildEditMenuTemplate({ ...base, misspelledWord: 'PeerNotes' })).slice(0, 3), [
  'Add to dictionary',
  'Ignore',
  '---'
])

// correct word or empty space: only the edit items; stray suggestions are not shown
{
  const items = buildEditMenuTemplate({ ...base, dictionarySuggestions: ['x'] })
  assert.deepEqual(labels(items), ['Cut', 'Copy', 'Paste', 'Select all'])
  assert.deepEqual(
    items.map((i) => i.role),
    ['cut', 'copy', 'paste', 'selectAll']
  )
  assert.ok(items.every((i) => i.enabled === true))
}

// editFlags drive enabled
{
  const items = buildEditMenuTemplate({
    ...base,
    editFlags: { canCut: false, canCopy: false, canPaste: true, canSelectAll: true }
  })
  assert.deepEqual(
    items.map((i) => [i.label, i.enabled]),
    [
      ['Cut', false],
      ['Copy', false],
      ['Paste', true],
      ['Select all', true]
    ]
  )
  const none = buildEditMenuTemplate({ ...base, editFlags: undefined })
  assert.ok(
    none.every((i) => i.enabled === false),
    'missing editFlags disables everything'
  )
}

// ignored word: no suggestions and no second Ignore, but it can still be added permanently
{
  const items = buildEditMenuTemplate(
    { ...base, misspelledWord: 'recieve', dictionarySuggestions: ['receive'] },
    { ignored: new Set(['recieve']) }
  )
  assert.deepEqual(labels(items), ['Add to dictionary', '---', 'Cut', 'Copy', 'Paste', 'Select all'])
  // a different word is unaffected by the ignored set
  const other = buildEditMenuTemplate(
    { ...base, misspelledWord: 'teh', dictionarySuggestions: ['the'] },
    { ignored: new Set(['recieve']) }
  )
  assert.deepEqual(labels(other).slice(0, 3), ['the', 'Add to dictionary', 'Ignore'])
}

// no menu for non-editable targets and for images (the renderer owns the image menu)
assert.deepEqual(buildEditMenuTemplate({ ...base, isEditable: false }), [])
assert.deepEqual(buildEditMenuTemplate({ ...base, mediaType: 'image' }), [])
assert.deepEqual(buildEditMenuTemplate(null), [])

// ---------- resolveSpellLanguages ----------
const avail = ['de-DE', 'en-GB', 'en-US', 'es-ES', 'fr-FR', 'hi-IN', 'pt-BR']
// empty -> the system default mapped to an available code
assert.deepEqual(resolveSpellLanguages([], avail, ['en-US'], 'win32'), ['en-US'])
assert.deepEqual(resolveSpellLanguages([], avail, ['de'], 'linux'), ['de-DE'], 'primary subtag match')
assert.deepEqual(
  resolveSpellLanguages([], avail, ['xx-XX', 'fr-CA'], 'linux'),
  ['fr-FR'],
  'skips unsupported preferences'
)
assert.deepEqual(resolveSpellLanguages([], avail, ['xx-XX'], 'linux'), ['en-US'], 'falls back to en-US')
assert.deepEqual(
  resolveSpellLanguages([], ['de-DE', 'fr-FR'], ['xx'], 'linux'),
  ['de-DE'],
  'falls back to the first available'
)
assert.deepEqual(resolveSpellLanguages([], [], ['en-US'], 'linux'), [], 'nothing available')
assert.deepEqual(resolveSpellLanguages(undefined, avail, undefined, 'linux'), ['en-US'])
// unknown codes are filtered, duplicates and case differences collapse
assert.deepEqual(resolveSpellLanguages(['en-US', 'zz-ZZ', 'EN-us', 'hi-IN'], avail, ['de'], 'win32'), [
  'en-US',
  'hi-IN'
])
assert.deepEqual(
  resolveSpellLanguages(['zz-ZZ', 5, null], avail, ['de'], 'win32'),
  ['de-DE'],
  'all unknown means the system default'
)
// macOS: the OS decides, so nothing is applied
assert.equal(resolveSpellLanguages(['en-US'], avail, ['en-US'], 'darwin'), null)

assert.equal(allKnownLanguages(['en-US', 'hi-in'], avail), true)
assert.equal(allKnownLanguages([], avail), true)
assert.equal(allKnownLanguages(['en-US', 'zz-ZZ'], avail), false)
assert.equal(allKnownLanguages('en-US', avail), false)
assert.equal(allKnownLanguages([3], avail), false)

// ---------- dictionary protocol fallback ----------
const names = ['en-US-10-1.bdic', 'de-DE-3-0.bdic', 'hi-IN-3-0.bdic', 'notes.txt']
assert.equal(resolveDictionaryName('peernotes-dict://dictionaries/en-US-10-1.bdic', names), 'en-US-10-1.bdic')
assert.equal(
  resolveDictionaryName('peernotes-dict://dictionaries/en-us-10-1.bdic', names),
  'en-US-10-1.bdic',
  'case-insensitive'
)
assert.equal(
  resolveDictionaryName('peernotes-dict://dictionaries/de-de-9-9.bdic', names),
  'de-DE-3-0.bdic',
  'version-independent'
)
assert.equal(resolveDictionaryName('peernotes-dict://dictionaries/fr-FR-3-0.bdic', names), null, 'not bundled')
assert.equal(resolveDictionaryName('peernotes-dict://dictionaries/notes.txt', names), null, 'only .bdic')
assert.equal(
  resolveDictionaryName('peernotes-dict://dictionaries/..%2F..%2Fsecret.bdic', names),
  null,
  'encoded traversal'
)
// the URL parser collapses dot segments, so this can only name the bundled file itself
assert.equal(resolveDictionaryName('peernotes-dict://dictionaries/%2e%2e/en-US-10-1.bdic', names), 'en-US-10-1.bdic')
assert.equal(resolveDictionaryName('peernotes-dict://dictionaries/a%5Cb.bdic', names), null, 'backslash')
assert.equal(resolveDictionaryName('not a url', names), null)

const dir = path.resolve('/tmp/dicts')
assert.equal(dictionaryFilePath(dir, 'en-US-10-1.bdic'), path.join(dir, 'en-US-10-1.bdic'))
assert.equal(dictionaryFilePath(dir, '../x.bdic'), null)
assert.equal(dictionaryFilePath(dir, 'a/b.bdic'), null)
assert.equal(dictionaryFilePath(dir, 'x.txt'), null)
assert.equal(dictionaryFilePath(dir, undefined), null)

// allowImageRequest: only http(s) images are gated by privacy.webImages.
assert.equal(allowImageRequest({ url: 'https://x.com/a.png', resourceType: 'image' }, true), true)
assert.equal(allowImageRequest({ url: 'https://x.com/a.png', resourceType: 'image' }, false), false)
assert.equal(allowImageRequest({ url: 'http://x.com/a.png', resourceType: 'image' }, undefined), false)
assert.equal(allowImageRequest({ url: 'HTTP://x.com/a.png', resourceType: 'image' }, 'on'), false)
assert.equal(allowImageRequest({ url: 'http://localhost:5173/src/main.tsx', resourceType: 'script' }, false), true)
assert.equal(allowImageRequest({ url: 'http://localhost:5173/', resourceType: 'mainFrame' }, false), true)
assert.equal(allowImageRequest({ url: 'data:image/png;base64,AAAA', resourceType: 'image' }, false), true)
assert.equal(allowImageRequest({ url: 'file:///app/logo.png', resourceType: 'image' }, false), true)
assert.equal(allowImageRequest(null, false), true)

// Bundled dictionaries on Linux and Windows, never on macOS.
{
  const { usesBundledDictionaries } = require('../main/spellcheck-utils.js')
  assert.equal(usesBundledDictionaries('linux'), true)
  assert.equal(usesBundledDictionaries('win32'), true)
  assert.equal(usesBundledDictionaries('darwin'), false)
}

console.log('PASS spellcheck-utils.test.mjs')
