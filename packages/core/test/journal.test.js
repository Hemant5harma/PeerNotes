const test = require('brittle')
const tmp = require('test-tmp')
const fs = require('fs')
const path = require('path')
const b4a = require('b4a')
const Y = require('yjs')
const Journal = require('../lib/journal')
const { PeerNotesError } = require('../lib/errors')
const { MAX_NOTE_UPDATE_INFLATED } = require('../lib/constants')

const NOTE_A = 'a'.repeat(32)
const NOTE_B = 'b'.repeat(32)

test('journal: append and open roundtrip in order, creating the directory', async (t) => {
  const dir = path.join(await tmp(t), 'journal')
  const journal = tracked(t, { dir })
  t.alike(await journal.open(), [])
  const updates = makeUpdates(3)
  const expected = []
  for (let i = 0; i < updates.length; i++) {
    const noteId = i % 2 ? NOTE_B : NOTE_A
    const { seq } = await journal.append(noteId, updates[i])
    expected.push({ seq, noteId, update: updates[i] })
  }
  await journal.close()
  const reopened = tracked(t, { dir })
  t.alike(await reopened.open(), expected)
  const { seq } = await reopened.append(NOTE_A, updates[0])
  t.is(seq, 4)
})

test('journal: ten concurrent appends share one write and fsync', async (t) => {
  const journal = tracked(t, { dir: await tmp(t), groupMs: 25 })
  await journal.open()
  const updates = makeUpdates(10)
  const result = await Promise.all(updates.map((update) => journal.append(NOTE_A, update)))
  t.alike(
    result.map((record) => record.seq),
    [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]
  )
  t.alike(journal.stats, { writes: 1, fsyncs: 1 })
  await journal.close()
  const reopened = tracked(t, { dir: path.dirname(journal.file) })
  t.alike(
    (await reopened.open()).map((record) => record.update),
    updates
  )
})

test('journal: early flush preserves the fsync barrier and shares a group across notes', async (t) => {
  t.timeout(10000)
  const dir = await tmp(t)
  const journal = tracked(t, { dir, groupMs: 60000 })
  await journal.open()
  journal.flushPending()
  const updates = makeUpdates(3)
  const original = fs.fsync
  const started = Promise.withResolvers()
  const gate = Promise.withResolvers()
  fs.fsync = (fd, done) => {
    if (fd !== journal._fd) return original(fd, done)
    started.resolve()
    gate.promise.then(() => original(fd, done))
  }
  let receipts = 0
  try {
    const append = (id, index) => journal.append(id, updates[index]).then(() => receipts++)
    const a = append(NOTE_A, 0)
    const b = append(NOTE_B, 1)
    journal.flushPending()
    await started.promise
    journal.flushPending()
    const c = append(NOTE_A, 2)
    journal.flushPending()
    t.is(receipts, 0)
    t.alike(journal.stats, { writes: 1, fsyncs: 0 })
    gate.resolve()
    await Promise.all([a, b, c])
    t.alike(journal.stats, { writes: 2, fsyncs: 2 })
  } finally {
    gate.resolve()
    fs.fsync = original
  }
  await journal.close()
  t.alike(
    (await tracked(t, { dir }).open()).map((row) => row.update),
    updates
  )
})

test('journal: drop removes exactly the selected sequences across reopen', async (t) => {
  const dir = await tmp(t)
  const journal = tracked(t, { dir })
  await journal.open()
  const updates = makeUpdates(4)
  const records = await Promise.all(updates.map((update) => journal.append(NOTE_A, update)))
  await journal.drop([records[0].seq, records[2].seq, 999])
  await journal.close()
  const reopened = tracked(t, { dir })
  t.alike(await reopened.open(), [
    { seq: 2, noteId: NOTE_A, update: updates[1] },
    { seq: 4, noteId: NOTE_A, update: updates[3] }
  ])
  await reopened.drop(new Set([2, 4]))
  await reopened.close()
  const empty = tracked(t, { dir })
  t.alike(await empty.open(), [])
  t.alike(await empty.append(NOTE_B, updates[0]), { seq: 5 })
  await empty.drop([2, 4])
  await empty.close()
  const last = tracked(t, { dir })
  t.alike(await last.open(), [{ seq: 5, noteId: NOTE_B, update: updates[0] }])
})

test('journal: drop flushes pending appends and preserves later queued appends', async (t) => {
  const dir = await tmp(t)
  const journal = tracked(t, { dir, groupMs: 1000 })
  await journal.open()
  const updates = makeUpdates(3)
  const first = journal.append(NOTE_A, updates[0])
  const second = journal.append(NOTE_A, updates[1])
  const dropping = journal.drop([1])
  const third = journal.append(NOTE_B, updates[2])
  const closing = journal.close()
  await Promise.all([first, second, dropping, third, closing])
  const reopened = tracked(t, { dir })
  t.alike(await reopened.open(), [
    { seq: 2, noteId: NOTE_A, update: updates[1] },
    { seq: 3, noteId: NOTE_B, update: updates[2] }
  ])
})

test('journal: truncated tail retains earlier records and logs only a reason', async (t) => {
  const dir = await tmp(t)
  const journal = tracked(t, { dir })
  await journal.open()
  const updates = makeUpdates(3)
  await Promise.all(updates.map((update) => journal.append(NOTE_A, update)))
  await journal.close()
  const data = fs.readFileSync(journal.file)
  fs.writeFileSync(journal.file, data.subarray(0, data.length - 5))
  const warnings = []
  const recovered = tracked(t, { dir, log: (...args) => warnings.push(args) })
  t.alike(await recovered.open(), [
    { seq: 1, noteId: NOTE_A, update: updates[0] },
    { seq: 2, noteId: NOTE_A, update: updates[1] }
  ])
  t.alike(warnings, [['warn', 'journal-record-skipped', { reason: 'truncated-payload' }]])
  await recovered.append(NOTE_B, updates[2])
  await recovered.close()
  const reopened = tracked(t, { dir })
  t.alike(
    (await reopened.open()).map((record) => record.update),
    updates
  )
})

test('journal: corrupted middle payload is skipped and later records survive', async (t) => {
  const dir = await tmp(t)
  const journal = tracked(t, { dir })
  await journal.open()
  const updates = makeUpdates(3)
  await Promise.all(updates.map((update) => journal.append(NOTE_A, update)))
  await journal.close()
  const data = fs.readFileSync(journal.file)
  const second = 16 + 16 + data.readUInt32LE(16)
  data[second + 16 + 16] ^= 0xff
  fs.writeFileSync(journal.file, data)
  const warnings = []
  const recovered = tracked(t, { dir, log: (...args) => warnings.push(args) })
  const expected = [
    { seq: 1, noteId: NOTE_A, update: updates[0] },
    { seq: 3, noteId: NOTE_A, update: updates[2] }
  ]
  t.alike(await recovered.open(), expected)
  t.alike(warnings, [['warn', 'journal-record-skipped', { reason: 'checksum-mismatch' }]])
  await recovered.close()
  t.alike(await tracked(t, { dir }).open(), expected)
})

test('journal: invalid tail length stops recovery and permits future appends', async (t) => {
  const dir = await tmp(t)
  const journal = tracked(t, { dir })
  await journal.open()
  const updates = makeUpdates(2)
  await journal.append(NOTE_A, updates[0])
  await journal.close()
  const tail = b4a.alloc(16)
  tail.writeUInt32LE(0xffffffff, 0)
  fs.appendFileSync(journal.file, tail)
  const warnings = []
  const recovered = tracked(t, { dir, log: (...args) => warnings.push(args) })
  t.is((await recovered.open()).length, 1)
  t.alike(warnings, [['warn', 'journal-record-skipped', { reason: 'invalid-length' }]])
  await recovered.append(NOTE_A, updates[1])
  await recovered.close()
  t.alike(
    (await tracked(t, { dir }).open()).map((record) => record.update),
    updates
  )
})

test('journal: close immediately flushes pending writes and rejects later appends', async (t) => {
  const dir = await tmp(t)
  const journal = tracked(t, { dir, groupMs: 60000 })
  await journal.open()
  const [update] = makeUpdates(1)
  const appending = journal.append(NOTE_A, update)
  const closing = journal.close()
  await invalidInput(t, journal.append(NOTE_A, update))
  await closing
  t.alike(await appending, { seq: 1 })
  await invalidInput(t, journal.append(NOTE_A, update))
  await invalidInput(t, journal.drop([1]))
  await invalidInput(t, journal.open())
  await journal.close()
  t.alike(await tracked(t, { dir }).open(), [{ seq: 1, noteId: NOTE_A, update }])
})

test('journal: malformed input and decoded updates above the cap are refused', async (t) => {
  const journal = tracked(t, { dir: await tmp(t) })
  const [update] = makeUpdates(1)
  await invalidInput(t, journal.append(NOTE_A, update))
  await journal.open()
  await invalidInput(t, journal.append('invalid', update))
  await invalidInput(t, journal.append(NOTE_A, 'not base64!'))
  await invalidInput(t, journal.append(NOTE_A, 123))
  await invalidInput(t, journal.drop([0]))
  await invalidInput(
    t,
    journal.drop(() => true)
  )
  const oversized = b4a.toString(b4a.alloc(MAX_NOTE_UPDATE_INFLATED + 1), 'base64')
  await invalidInput(t, journal.append(NOTE_A, oversized))
  t.alike(await journal.append(NOTE_A, update), { seq: 1 })
})

test('journal: failed fsync rejects the whole group and subsequent writes', async (t) => {
  const journal = new Journal({ dir: await tmp(t), name: 'test', groupMs: 0 })
  await journal.open()
  const [update] = makeUpdates(1)
  const original = fs.fsync
  const failure = new Error('injected fsync failure')
  fs.fsync = (fd, cb) => {
    cb(failure)
  }
  let results
  try {
    results = await Promise.allSettled([journal.append(NOTE_A, update), journal.append(NOTE_B, update)])
  } finally {
    fs.fsync = original
  }
  t.alike(
    results.map((result) => result.status),
    ['rejected', 'rejected']
  )
  t.ok(results.every((result) => result.reason === failure))
  t.is(await journal.append(NOTE_A, update).catch((err) => err), failure)
  t.is(await journal.close().catch((err) => err), failure)
  t.is(journal.stats.fsyncs, 0)
})

test('journal: failed atomic rename preserves the original journal', async (t) => {
  const dir = await tmp(t)
  const journal = new Journal({ dir, name: 'test', groupMs: 0 })
  await journal.open()
  const updates = makeUpdates(2)
  await Promise.all(updates.map((update) => journal.append(NOTE_A, update)))
  const original = fs.rename
  const failure = new Error('injected rename failure')
  fs.rename = (from, to, cb) => {
    cb(failure)
  }
  let error
  try {
    error = await journal.drop([1]).catch((err) => err)
  } finally {
    fs.rename = original
  }
  t.is(error, failure)
  t.is(await journal.close().catch((err) => err), failure)
  t.alike(
    (await tracked(t, { dir }).open()).map((record) => record.update),
    updates
  )
})

test('journal: short writes are completed before acknowledging the group', async (t) => {
  const dir = await tmp(t)
  const journal = tracked(t, { dir })
  await journal.open()
  const updates = makeUpdates(3)
  const original = fs.write
  let writes = 0
  fs.write = (fd, data, offset, length, position, cb) => {
    writes++
    original(fd, data, offset, Math.min(length, 7), position, cb)
  }
  try {
    await Promise.all(updates.map((update) => journal.append(NOTE_A, update)))
  } finally {
    fs.write = original
  }
  t.ok(writes > 1)
  t.is(journal.stats.fsyncs, 1)
  await journal.close()
  t.alike(
    (await tracked(t, { dir }).open()).map((record) => record.update),
    updates
  )
})

function tracked(t, options) {
  const journal = new Journal({ name: 'test', groupMs: 0, ...options })
  t.teardown(() => journal.close())
  return journal
}

function makeUpdates(count) {
  const doc = new Y.Doc()
  const updates = []
  doc.on('update', (update) => updates.push(b4a.toString(update, 'base64')))
  for (let i = 0; i < count; i++) doc.getText('body').insert(i, String(i % 10))
  doc.destroy()
  return updates
}

async function invalidInput(t, promise) {
  const err = await promise.then(
    () => null,
    (err) => err
  )
  t.ok(err instanceof PeerNotesError)
  t.is(err && err.code, 'INVALID_INPUT')
}
