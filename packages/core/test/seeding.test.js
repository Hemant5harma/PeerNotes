const test = require('brittle')
const tmp = require('test-tmp')
const SpacesCore = require('../lib/core')

test('ensurePersonalSpace() default seeds Notes folder and welcome note', async function (t) {
  t.timeout(60000)
  const storageDir = await tmp(t)
  const core = new SpacesCore({ storageDir, bootstrap: [] })
  await core.open()
  t.teardown(() => core.close())

  const personal = await core.ensurePersonalSpace()
  const spaceId = personal.id

  const folders = await core.foldersList({ spaceId })
  t.is(folders.length, 1, 'one seeded folder')
  t.is(folders[0].name, 'Notes', 'seeded folder is named Notes')
  t.is(folders[0].parentId, null, 'Notes folder has no parent')

  const notes = await core.notesList({ spaceId })
  t.is(notes.length, 1, 'one seeded note')
  t.is(notes[0].name, 'Welcome to PeerNotes', 'seeded note is named Welcome to PeerNotes')
  t.is(notes[0].folderId, folders[0].folderId, 'welcome note lives in Notes folder')

  const full = await core.noteGet({ spaceId, noteId: notes[0].noteId })
  t.ok(full.body && full.body.length > 0, 'welcome note body is non-empty')
  t.ok(notes[0].excerpt.length > 0, 'welcome note has a list excerpt')
  t.ok(full.body.includes('Welcome to PeerNotes'), 'body mentions PeerNotes')
  t.ok(full.body.includes('Ctrl+N'), 'default text still describes desktop shortcuts')

  await personal.write('note.excerpt', { noteId: full.noteId, excerpt: '' })
  delete personal._registryEntry.welcomeExcerptBackfilled
  core.registry.saveRegistry()
  await core.close()

  const upgraded = new SpacesCore({ storageDir, bootstrap: [] })
  await upgraded.open()
  t.teardown(() => upgraded.close())
  t.is((await upgraded.notesList({ spaceId }))[0].excerpt, '', 'the old welcome note has a blank preview')
  const reopened = await upgraded.ensurePersonalSpace()
  const [backfilled] = await upgraded.notesList({ spaceId })
  t.is(backfilled.excerpt, notes[0].excerpt, 'upgrade restores the stored welcome excerpt')
  await upgraded.ensurePersonalSpace()
  t.alike((await upgraded.notesList({ spaceId }))[0].excerptStamp, backfilled.excerptStamp, 'the upgrade runs once')
  t.is(reopened._registryEntry.welcomeExcerptBackfilled, true)
})

test('ensurePersonalSpace({ seed: false }) seeds nothing', async function (t) {
  t.timeout(60000)
  const core = new SpacesCore({ storageDir: await tmp(t), bootstrap: [] })
  await core.open()
  t.teardown(() => core.close())

  const personal = await core.ensurePersonalSpace({ seed: false })
  const spaceId = personal.id

  t.alike(await core.foldersList({ spaceId }), [], 'no folders seeded')
  t.alike(await core.notesList({ spaceId }), [], 'no notes seeded')
})

test('ensurePersonalSpace seeds custom welcome text once', async function (t) {
  t.timeout(60000)
  const core = new SpacesCore({ storageDir: await tmp(t), bootstrap: [] })
  await core.open()
  t.teardown(() => core.close())

  const seed = '# Welcome to PeerNotes\n\nTap New note to start.'
  const personal1 = await core.ensurePersonalSpace({ seed })
  const spaceId = personal1.id

  const personal2 = await core.ensurePersonalSpace()
  t.is(personal2.id, spaceId, 'second call returns same space')

  const folders = await core.foldersList({ spaceId })
  t.is(folders.length, 1, 'still only one seeded folder')

  const notes = await core.notesList({ spaceId })
  t.is(notes.length, 1, 'still only one seeded note')
  t.is(notes[0].excerpt, 'Tap New note to start.', 'the excerpt uses the custom text')
  const full = await core.noteGet({ spaceId, noteId: notes[0].noteId })
  t.is(full.body, seed, 'the original custom text is kept on a later call')
})

test('a later default seed reuses the supplied welcome text', async function (t) {
  t.timeout(60000)
  const core = new SpacesCore({ storageDir: await tmp(t), bootstrap: [] })
  await core.open()
  t.teardown(() => core.close())

  // A pending restore creates nothing until the person cancels it.
  core.account.data.restore = { pending: true }
  t.is(await core.ensurePersonalSpace({ seed: 'Phone welcome' }), null)
  core.account.data.restore = null
  const personal = await core.ensurePersonalSpace({ seed: true })
  const [note] = await core.notesList({ spaceId: personal.id })
  t.is((await core.noteGet({ spaceId: personal.id, noteId: note.noteId })).body, 'Phone welcome')
})

test('space.changed event fires after a local write', async function (t) {
  t.timeout(60000)
  const core = new SpacesCore({ storageDir: await tmp(t), bootstrap: [] })
  await core.open()
  t.teardown(() => core.close())

  const personal = await core.ensurePersonalSpace({ seed: false })
  const spaceId = personal.id

  const events = []
  core.on('event', (name, data) => {
    if (name === 'space.changed') events.push(data)
  })

  await core.folderCreate({ spaceId, name: 'F', order: 'a0' })
  await new Promise((resolve) => setTimeout(resolve, 300))

  t.ok(events.length >= 1, 'received at least one space.changed event')
  t.ok(
    events.some((e) => e.spaceId === spaceId),
    'event references the personal space'
  )
})

test('spaces.changed event fires when a space is created while the core is open', async function (t) {
  t.timeout(60000)
  const core = new SpacesCore({ storageDir: await tmp(t), bootstrap: [] })
  await core.open()
  t.teardown(() => core.close())

  const events = []
  core.on('event', (name, data) => {
    if (name === 'spaces.changed') events.push(data)
  })

  await core.createSharedSpace('Team')

  t.ok(events.length >= 1, 'received at least one spaces.changed event')
  t.alike(events[0], {}, 'spaces.changed data is empty object')
})

test('createPersonalSpace with folder option adds Notes folder but no welcome note', async function (t) {
  t.timeout(60000)
  const core = new SpacesCore({ storageDir: await tmp(t), bootstrap: [] })
  await core.open()
  t.teardown(() => core.close())

  const space = await core.createPersonalSpace('Second', { folder: true })
  const spaceId = space.id

  const folders = await core.foldersList({ spaceId })
  t.is(folders.length, 1, 'one Notes folder')
  t.is(folders[0].name, 'Notes')

  const notes = await core.notesList({ spaceId })
  t.is(notes.length, 0, 'no welcome note')
})
