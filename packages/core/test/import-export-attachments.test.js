// Space export writes linked attachments under attachments/ and rewrites the
// links; import reads them back.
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

async function openCore(t) {
  const dir = await tmp(t)
  const core = new SpacesCore({ storageDir: dir, bootstrap: [] })
  await core.open()
  t.teardown(() => core.close())
  const personal = await core.ensurePersonalSpace({ seed: false })
  return { core, spaceId: personal.id }
}

async function put(core, spaceId, name, mime, text) {
  const data = b4a.toString(b4a.from(text), 'base64')
  const { hash } = await core.attachmentPut({ spaceId, name, mime, data })
  return { hash, data }
}

const UNKNOWN = 'f'.repeat(64)

async function buildSpace(t) {
  const { core, spaceId } = await openCore(t)
  const { folderId: inboxId } = await core.folderCreate({ spaceId, name: 'Inbox', order: 'a0' })
  const { folderId: workId } = await core.folderCreate({ spaceId, name: 'Work', order: 'a1' })
  const { folderId: projId } = await core.folderCreate({ spaceId, parentId: workId, name: 'Projects', order: 'a0' })

  const pic = await put(core, spaceId, 'pic.png', 'image/png', 'png-bytes')
  const raw = await put(core, spaceId, 'README', 'application/octet-stream', 'no-ext-bytes')
  const unused = await put(core, spaceId, 'unused.gif', 'image/gif', 'unused-bytes')

  await core.noteCreate({
    spaceId,
    folderId: inboxId,
    name: 'Top',
    order: 'a0',
    update: yjsUpdate(`Top ![pic](attachment:${pic.hash}) and [raw](attachment:${raw.hash})`)
  })
  await core.noteCreate({
    spaceId,
    folderId: projId,
    name: 'Deep',
    order: 'a0',
    update: yjsUpdate(`Deep ![pic](attachment:${pic.hash})\n![gone](attachment:${UNKNOWN})`)
  })

  const exported = await ie.exportSpace(core, spaceId)
  return { core, spaceId, pic, raw, unused, exported }
}

test('space export writes linked attachments and rewrites links', async function (t) {
  t.timeout(90000)
  const { pic, raw, unused, exported } = await buildSpace(t)
  const files = exported.files
  const byName = new Map(files.map((f) => [f.name, f]))

  // (a) linked image exported as base64 with exact bytes
  const picFile = byName.get('attachments/' + pic.hash + '.png')
  t.ok(picFile, 'image file exported')
  t.is(picFile.encoding, 'base64')
  t.is(picFile.content, pic.data, 'bytes match')

  // (b) the image linked from two notes is written once
  t.is(files.filter((f) => f.name.includes(pic.hash)).length, 1, 'written once')

  // (c) unlinked attachment left out
  t.absent(
    files.some((f) => f.name.includes(unused.hash)),
    'unlinked attachment not exported'
  )

  // (d) name without extension → .bin
  t.ok(byName.get('attachments/' + raw.hash + '.bin'), '.bin fallback')

  // (e) note in one folder
  const top = byName.get('Inbox/Top.md')
  t.ok(top.content.includes(`![pic](../attachments/${pic.hash}.png)`), 'one-folder link rewritten')
  t.ok(top.content.includes(`[raw](../attachments/${raw.hash}.bin)`), 'non-image link rewritten')
  t.absent(top.encoding, 'notes have no encoding field')

  // (f) nested link
  const deep = byName.get('Work/Projects/Deep.md')
  t.ok(deep.content.includes(`![pic](../../attachments/${pic.hash}.png)`), 'nested link rewritten')

  // (g) unknown hash kept as is, no file
  t.ok(deep.content.includes(`![gone](attachment:${UNKNOWN})`), 'missing link unchanged')
  t.absent(
    files.some((f) => f.name.includes(UNKNOWN)),
    'no file for missing attachment'
  )

  // (h) manifest
  const manifest = JSON.parse(byName.get('peernotes-export.json').content)
  t.is(manifest.version, 3)
  t.alike(manifest.missingAttachments, [UNKNOWN])
  t.is(manifest.attachments.length, 2)
  const entry = manifest.attachments.find((a) => a.hash === pic.hash)
  t.alike(entry, {
    hash: pic.hash,
    path: 'attachments/' + pic.hash + '.png',
    name: 'pic.png',
    mime: 'image/png',
    size: 9
  })
})

test('importing a space export restores attachments', async function (t) {
  t.timeout(90000)
  const { pic, raw, exported } = await buildSpace(t)
  const { core: core2, spaceId: sid2 } = await openCore(t)

  // (i) round trip
  const result = await ie.importMarkdownFolder(core2, sid2, exported.files)
  t.is(result.imported, 2)
  t.is(result.attachments, 2)

  const notes = await core2.notesList({ spaceId: sid2 })
  const bodies = new Map()
  for (const n of notes) bodies.set(n.name, (await core2.noteGet({ spaceId: sid2, noteId: n.noteId })).body)
  t.is(bodies.get('Top'), `Top ![pic](attachment:${pic.hash}) and [raw](attachment:${raw.hash})`)
  t.is(bodies.get('Deep'), `Deep ![pic](attachment:${pic.hash})\n![gone](attachment:${UNKNOWN})`)

  const got = await core2.attachmentGet({ spaceId: sid2, hash: pic.hash })
  t.is(got.data, pic.data)
  t.is(got.name, 'pic.png')
  t.is(got.mime, 'image/png')
  const gotRaw = await core2.attachmentGet({ spaceId: sid2, hash: raw.hash })
  t.is(gotRaw.name, 'README', 'name from the manifest, not the hash file name')
})

test('import without a manifest, missing targets and unlinked binaries', async function (t) {
  t.timeout(90000)
  const { core, spaceId } = await openCore(t)
  const photo = b4a.toString(b4a.from('jpeg-bytes'), 'base64')
  const stray = b4a.toString(b4a.from('stray-bytes'), 'base64')

  const result = await ie.importMarkdownFolder(core, spaceId, [
    { name: 'Notes/a.md', content: '![p](img/photo.jpg) ![q](img/nothere.png)' },
    { name: 'Notes\\img\\photo.jpg', content: photo, encoding: 'base64' },
    { name: 'stray.bin', content: stray, encoding: 'base64' },
    { name: 'notes.txt', content: 'plain text' }
  ])
  t.is(result.imported, 1)
  t.is(result.attachments, 1)
  // (l) unlinked binary skipped; non-Markdown text skipped
  t.ok(result.skipped.includes('stray.bin'), 'unlinked binary skipped')
  t.ok(result.skipped.includes('notes.txt'), 'txt skipped')

  const atts = await core.attachmentsList({ spaceId })
  t.is(atts.length, 1, 'no attachment for the unlinked binary')

  // (j) name and mime from the file name
  const att = await core.attachmentGet({ spaceId, hash: atts[0].hash })
  t.is(att.name, 'photo.jpg')
  t.is(att.mime, 'image/jpeg')
  t.is(att.data, photo)

  // (k) link to a missing file unchanged
  const [note] = await core.notesList({ spaceId })
  const body = (await core.noteGet({ spaceId, noteId: note.noteId })).body
  t.is(body, `![p](attachment:${atts[0].hash}) ![q](img/nothere.png)`)
})
