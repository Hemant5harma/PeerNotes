const test = require('brittle')
const tmp = require('test-tmp')
const b4a = require('b4a')
const Y = require('yjs')
const SpacesCore = require('../lib/core')
const ie = require('../lib/import-export')

function yjsUpdate(text) {
  const doc = new Y.Doc()
  doc.getText('md').insert(0, text)
  return b4a.toString(Y.encodeStateAsUpdate(doc), 'base64')
}

function folderPath(folderId, byId) {
  const parts = []
  let id = folderId
  while (id) {
    const f = byId.get(id)
    if (!f) break
    parts.unshift(f.name)
    id = f.parentId || null
  }
  return parts.join('/')
}

test('Markdown import preserves the body between horizontal rules', async function (t) {
  const content = '---\n# Title\n\nKeep this.\n\n---\nTail'
  const notes = []
  const core = {
    foldersList: async () => [],
    noteCreate: async ({ name, update }) => {
      const doc = new Y.Doc()
      Y.applyUpdate(doc, b4a.from(update, 'base64'))
      notes.push({ name, text: doc.getText('md').toString() })
    }
  }
  await ie.importMarkdownFolder(core, 'space', [{ name: 'Rule.md', content }])
  t.alike(notes, [{ name: 'Rule', text: content }])
})

test('export space with nested folders and import into fresh space', async function (t) {
  t.timeout(60000)

  const dir = await tmp(t)
  const core = new SpacesCore({ storageDir: dir, bootstrap: [] })
  await core.open()
  t.teardown(() => core.close())

  const personal = await core.ensurePersonalSpace({ seed: false })
  const spaceId = personal.id

  const { folderId: workId } = await core.folderCreate({ spaceId, name: 'Work', order: 'a0' })
  const { folderId: projectId } = await core.folderCreate({ spaceId, parentId: workId, name: 'Projects', order: 'a0' })

  const { noteId: aId } = await core.noteCreate({
    spaceId,
    folderId: projectId,
    name: 'Idea A',
    order: 'a0',
    update: yjsUpdate('Alpha body')
  })
  const { noteId: bId } = await core.noteCreate({
    spaceId,
    folderId: projectId,
    name: 'Idea B',
    order: 'a0',
    update: yjsUpdate('Beta body')
  })

  const { noteId: pinnedId } = await core.noteCreate({
    spaceId,
    folderId: projectId,
    name: 'Pinned Note',
    order: 'a0',
    update: yjsUpdate('Pinned body')
  })
  await core.notePin({ spaceId, noteId: pinnedId, pinned: true })

  const exported = await ie.exportSpace(core, spaceId)

  const indexFile = exported.files.find((f) => f.name === 'peernotes-export.json')
  t.ok(indexFile, 'manifest produced')
  const manifest = JSON.parse(indexFile.content)
  t.is(manifest.format, 'peernotes-export')
  t.is(manifest.version, 3)
  t.is(manifest.space.id, spaceId)
  t.is(manifest.notes.length, 3)

  const mdFiles = exported.files.filter((f) => f.name.endsWith('.md'))
  t.is(mdFiles.length, 3)
  t.ok(mdFiles.some((f) => f.name === 'Work/Projects/Idea A.md'))
  t.ok(mdFiles.some((f) => f.name === 'Work/Projects/Idea B.md'))
  t.ok(mdFiles.some((f) => f.name === 'Work/Projects/Pinned Note.md'))

  const dir2 = await tmp(t)
  const core2 = new SpacesCore({ storageDir: dir2, bootstrap: [] })
  await core2.open()
  t.teardown(() => core2.close())

  const freshSpace = await core2.ensurePersonalSpace({ seed: false })
  const freshSpaceId = freshSpace.id

  const result = await ie.importMarkdownFolder(core2, freshSpaceId, [
    ...mdFiles,
    { name: 'notes.txt', content: 'plain' }
  ])
  t.is(result.imported, 3)
  t.alike(result.skipped, ['notes.txt'], 'non-Markdown file skipped, the rest imported')

  const folders2 = await core2.foldersList({ spaceId: freshSpaceId })
  const folderById = new Map(folders2.map((f) => [f.folderId, f]))
  const notes2 = await core2.notesList({ spaceId: freshSpaceId })
  t.is(notes2.length, 3)

  const byPath = new Map()
  for (const n of notes2) {
    const full = await core2.noteGet({ spaceId: freshSpaceId, noteId: n.noteId })
    const p = folderPath(n.folderId, folderById) + '/' + n.name
    byPath.set(p, full.body)
  }

  t.is(byPath.get('Work/Projects/Idea A'), 'Alpha body')
  t.is(byPath.get('Work/Projects/Idea B'), 'Beta body')
  t.is(byPath.get('Work/Projects/Pinned Note'), 'Pinned body')

  const pinnedNote = notes2.find((n) => n.name === 'Pinned Note')
  t.ok(pinnedNote)
  t.is(pinnedNote.pinned, false, 'pinned status is not part of markdown export/import')
})

test('exportNote returns a single markdown file', async function (t) {
  t.timeout(60000)

  const dir = await tmp(t)
  const core = new SpacesCore({ storageDir: dir, bootstrap: [] })
  await core.open()
  t.teardown(() => core.close())

  const personal = await core.ensurePersonalSpace({ seed: false })
  const spaceId = personal.id

  const { folderId } = await core.folderCreate({ spaceId, name: 'Notes', order: 'a0' })
  const { noteId } = await core.noteCreate({
    spaceId,
    folderId,
    name: 'Single Note',
    order: 'a0',
    update: yjsUpdate('Only body')
  })

  const out = await ie.exportNote(core, spaceId, noteId)
  t.is(out.name, 'Single Note.md')
  t.ok(out.content.startsWith('---\n'))
  t.ok(out.content.includes('title: Single Note'))
  t.ok(out.content.includes('noteId: ' + noteId))
  t.ok(out.content.endsWith('Only body'))
})

test('buildRecoveryKit (backup key file) has no identity secret', async function (t) {
  t.timeout(60000)

  const dir = await tmp(t)
  const core = new SpacesCore({ storageDir: dir, bootstrap: [] })
  await core.open()
  t.teardown(() => core.close())

  await core.ensurePersonalSpace()
  await core.createSharedSpace('Team')

  const kit = await ie.buildRecoveryKit(core)
  t.is(kit.personId, core.personId)
  t.absent('personSecretKey' in kit)
  t.absent('spaces' in kit)
  t.absent(
    core.identity &&
      core.identity.secretKey &&
      JSON.stringify(kit).includes(Buffer.from(core.identity.secretKey).toString('hex'))
  )
})
