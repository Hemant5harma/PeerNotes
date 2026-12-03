const test = require('brittle')
const b4a = require('b4a')
const { validateEvent, cleanName } = require('../lib/schema')
const { SCHEMA_VERSION, FUTURE_SKEW_MS } = require('../lib/constants')
const K = require('../lib/keys')

const WRITER = 'aa'.repeat(32)
const SP = 'bb'.repeat(32)
const PERSON = 'cc'.repeat(32)
const ID32 = 'dd'.repeat(16)
const ID64 = 'ee'.repeat(32)
const BLOB = b4a.toString(
  b4a.from(JSON.stringify({ e: 1, byteOffset: 0, blockOffset: 0, blockLength: 1, byteLength: 1 })),
  'base64'
)

function ev2(type, fields, over = {}) {
  return {
    v: 2,
    type,
    id: '11'.repeat(16),
    sp: SP,
    ts: Date.now(),
    writer: WRITER,
    ...fields,
    ...over
  }
}

function ok(type, fields, over) {
  return validateEvent(ev2(type, fields, over), over && over.writer ? over.writer : WRITER)
}

test('valid event of each type passes', function (t) {
  const cases = [
    ['space.init', { name: 'Personal', kind: 'personal', person: PERSON, deviceLabel: 'PC' }],
    ['space.rename', { name: 'Renamed' }],
    ['member.add', { person: PERSON, role: 'editor', displayName: 'Ana' }],
    ['member.update', { person: PERSON, role: 'viewer', displayName: '' }],
    ['member.remove', { person: PERSON }],
    ['device.add', { person: PERSON, target: WRITER, label: 'Phone' }],
    ['device.remove', { target: WRITER }],
    ['device.label', { target: WRITER, label: 'Laptop' }],
    ['device.request', { spaceId: SP }],
    ['keys.put', { spaceId: SP, encryptionKey: ID64, name: 'Shared', role: 'editor' }],
    ['keys.remove', { spaceId: SP }],
    ['settings.put', { key: 'theme', value: { id: 'graphite' } }],
    ['theme.put', { themeId: ID32, theme: { name: 'Graphite', mode: 'dark', tokens: {} } }],
    ['theme.remove', { themeId: ID32 }],
    ['snippet.put', { snippetId: ID32, name: 'Compact', css: 'body{}', enabled: true }],
    ['snippet.remove', { snippetId: ID32 }],
    ['smart.put', { smartId: ID32, name: 'Pinned', query: 'is:pinned', icon: null, order: 'a0' }],
    ['smart.remove', { smartId: ID32 }],
    ['folder.create', { folderId: ID32, parentId: null, name: 'Work', order: 'a0' }],
    ['folder.update', { folderId: ID32, name: 'Work2', color: '#ff0000' }],
    ['folder.delete', { folderId: ID32 }],
    ['folder.restore', { folderId: ID32 }],
    ['note.create', { noteId: ID32, folderId: ID32, name: 'Ideas', order: 'a0' }],
    ['note.update', { noteId: ID32, update: b4a.toString(b4a.from([1, 2, 3]), 'base64') }],
    ['note.meta', { noteId: ID32, pinned: true, favorite: false }],
    ['note.delete', { noteId: ID32 }],
    ['note.restore', { noteId: ID32 }],
    ['note.version', { noteId: ID32, label: null, text: b4a.toString(b4a.from('hello'), 'base64'), author: 'user' }],
    [
      'attachment.add',
      { hash: ID64, name: 'a.png', mime: 'image/png', size: 10, stored: 'raw', blob: BLOB, blobsKey: ID64, thumb: null }
    ],
    ['attachment.delete', { hash: ID64 }],
    ['attachment.restore', { hash: ID64 }]
  ]
  for (const [type, fields] of cases) {
    t.alike(ok(type, fields), { ok: true }, type + ' should pass')
  }
})

test('extra key → bad-keys', function (t) {
  const r = ok('space.rename', { name: 'N', extra: 1 })
  t.is(r.reason, 'bad-keys')
})

test('writer mismatch → writer-mismatch', function (t) {
  const e = ev2('space.rename', { name: 'N' }, { writer: 'ff'.repeat(32) })
  const r = validateEvent(e, WRITER)
  t.is(r.reason, 'writer-mismatch')
})

test('name with forbidden characters → bad-name', function (t) {
  for (const bad of ['a/b', 'a\\b', 'a:b', 'a*b', 'a?b', 'a"b', 'a<b', 'a>b', 'a|b', 'a\u0000b']) {
    t.is(ok('space.rename', { name: bad }).reason, 'bad-name', JSON.stringify(bad))
  }
})

test('v:5 → unsupported; v:0 / v:"2" → bad-version', function (t) {
  t.ok(ok('space.rename', { name: 'N' }, { v: 5 }).unsupported)
  t.is(ok('space.rename', { name: 'N' }, { v: 0 }).reason, 'bad-version')
  t.is(ok('space.rename', { name: 'N' }, { v: '2' }).reason, 'bad-version')
})

test('space.rules is not an event type', function (t) {
  t.is(ok('space.rules', { rules: 2 }, { v: 4 }).reason, 'unknown-type')
})

test('unknown type → unknown-type', function (t) {
  t.is(ok('nonsense', { name: 'N' }).reason, 'unknown-type')
})

test('folder.update rejects unknown keys but allows optional subset', function (t) {
  t.alike(ok('folder.update', { folderId: ID32 }), { ok: true })
  t.alike(ok('folder.update', { folderId: ID32, sort: 'manual', view: 'cards' }), { ok: true })
  t.is(ok('folder.update', { folderId: ID32, bogus: 1 }).reason, 'bad-keys')
})

test('note.update validates base64 + size bound', function (t) {
  t.is(ok('note.update', { noteId: ID32, update: 'not base64!!!' }).reason, 'bad-update')
  // z must be 0/1
  t.is(ok('note.update', { noteId: ID32, update: 'AAAA', z: 2 }).reason, 'bad-z')
})

test('attachment.add requires an encrypted blob locator', function (t) {
  const base = { hash: ID64, name: 'a', mime: 't', size: 1, stored: 'raw', blobsKey: ID64, thumb: null }
  t.is(ok('attachment.add', { ...base, blob: BLOB }).ok, true)
  t.is(
    ok('attachment.add', { ...base, blob: b4a.toString(b4a.from(JSON.stringify({ byteOffset: 0 })), 'base64') }).reason,
    'bad-blob'
  )
  t.is(ok('attachment.add', { ...base, blob: 'AAAA' }).reason, 'bad-blob')
})

test('attachment.add requires thumb null or valid base64', function (t) {
  t.is(
    ok('attachment.add', {
      hash: ID64,
      name: 'a',
      mime: 't',
      size: 1,
      stored: 'raw',
      blob: BLOB,
      blobsKey: ID64,
      thumb: '###'
    }).reason,
    'bad-thumb'
  )
})

test('cleanName strips forbidden chars and control chars, trims, caps length', function (t) {
  t.is(cleanName('  a/b:c*d?e"f<g>h|i  '), 'abcdefghi')
  t.is(cleanName('x\u0001y'), 'xy')
  const long = 'a'.repeat(500)
  t.is(cleanName(long).length, 200)
})

test('ordering constants and derived fields stay local to apply', function (t) {
  t.is(SCHEMA_VERSION, 4)
  t.is(FUTURE_SKEW_MS, 5 * 60 * 1000)
  t.is(K.ORDER, 'order')
  t.is(ok('space.rename', { name: 'N', orderTs: 1 }).reason, 'bad-keys')
})
