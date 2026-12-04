const test = require('brittle')
const fs = require('fs')
const path = require('path')
const b4a = require('b4a')
const bcrypto = require('../lib/backup/crypto')
const { getBackupKey } = require('../lib/backup/key')
const { git, initBare, openCore, listTree, remoteFiles, remoteBlobs, commitCount, tmp } = require('./backup-helpers')

const { MB, chain, fill, addAtt, rand, backupOpts } = require('./backup-fixtures')

async function setupSsh(core, bare, extra = {}) {
  return core.backup.setup({ repoUrl: bare, authKind: 'ssh', mode: 'encrypted', ...extra })
}

function diffNames(bare, a, b) {
  const out = git(bare, ['diff', '-M', '--name-status', '-z', a, b])
  const parts = out.split('\0').filter(Boolean)
  const rows = []
  for (let i = 0; i < parts.length;) {
    const st = parts[i++]
    if (st[0] === 'R') rows.push({ st: 'R', from: parts[i++], to: parts[i++] })
    else rows.push({ st: st[0], path: parts[i++] })
  }
  return rows
}

// ------------------------------------------------------------------ 1 + 2 + 3

test('GB integration 1-3: first backup layout, incremental diff, attachments untouched', async function (t) {
  t.timeout(600000)
  const bare = initBare(await tmp(t))
  // This test counts commits, so only its own "Back up now" runs may commit. With the usual
  // 50 ms test debounce, an automatic backup can start between the edits on a slow machine and
  // commit part of them separately.
  const { core, personalId } = await openCore(t, backupOpts({ debounceMs: 10 * 60 * 1000 }))
  const family = (await core.createSharedSpace('Family trip')).id
  const team = (await core.createSharedSpace('Team')).id

  const pf = await chain(core, personalId, 6, 'L')
  const ff = await chain(core, family, 6, 'F')
  const tf = await chain(core, team, 3, 'T')
  const pNotes = await fill(core, personalId, pf, 300, 'P')
  await fill(core, family, ff, 120, 'F')
  await fill(core, team, tf, 80, 'T')

  const smallHashes = []
  for (let i = 0; i < 50; i++)
    smallHashes.push(await addAtt(core, personalId, 'img' + i + '.webp', rand(2000 + i, i + 1)))
  await addAtt(core, personalId, 'huge.bin', Buffer.alloc(60 * MB, 7), 'application/octet-stream')

  const status = await setupSsh(core, bare, { spaceIds: [family, team] })
  t.is(status.state, 'ok')
  t.is(status.mode, 'encrypted')
  const res = await core.backup.now({})
  t.is(res.ok, true, 'first backup ok')

  const files = remoteFiles(bare)
  t.ok(files.includes('README.md'))
  t.ok(files.includes('.peernotes/backup.json'))
  t.ok(files.includes('.peernotes/manifest.json.enc'))
  t.is(files.filter((f) => f.endsWith('.md.enc')).length, 500, '500 encrypted notes')
  t.is(files.filter((f) => f.includes('/_attachments/')).length, 50, '50 attachments written, the 60 MB one is not')
  t.ok(files.includes('Personal/L1/L2/L3/L4/L5/L6/' + 'P note 5.md.enc'), 'six-level nested path with names visible')
  t.ok(
    files.some((f) => f.startsWith('Family trip/F1/F2/')),
    'shared space directory'
  )
  t.ok(files.some((f) => f.startsWith('Team/')))
  t.ok(
    files.every((f) => f === 'README.md' || f.startsWith('.peernotes/') || f.endsWith('.enc')),
    'everything but README/meta is encrypted'
  )

  const report = (await core.backup.report()).report
  t.is(report.skipped.length, 1, 'oversize file reported')
  t.is(report.skipped[0].size, 60 * MB)
  t.is((await core.backup.status()).filesSkipped, 1)

  // contents unreadable: marker not in any blob, key/token not in repo or working copy
  const grep = require('child_process').spawnSync('git', ['grep', '-c', 'SECRET-BODY-MARKER', 'main'], { cwd: bare })
  t.is(grep.status, 1, 'no plaintext marker anywhere in the repo')
  const key = await getBackupKey(core)
  const work = path.join(core.storageDir, 'backup')
  const everything = listTree(work)
    .filter((f) => !f.endsWith('.enc'))
    .map((f) => fs.readFileSync(path.join(work, f), 'utf8'))
    .join('\n')
  t.absent(everything.includes(b4a.toString(key, 'hex')), 'key not in working files')
  t.absent(JSON.stringify(await core.backup.status()).includes(b4a.toString(key, 'hex')), 'key not in status')

  // manifest decrypts and has no secrets
  const cfg = await core.backup.getConfig()
  const workDir = path.join(work, cfg.repoId, 'work')
  const mPath = path.join(workDir, '.peernotes', 'manifest.json.enc')
  const manifest = JSON.parse(b4a.toString(bcrypto.decrypt(key, fs.readFileSync(mPath))))
  t.is(manifest.spaces.length, 3)
  t.is(
    manifest.spaces.reduce((n, s) => n + s.notes.length, 0),
    500
  )
  t.ok(
    manifest.spaces.find((s) => s.name === 'Personal').attachments.some((a) => a.skipped),
    'skipped flagged in manifest'
  )

  // 2. incremental changes
  const before = commitCount(bare)
  const blobsBefore = remoteBlobs(bare)
  const pathOfNote = (name) => files.find((f) => f.endsWith('/' + name + '.md.enc'))
  await core.noteUpdateText({ spaceId: personalId, noteId: pNotes[1], text: '# edited 1\n' })
  await core.noteUpdateText({ spaceId: personalId, noteId: pNotes[2], text: '# edited 2\n' })
  await core.noteUpdateText({ spaceId: personalId, noteId: pNotes[8], text: '# edited 8\n' })
  await core.noteRename({ spaceId: personalId, noteId: pNotes[3], name: 'Renamed three' })
  // move the deepest folder under L2 (its notes get new paths)
  await core.folderUpdate({ spaceId: personalId, folderId: pf[5], parentId: pf[1] })
  await core.noteDelete({ spaceId: personalId, noteId: pNotes[4] })

  const res2 = await core.backup.now({})
  t.is(res2.ok, true)
  t.is(commitCount(bare), before + 1, 'exactly one new commit')
  const rows = diffNames(bare, 'main~1', 'main')
  const touched = new Set()
  for (const r of rows) {
    const k = r.path || r.to
    t.absent(touched.has(k), 'path appears once in the diff')
    touched.add(k)
  }
  const modified = rows
    .filter((r) => r.st === 'M')
    .map((r) => r.path)
    .sort()
  t.alike(
    modified,
    ['P note 1', 'P note 2', 'P note 8']
      .map((n) => pathOfNote(n))
      .concat(['.peernotes/manifest.json.enc'])
      .sort(),
    'only the 3 edited notes + manifest changed in place'
  )
  const renames = rows.filter((r) => r.st === 'R')
  t.is(renames.length, 51, 'renamed note + the 50 notes of the moved folder are pure Git renames')
  t.ok(
    renames.some(
      (r) => r.from === 'Personal/L1/L2/L3/L4/P note 3.md.enc' && r.to === 'Personal/L1/L2/L3/L4/Renamed three.md.enc'
    ),
    'note rename'
  )
  t.ok(
    renames.some(
      (r) => r.from === 'Personal/L1/L2/L3/L4/L5/L6/P note 5.md.enc' && r.to === 'Personal/L1/L2/L6/P note 5.md.enc'
    ),
    'folder move'
  )
  t.absent(
    rows.some((r) => r.st === 'A'),
    'nothing added'
  )
  const deleted = rows.filter((r) => r.st === 'D').map((r) => r.path)
  t.alike(deleted, [pathOfNote('P note 4')], 'deleted note removed from repo, only that one')

  // 3. attachments not rewritten (same blob ids)
  const blobsAfter = remoteBlobs(bare)
  for (const [p, id] of Object.entries(blobsBefore)) {
    if (p.includes('/_attachments/')) t.is(blobsAfter[p], id, 'attachment blob unchanged')
  }
  // a no-change run makes no commit
  const res3 = await core.backup.now({})
  t.is(res3.noop, true)
  t.is(commitCount(bare), before + 1, 'no commit when nothing changed')
})
