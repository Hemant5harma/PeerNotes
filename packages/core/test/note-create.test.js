const test = require('brittle')
const tmp = require('test-tmp')
const SpacesCore = require('../lib/core')
const { MAX_VERSION_TEXT } = require('../lib/constants')
const { newId } = require('./helpers')

async function setup(t) {
  const core = new SpacesCore({ storageDir: await tmp(t), bootstrap: [] })
  await core.open()
  t.teardown(() => core.close())
  const space = await core.ensurePersonalSpace({ seed: false })
  const { folderId } = await core.folderCreate({ spaceId: space.id, name: 'Notes' })
  const appended = []
  const append = space.base.append
  space.base.append = function (events, ...rest) {
    appended.push([events].flat().map((ev) => ev.type))
    return append.call(this, events, ...rest)
  }
  return { core, space, spaceId: space.id, folderId, appended }
}

test('note create: the note, its text, first version and preview are one append', async function (t) {
  const { core, spaceId, folderId, appended } = await setup(t)
  const { noteId } = await core.noteCreateText({ spaceId, folderId, name: 'Trip', text: '# Trip\n\nBook the ferry' })
  t.alike(appended, [['note.create', 'note.update', 'note.version', 'note.excerpt']])
  const note = await core.noteGet({ spaceId, noteId })
  t.is(note.name, 'Trip')
  t.is(note.body, '# Trip\n\nBook the ferry')
  t.is(note.excerpt, 'Book the ferry')
  t.is(note.seq, 1)
  const history = await core.noteHistory({ spaceId, noteId })
  t.is(history.length, 1)
  await core.noteUpdateText({ spaceId, noteId, text: 'Changed' })
  t.is((await core.noteHistory({ spaceId, noteId })).length, 1, 'the first version starts the ten minute gap')
})

test('note create: an empty note has no version or preview', async function (t) {
  const { core, spaceId, folderId, appended } = await setup(t)
  const { noteId } = await core.noteCreateText({ spaceId, folderId, name: 'Empty', text: '' })
  await core.noteCreate({ spaceId, folderId, name: 'No text' })
  t.alike(appended, [['note.create', 'note.update'], ['note.create']])
  t.alike(await core.noteHistory({ spaceId, noteId }), [])
})

test('note create: refused text does not leave an empty note behind', async function (t) {
  const { core, spaceId, folderId, appended } = await setup(t)
  await t.exception(core.noteCreate({ spaceId, folderId, name: 'Bad', update: 'not base64!' }), {
    code: 'INVALID_INPUT'
  })
  t.alike(appended, [])
  t.alike(await core.notesList({ spaceId }), [])
})

test('note create: an invalid optional follow-up is left out, a required one fails the write', async function (t) {
  const { core, space, spaceId, folderId } = await setup(t)
  const create = { folderId, name: 'Note', order: 'a0' }
  const version = (noteId) => ({ noteId, label: null, text: 'A'.repeat(MAX_VERSION_TEXT * 2), author: 'user' })
  const kept = newId()
  await space.write('note.create', { noteId: kept, ...create }, 0, {
    followUps: [
      { type: 'note.version', payload: version(kept), optional: true },
      { type: 'note.excerpt', payload: { noteId: kept, excerpt: 'Preview' }, optional: true }
    ]
  })
  t.is((await core.noteGet({ spaceId, noteId: kept })).excerpt, 'Preview')
  t.alike(await core.noteHistory({ spaceId, noteId: kept }), [])
  const refused = newId()
  await t.exception(
    space.write('note.create', { noteId: refused, ...create }, 0, {
      followUps: [{ type: 'note.version', payload: version(refused) }]
    }),
    { code: 'INVALID_INPUT' }
  )
  t.is((await core.notesList({ spaceId })).length, 1)
})
