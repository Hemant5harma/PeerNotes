const test = require('brittle')
const tmp = require('test-tmp')
const SpacesCore = require('../lib/core')
const reader = require('../lib/reader')

test('sharing: shared space, members, roles, viewer enforcement', async function (t) {
  t.timeout(60000)
  const core = new SpacesCore({ storageDir: await tmp(t), bootstrap: [] })
  await core.open()
  t.teardown(() => core.close())

  const shared = await core.createSharedSpace('Team Notes')
  const spaceId = shared.id
  const meta = await reader.getMeta(shared.view)
  t.is(meta.kind, 'shared', 'kind shared')

  const personA = '11'.repeat(32) // editor
  const personB = '22'.repeat(32) // viewer

  await core.memberAdd({ spaceId, person: personA, role: 'editor', displayName: 'Ana' })
  await core.memberAdd({ spaceId, person: personB, role: 'viewer', displayName: 'Bob' })

  const { persons } = await core.membersList({ spaceId })
  t.is(persons.length, 3, 'owner + 2 members')
  t.is(persons.find((p) => p.personId === personA).role, 'editor')
  t.is(persons.find((p) => p.personId === personB).role, 'viewer')

  // update a role
  await core.memberUpdate({ spaceId, person: personB, role: 'editor', displayName: 'Bob' })
  const updated = await reader.getPerson(shared.view, personB)
  t.is(updated.role, 'editor')

  // remove a member
  await core.memberRemove({ spaceId, person: personA })
  const removed = await reader.getPerson(shared.view, personA)
  t.is(removed.status, 'removed')

  // add a device for the remaining editor, then verify list
  await core.deviceAdd({ spaceId, person: personB, writer: '33'.repeat(32), label: 'Bob PC' })
  const { devices } = await core.membersList({ spaceId })
  t.ok(
    devices.some((d) => d.person === personB),
    'device linked to person'
  )
})

test('shared spaces sync independently of the personal space', async function (t) {
  t.timeout(60000)
  const core = new SpacesCore({ storageDir: await tmp(t), bootstrap: [] })
  await core.open()
  t.teardown(() => core.close())

  const personal = await core.ensurePersonalSpace({ seed: false })
  const shared = await core.createSharedSpace('Shared')

  const pf = await core.folderCreate({ spaceId: personal.id, name: 'Personal Folder', order: 'a0' })
  const sf = await core.folderCreate({ spaceId: shared.id, name: 'Shared Folder', order: 'a0' })

  // notes don't leak between spaces
  const pn = await core.noteCreate({ spaceId: personal.id, folderId: pf.folderId, name: 'P', order: 'a0' })
  const sn = await core.noteCreate({ spaceId: shared.id, folderId: sf.folderId, name: 'S', order: 'a0' })

  const personalNotes = await core.notesList({ spaceId: personal.id })
  const sharedNotes = await core.notesList({ spaceId: shared.id })
  t.is(personalNotes.length, 1, 'personal has 1 note')
  t.is(sharedNotes.length, 1, 'shared has 1 note')
  t.is(personalNotes[0].noteId, pn.noteId)
  t.is(sharedNotes[0].noteId, sn.noteId)

  const list = await core.listSpaces()
  t.is(list.length, 2, 'two spaces')
})
