const test = require('brittle')
const tmp = require('test-tmp')
const b4a = require('b4a')
const SpacesCore = require('../lib/core')
const createDispatcher = require('../lib/dispatcher')
const reader = require('../lib/reader')
const K = require('../lib/keys')
const { excerptOf } = require('../lib/excerpt')
const { createApply } = require('../lib/apply')
const { MAX_AUTO_VERSIONS } = require('../lib/constants')
const { testnet, waitFor, fakeView, fakeHost, node, newId } = require('./helpers')

// Version history, note excerpts and the daily note (docs/developers/note-history.md).

const MIN = 60 * 1000

function withoutSize(version) {
  const header = { ...version }
  delete header.size
  return header
}

test('history: Typing does not add an excerpt event per keystroke', async (t) => {
  const { core, space, spaceId, folderId } = await makeClockCore(t, {
    commitTiming: { idleMs: 100, maxPendingMs: 300 }
  })
  await space.syncReady
  space.journal.groupMs = 1
  const { noteId } = await core.noteCreateText({ spaceId, folderId, name: 'N', text: '' })
  const Y = require('yjs')
  const doc = new Y.Doc()
  const events = []
  const write = space.write.bind(space)
  space.write = async (type, ...args) => {
    const result = await write(type, ...args)
    events.push(type)
    return result
  }
  const end = Date.now() + 1000 // ten seconds at the same 10:1 scale as commit-batch
  while (Date.now() < end) {
    const before = Y.encodeStateVector(doc)
    doc.getText('md').insert(0, 'word ')
    await core.noteUpdate({ spaceId, noteId, update: b4a.toString(Y.encodeStateAsUpdate(doc, before), 'base64') })
    await new Promise((resolve) => setTimeout(resolve, 15))
  }
  await core.notesClose({ spaceId, noteId })
  const updates = events.filter((type) => type === 'note.update').length
  const excerpts = events.filter((type) => type === 'note.excerpt').length
  t.ok(updates > 1 && updates <= 4)
  t.ok(excerpts > 0 && excerpts <= updates, 'at most one excerpt per commit')
  const before = Y.encodeStateVector(doc)
  doc.getText('md').insert(doc.getText('md').length, '   \n   ')
  await core.noteUpdate({ spaceId, noteId, update: b4a.toString(Y.encodeStateAsUpdate(doc, before), 'base64') })
  await core.notesClose({ spaceId, noteId })
  t.is(events.filter((type) => type === 'note.excerpt').length, excerpts, 'unchanged excerpt adds no event')
  doc.destroy()
})

// A core whose clock the test controls (core.now is injected into every Space clock).
async function makeClockCore(t, opts = {}) {
  const clock = { t: 1700000000000 }
  const core = new SpacesCore({ storageDir: await tmp(t), bootstrap: [], now: () => clock.t, ...opts })
  await core.open()
  t.teardown(() => core.close())
  const space = await core.ensurePersonalSpace({ seed: false })
  const { folderId } = await core.folderCreate({ spaceId: space.id, name: 'Work', order: 'a0' })
  return { core, clock, spaceId: space.id, folderId, space }
}

async function settle(space) {
  await Promise.allSettled([...space._bg])
}

test('history: Note Info reads at most four headers, even across tied timestamps and device renames', async (t) => {
  const view = fakeView()
  const noteId = newId()
  const writer = 'aa'.repeat(32)
  await view.put(K.device(writer), { writer, label: 'Phone' })
  const stream = view.createReadStream
  let rows = 0
  view.createReadStream = async function* (range, options) {
    for await (const row of stream(range, options)) {
      if (row.key.startsWith('ver/')) {
        rows++
        Object.defineProperty(row.value, 'text', {
          get() {
            throw new Error('summary read a snapshot body')
          }
        })
      }
      yield row
    }
  }
  const ids = []
  for (let count = 0; count <= 205; count++) {
    if (count) {
      const id = count.toString(16).padStart(32, '0')
      ids.unshift(id)
      const ts = count === 1 ? 1 : 20
      await view.put(K.ver(noteId, ts.toString(16).padStart(16, '0'), id), { writer, label: 'Draft ' + count })
    }
    if (![0, 1, 3, 205].includes(count)) continue
    if (count === 205) await view.put(K.device(writer), { writer, label: 'Renamed' })
    rows = 0
    const { recent, oldestCreatedAt } = await reader.historySummary(view, noteId)
    t.alike(
      recent.map((v) => v.versionId),
      ids.slice(0, 3)
    )
    t.is(oldestCreatedAt, count ? 1 : null)
    t.ok(rows <= 4)
    if (count) t.is(recent[0].deviceName, count === 205 ? 'Renamed' : 'Phone')
  }
})

test('history: first snapshot on create, auto snapshot after a 10 minute gap', async function (t) {
  t.timeout(60000)
  const { core, clock, spaceId, folderId, space } = await makeClockCore(t)
  const { noteId } = await core.noteCreateText({ spaceId, folderId, name: 'Ideas', text: 'v1' })

  let h = await core.noteHistory({ spaceId, noteId })
  t.is(h.length, 1, 'snapshot on create')
  t.is(h[0].kind, 'auto')
  t.is(h[0].label, null)
  t.is(h[0].size, 2)
  t.is(h[0].deviceId, space.myWriter)
  t.ok(h[0].deviceName.length > 0, 'device name present')
  t.absent('text' in h[0], 'list carries no text')

  clock.t += 1 * MIN
  await core.noteUpdateText({ spaceId, noteId, text: 'v2' })
  clock.t += 5 * MIN
  await core.noteUpdateText({ spaceId, noteId, text: 'v3' })
  h = await core.noteHistory({ spaceId, noteId })
  t.is(h.length, 1, 'no new snapshot inside the 10 minute gap')

  clock.t += 6 * MIN // 12 min since the create snapshot
  await core.noteUpdateText({ spaceId, noteId, text: 'v4' })
  h = await core.noteHistory({ spaceId, noteId })
  t.is(h.length, 2, 'snapshot after the gap')
  t.ok(h[0].createdAt > h[1].createdAt, 'newest first')
  t.is(
    (await core.noteVersionGet({ spaceId, noteId, versionId: h[0].versionId })).text,
    'v3',
    'snapshot holds the text at the moment of the first change after the gap'
  )
  t.is((await core.noteVersionGet({ spaceId, noteId, versionId: h[1].versionId })).text, 'v1')

  // editor path (raw Yjs updates) snapshots too
  clock.t += 11 * MIN
  const doc = await reader.loadNoteDoc(space.view, noteId)
  const Y = require('yjs')
  const before = Y.encodeStateVector(doc)
  doc.getText('md').insert(0, 'X')
  await core.noteUpdate({ spaceId, noteId, update: b4a.toString(Y.encodeStateAsUpdate(doc, before), 'base64') })
  await core.notesClose({ spaceId, noteId })
  h = await core.noteHistory({ spaceId, noteId })
  t.is(h.length, 3, 'raw update snapshots after the gap')
  t.is((await core.noteVersionGet({ spaceId, noteId, versionId: h[0].versionId })).text, 'v4')

  // unchanged text never produces a duplicate snapshot
  clock.t += 11 * MIN
  await core.noteUpdateText({ spaceId, noteId, text: 'Xv4' }) // same as current -> no-op
  t.is((await core.noteHistory({ spaceId, noteId })).length, 3, 'no-op write adds nothing')
  await settle(space)
})

test('history: named version, errors, label cleaning, RPCs', async function (t) {
  t.timeout(60000)
  const { core, clock, spaceId, folderId } = await makeClockCore(t)
  const d = createDispatcher(() => core)
  const { noteId } = await core.noteCreateText({ spaceId, folderId, name: 'Plan', text: 'draft one' })
  clock.t += 1000

  const saved = await d.handle('notes.saveVersion', { spaceId, noteId, label: '  First draft\n' })
  t.is(saved.ok, true)
  t.is(saved.result.kind, 'named')
  t.is(saved.result.label, 'First draft')
  const h = await d.handle('notes.history', { spaceId, noteId })
  t.is(h.ok, true)
  t.is(h.result.length, 2)
  t.is(h.result[0].versionId, saved.result.versionId)
  t.is(h.result[0].kind, 'named')
  const summary = await d.handle('notes.historySummary', { spaceId, noteId })
  t.is(summary.ok, true)
  t.alike(summary.result, {
    recent: h.result.map(withoutSize),
    oldestCreatedAt: h.result[1].createdAt
  })
  t.is(h.result[0].size, 9)
  t.is((await d.handle('notes.historySummary', { spaceId, noteId: newId() })).error.code, 'NOT_FOUND')
  t.is((await d.handle('notes.historySummary', { spaceId, noteId: '' })).error.code, 'INVALID_INPUT')
  const v = await d.handle('notes.version', { spaceId, noteId, versionId: saved.result.versionId })
  t.is(v.result.text, 'draft one')
  t.is(v.result.label, 'First draft')

  const missing = await d.handle('notes.version', { spaceId, noteId, versionId: 'ab'.repeat(16) })
  t.is(missing.ok, false)
  t.is(missing.error.code, 'NOT_FOUND')
  const bad = await d.handle('notes.restoreVersion', { spaceId, noteId, versionId: 'nope' })
  t.is(bad.error.code, 'INVALID_INPUT')
  const noLabel = await d.handle('notes.saveVersion', { spaceId, noteId })
  t.is(noLabel.error.code, 'INVALID_INPUT')
  const blank = await core.noteSaveVersion({ spaceId, noteId, label: '   ' })
  t.is(blank.label, 'Saved version', 'blank label gets a default')
})

test('history: restore is reversible; copy as note', async function (t) {
  t.timeout(60000)
  const { core, clock, spaceId, folderId } = await makeClockCore(t)
  const d = createDispatcher(() => core)
  const { noteId } = await core.noteCreateText({ spaceId, folderId, name: 'Essay', text: 'alpha' })
  clock.t += 1000
  const named = await core.noteSaveVersion({ spaceId, noteId, label: 'Alpha' })
  clock.t += 1000
  await core.noteUpdateText({ spaceId, noteId, text: 'alpha beta gamma' })

  const r = await d.handle('notes.restoreVersion', { spaceId, noteId, versionId: named.versionId })
  t.is(r.ok, true)
  t.is((await core.noteGet({ spaceId, noteId })).body, 'alpha', 'text restored')
  t.is(r.result.restoredVersionId, named.versionId)

  const h = await core.noteHistory({ spaceId, noteId })
  const backup = h.find((x) => x.versionId === r.result.backupVersionId)
  t.is(backup.kind, 'restore', 'restore recorded as its own kind')
  t.is(h[0].versionId, backup.versionId, 'newest entry is the restore snapshot')
  const summary = await core.noteHistorySummary({ spaceId, noteId })
  t.alike(summary.recent, h.slice(0, 3).map(withoutSize))
  t.is(summary.oldestCreatedAt, h[h.length - 1].createdAt)
  t.is(
    (await core.noteVersionGet({ spaceId, noteId, versionId: backup.versionId })).text,
    'alpha beta gamma',
    'snapshot holds the text before the restore'
  )

  // undo the restore by restoring the restore-snapshot
  await core.noteRestoreVersion({ spaceId, noteId, versionId: backup.versionId })
  t.is((await core.noteGet({ spaceId, noteId })).body, 'alpha beta gamma', 'restore undone')
  t.is((await core.noteHistory({ spaceId, noteId })).filter((x) => x.kind === 'restore').length, 2)

  // copy as new note
  const c = await d.handle('notes.copyVersionAsNote', { spaceId, noteId, versionId: named.versionId })
  t.is(c.ok, true)
  t.is(c.result.folderId, folderId)
  const copy = await core.noteGet({ spaceId, noteId: c.result.noteId })
  t.is(copy.name, 'Essay (copy)')
  t.is(copy.folderId, folderId)
  t.is(copy.body, 'alpha')
  t.not(c.result.noteId, noteId)
  t.is((await core.noteGet({ spaceId, noteId })).body, 'alpha beta gamma', 'original untouched by copy')
})

test('history: ai edits are snapshotted as kind ai before the change', async function (t) {
  t.timeout(60000)
  const { core, clock, spaceId, folderId } = await makeClockCore(t)
  const { noteId } = await core.noteCreateText({ spaceId, folderId, name: 'A', text: 'mine' })
  clock.t += 1000
  await core.noteUpdateText({
    spaceId,
    noteId,
    text: 'mine + ai',
    author: 'ai',
    label: 'Edited by AI (Claude Desktop)'
  })
  const h = await core.noteHistory({ spaceId, noteId })
  t.is(h[0].kind, 'ai')
  t.is(h[0].label, 'Edited by AI (Claude Desktop)')
  t.is((await core.noteVersionGet({ spaceId, noteId, versionId: h[0].versionId })).text, 'mine')
})

test('history: auto snapshots are capped per note, named ones are kept (apply)', async function (t) {
  const A = 'aa'.repeat(32)
  const SP = 'dd'.repeat(32)
  const P = '11'.repeat(32)
  const view = fakeView()
  const host = fakeHost()
  const apply = createApply()
  const ev = (type, fields, ts) => ({ v: 2, type, id: newId(), sp: SP, ts, writer: A, ...fields })
  const run = (e) => apply([node(A, e)], view, host)
  const text = (s) => b4a.toString(b4a.from(s), 'base64')
  await run(ev('space.init', { name: 'P', kind: 'personal', person: P, deviceLabel: 'PC' }, 1))
  const folderId = 'aa'.repeat(16)
  const noteId = 'bb'.repeat(16)
  await run(ev('folder.create', { folderId, parentId: null, name: 'F', order: 'a0' }, 2))
  await run(ev('note.create', { noteId, folderId, name: 'N', order: 'a0' }, 3))
  await run(ev('note.version', { noteId, label: 'keep me', text: text('named'), author: 'user' }, 4)) // oldest of all
  for (let i = 0; i < MAX_AUTO_VERSIONS + 5; i++) {
    await run(ev('note.version', { noteId, label: null, text: text('auto' + i), author: 'user' }, 10 + i))
  }
  const keys = [...view._map.keys()].filter((k) => k.startsWith('ver/' + noteId + '/'))
  const vals = keys.map((k) => view._map.get(k))
  t.is(vals.filter((x) => x.label === null).length, MAX_AUTO_VERSIONS, 'autos capped')
  t.is(vals.filter((x) => x.label === 'keep me').length, 1, 'named version kept')
  t.ok(
    vals.some((x) => x.label === null && x.text === text('auto' + (MAX_AUTO_VERSIONS + 4))),
    'newest auto kept'
  )
  t.absent(
    vals.some((x) => x.label === null && x.text === text('auto0')),
    'oldest auto dropped'
  )
  // restore / ai kinds are never pruned
  await run(ev('note.version', { noteId, label: null, text: text('r'), author: 'restore' }, 9999))
  t.is([...view._map.keys()].filter((k) => k.startsWith('ver/' + noteId + '/')).length, MAX_AUTO_VERSIONS + 2)
  const summary = await reader.historySummary(view, noteId)
  t.is(summary.oldestCreatedAt, 4, 'summary still starts at the named version after pruning')
  t.is(summary.recent[0].kind, 'restore')

  // note.create / folder.create are idempotent on the id; note.excerpt applies
  await run(ev('note.meta', { noteId, name: 'Renamed' }, 10000))
  await run(ev('note.create', { noteId, folderId, name: 'N', order: 'a0' }, 10001))
  t.is(view._map.get(K.note(noteId)).name, 'Renamed', 'repeated note.create does not reset the note')
  await run(ev('note.excerpt', { noteId, excerpt: 'hello' }, 10002))
  t.is(view._map.get(K.note(noteId)).excerpt, 'hello')
})

test('history: read-only member can list/read but not save, restore or copy', async function (t) {
  t.timeout(120000)
  const tn = await testnet(t)
  const a = new SpacesCore({ storageDir: await tmp(t), bootstrap: tn.bootstrap })
  const b = new SpacesCore({ storageDir: await tmp(t), bootstrap: tn.bootstrap })
  await a.open()
  await b.open()
  t.teardown(() => a.close())
  t.teardown(() => b.close())

  const shared = await a.createSharedSpace('Team')
  const spaceId = shared.id
  const requests = []
  a.on('event', (n, data) => {
    if (n === 'link.request') requests.push(data)
  })
  const lnk = await a.linkCreate({ spaceId, role: 'viewer' })
  const joining = b.joinWithCode({ code: lnk.code })
  joining.catch(() => {})
  await waitFor(() => requests.length > 0, 60000)
  await a.linkRespond({ linkId: lnk.linkId, requestId: requests[0].requestId, allow: true })
  await joining
  await waitFor(() => b.spaces.get(spaceId).writable, 60000)

  const { folderId } = await a.folderCreate({ spaceId, name: 'Docs', order: 'a0' })
  const { noteId } = await a.noteCreateText({ spaceId, folderId, name: 'Spec', text: 'v1 text' })
  const saved = await a.noteSaveVersion({ spaceId, noteId, label: 'Release' })
  await waitFor(async () => {
    const notes = await b.notesList({ spaceId })
    if (!notes.some((n) => n.noteId === noteId)) return false
    try {
      return (await b.noteHistory({ spaceId, noteId })).some((h) => h.versionId === saved.versionId)
    } catch {
      return false
    }
  }, 60000)
  await waitFor(async () => (await b.spaces.get(spaceId).myRole()) === 'viewer', 60000)

  const h = await b.noteHistory({ spaceId, noteId })
  t.ok(h.length >= 2, 'viewer lists history')
  t.is(
    (await b.noteVersionGet({ spaceId, noteId, versionId: saved.versionId })).text,
    'v1 text',
    'viewer reads a version'
  )

  const db = createDispatcher(() => b)
  for (const [method, params] of [
    ['notes.restoreVersion', { spaceId, noteId, versionId: saved.versionId }],
    ['notes.saveVersion', { spaceId, noteId, label: 'nope' }],
    ['notes.copyVersionAsNote', { spaceId, noteId, versionId: saved.versionId }]
  ]) {
    const res = await db.handle(method, params)
    t.is(res.ok, false, method + ' refused')
    t.is(res.error.code, 'NOT_WRITABLE', method + ' code')
  }
  t.is((await a.noteGet({ spaceId, noteId })).body, 'v1 text', 'note unchanged')
})

test('history: replicates between two linked devices (both directions)', async function (t) {
  t.timeout(180000)
  const tn = await testnet(t)
  const a = new SpacesCore({ storageDir: await tmp(t), bootstrap: tn.bootstrap, platform: 'windows' })
  const b = new SpacesCore({ storageDir: await tmp(t), bootstrap: tn.bootstrap, platform: 'android' })
  await a.open()
  await b.open()
  t.teardown(() => a.close())
  t.teardown(() => b.close())
  await a.ensurePersonalSpace()
  await b.ensurePersonalSpace()
  const requests = []
  a.on('event', (n, d) => {
    if (n === 'link.request') requests.push(d)
  })
  const lnk = await a.accountLinkCreate()
  const joining = b.accountLinkJoin({ code: lnk.code, deviceName: 'Pixel' })
  joining.catch(() => {})
  await waitFor(() => requests.length > 0, 60000)
  await a.linkRespond({ linkId: lnk.linkId, requestId: requests[0].requestId, allow: true })
  await joining

  const personal = (c) => {
    for (const s of c.spaces.values()) if (s._isPersonal) return s
    return null
  }
  await waitFor(() => personal(b) && personal(b).writable && personal(b).id === personal(a).id, 60000)
  const spaceId = personal(a).id
  await waitFor(async () => (await a.account.status()).devices.length === 2, 60000)

  const { folderId } = await a.folderCreate({ spaceId, name: 'Shared work', order: 'a0' })
  const { noteId } = await a.noteCreateText({ spaceId, folderId, name: 'Journal', text: 'written on the desktop' })
  const named = await a.noteSaveVersion({ spaceId, noteId, label: 'From desktop' })

  await waitFor(async () => {
    try {
      return (await b.noteHistory({ spaceId, noteId })).some((h) => h.versionId === named.versionId)
    } catch {
      return false
    }
  }, 60000)
  const hb = await b.noteHistory({ spaceId, noteId })
  const seen = hb.find((h) => h.versionId === named.versionId)
  t.is(seen.kind, 'named')
  t.is(seen.label, 'From desktop')
  t.is(seen.deviceId, personal(a).myWriter, 'attributed to the desktop device')
  t.ok(seen.deviceName.length > 0, 'device name travels')
  t.is((await b.noteVersionGet({ spaceId, noteId, versionId: named.versionId })).text, 'written on the desktop')

  // the phone saves a version and restores the desktop one; the desktop sees it
  const fromB = await b.noteSaveVersion({ spaceId, noteId, label: 'From phone' })
  await b.noteRestoreVersion({ spaceId, noteId, versionId: named.versionId })
  await waitFor(async () => {
    try {
      const hh = await a.noteHistory({ spaceId, noteId })
      return hh.some((h) => h.versionId === fromB.versionId) && hh.some((h) => h.kind === 'restore')
    } catch {
      return false
    }
  }, 60000)
  const ha = await a.noteHistory({ spaceId, noteId })
  const phone = ha.find((h) => h.versionId === fromB.versionId)
  t.is(phone.deviceName, 'Pixel', 'phone name visible on desktop')
  t.is(phone.deviceId, personal(b).myWriter)
  t.ok(
    ha.some((h) => h.kind === 'restore'),
    'restore snapshot replicated'
  )
})

test('excerpt: stripping rules', function (t) {
  t.is(excerptOf('# Groceries\n\nmilk and eggs', 'Groceries'), 'milk and eggs', 'title equal to the name is skipped')
  t.is(excerptOf('# groceries  \nmilk', 'Groceries'), 'milk', 'title match is case/space insensitive')
  t.is(excerptOf('# Other title\nbody', 'Groceries'), 'Other title body', 'a different heading is kept')
  t.is(excerptOf('---\ntitle: x\ntags: [a]\n---\nBody here', 'x'), 'Body here', 'front matter removed')
  t.is(
    excerptOf('## Heading\n**bold** and *italic* and _under_ and ~~gone~~ and `code`', 'n'),
    'Heading bold and italic and under and gone and code'
  )
  t.is(
    excerptOf('See [the docs](https://example.com/a) and ![pic](a.png) ok', 'n'),
    'See the docs and ok',
    'links keep text, images removed'
  )
  t.is(excerptOf('[[Other note|alias]] and [[Plain]]', 'n'), 'alias and Plain', 'wiki links')
  t.is(excerptOf('```js\nlet a = 1\n```\nafter', 'n'), 'let a = 1 after', 'fence markers removed')
  t.is(excerptOf('- one\n* two\n+ three\n1. four\n2) five', 'n'), 'one two three four five', 'list markers')
  t.is(excerptOf('- [ ] todo\n- [x] done', 'n'), 'todo done', 'task boxes')
  t.is(excerptOf('> quoted\n\n***\n\nnext', 'n'), 'quoted next', 'quotes and rules')
  t.is(
    excerptOf('snake_case_name and 2 * 3 * 4', 'n'),
    'snake_case_name and 2 * 3 * 4',
    'does not eat intra-word underscores or spaced stars'
  )
  t.is(excerptOf('', 'n'), '')
  t.is(excerptOf('# Only title', 'Only title'), '', 'title-only note has an empty excerpt')
  const long = excerptOf('word '.repeat(100), 'n')
  t.ok(long.length <= 140 && long.length > 130, 'about 140 characters')
  t.is(excerptOf('😀'.repeat(100), 'n').length <= 140, true)
  t.absent(/[\ud800-\udbff]$/.test(excerptOf('😀'.repeat(100), 'n')), 'no split surrogate')
})

test('excerpt keeps the body between horizontal rules', function (t) {
  t.is(excerptOf('---\n# Title\n\nKeep this.\n\n---\nTail', 'Title'), 'Keep this. Tail')
})

test('excerpt: stored on write, returned by notes.list and refreshed by raw updates', async function (t) {
  t.timeout(60000)
  const { core, spaceId, folderId, space } = await makeClockCore(t)
  const { noteId } = await core.noteCreateText({
    spaceId,
    folderId,
    name: 'Groceries',
    text: '# Groceries\n\n- [ ] **milk**\n- eggs'
  })
  let list = await core.notesList({ spaceId, folderId })
  t.is(list.find((n) => n.noteId === noteId).excerpt, 'milk eggs')

  await core.noteUpdateText({ spaceId, noteId, text: '# Groceries\n\nbread and [butter](http://x)' })
  list = await core.notesList({ spaceId, folderId })
  t.is(list.find((n) => n.noteId === noteId).excerpt, 'bread and butter', 'updateText refreshes the excerpt')

  // raw Yjs update (editor path): refreshed on durable commit
  const Y = require('yjs')
  const doc = await reader.loadNoteDoc(space.view, noteId)
  const before = Y.encodeStateVector(doc)
  doc.getText('md').delete(0, doc.getText('md').length)
  doc.getText('md').insert(0, 'fresh from the editor')
  await core.noteUpdate({ spaceId, noteId, update: b4a.toString(Y.encodeStateAsUpdate(doc, before), 'base64') })
  await core.notesClose({ spaceId, noteId })
  await settle(space)
  list = await core.notesList({ spaceId, folderId })
  t.is(list.find((n) => n.noteId === noteId).excerpt, 'fresh from the editor')
  t.is((await core.noteGet({ spaceId, noteId })).excerpt, 'fresh from the editor')
})

test('daily.open: creates Daily/<date>, idempotent, deterministic, default today', async function (t) {
  t.timeout(60000)
  const { core, clock, spaceId } = await makeClockCore(t)
  const d = createDispatcher(() => core)

  const first = await d.handle('daily.open', { spaceId, date: '2026-03-05' })
  t.is(first.ok, true, JSON.stringify(first.error))
  t.is(first.result.created, true)
  const folders = await core.foldersList({ spaceId })
  const daily = folders.filter((f) => f.name === 'Daily' && !f.deleted)
  t.is(daily.length, 1, 'one Daily folder')
  t.is(daily[0].parentId, null, 'top level')
  t.is(first.result.folderId, daily[0].folderId)
  const note = await core.noteGet({ spaceId, noteId: first.result.noteId })
  t.is(note.name, '2026-03-05')
  t.is(note.folderId, daily[0].folderId)

  const again = await d.handle('daily.open', { spaceId, date: '2026-03-05' })
  t.is(again.result.created, false)
  t.is(again.result.noteId, first.result.noteId)
  t.is(again.result.folderId, first.result.folderId)

  // concurrent calls on one device create exactly one note
  const [x, y] = await Promise.all([
    core.dailyOpen({ spaceId, date: '2026-03-06' }),
    core.dailyOpen({ spaceId, date: '2026-03-06' })
  ])
  t.is(x.noteId, y.noteId)
  t.is([x.created, y.created].filter(Boolean).length, 1)
  const notes = (await core.notesList({ spaceId, folderId: first.result.folderId })).filter((n) => !n.deleted)
  t.is(notes.length, 2, 'two daily notes, no duplicates')

  // ids are derived from the space + date: same on every device
  t.is(first.result.noteId, core._dailyId('note', spaceId, '2026-03-05'))
  t.is(first.result.folderId, core._dailyId('folder', spaceId))

  // default date = today in local time (from the injected clock)
  const today = await d.handle('daily.open', { spaceId })
  const dt = new Date(clock.t)
  const iso =
    dt.getFullYear() + '-' + String(dt.getMonth() + 1).padStart(2, '0') + '-' + String(dt.getDate()).padStart(2, '0')
  t.is((await core.noteGet({ spaceId, noteId: today.result.noteId })).name, iso)

  // reuses a Daily folder that already exists (e.g. created by the mobile Today screen)
  const other = await makeClockCore(t)
  const legacy = await other.core.folderCreate({ spaceId: other.spaceId, name: 'Daily' })
  const r = await other.core.dailyOpen({ spaceId: other.spaceId, date: '2026-01-01' })
  t.is(r.folderId, legacy.folderId, 'existing Daily folder reused')

  // a deleted daily note is replaced by a fresh one rather than resurrected
  await core.noteDelete({ spaceId, noteId: first.result.noteId })
  const fresh = await core.dailyOpen({ spaceId, date: '2026-03-05' })
  t.is(fresh.created, true)
  t.not(fresh.noteId, first.result.noteId)

  const bad = await d.handle('daily.open', { spaceId, date: '2026-13-40' })
  t.is(bad.ok, false)
  t.is(bad.error.code, 'INVALID_INPUT')
  const bad2 = await d.handle('daily.open', { spaceId, date: 'today' })
  t.is(bad2.error.code, 'INVALID_INPUT')
})
