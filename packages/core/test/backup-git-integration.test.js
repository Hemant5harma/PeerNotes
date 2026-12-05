const test = require('brittle')
const fs = require('fs')
const path = require('path')
const b4a = require('b4a')
const bcrypto = require('../lib/backup/crypto')
const { getBackupKey } = require('../lib/backup/key')
const { git, initBare, gitHttpServer, openCore, remoteFiles, commitCount, waitFor, tmp } = require('./backup-helpers')
const { MB, TOKEN, backupOpts, dump, smallFixture, backupNow } = require('./backup-fixtures')

// Integration tests 4-8 plus privacy / controls.

test('GB integration 4: remote changed outside PeerNotes -> diverged, nothing pushed', async function (t) {
  t.timeout(120000)
  const bare = initBare(await tmp(t))
  const { core, personalId } = await openCore(t, backupOpts())
  const { notes } = await smallFixture(core, personalId)
  await backupNow(core, bare, { mode: 'encrypted' })
  const head = git(bare, ['rev-parse', 'main']).trim()

  const other = await tmp(t)
  git(other, ['clone', '-q', bare, 'c'])
  const c = path.join(other, 'c')
  fs.writeFileSync(path.join(c, 'x.txt'), 'someone else')
  git(c, ['add', '.'])
  git(c, ['-c', 'user.name=x', '-c', 'user.email=x@x', 'commit', '-q', '-m', 'outside'])
  git(c, ['push', '-q', 'origin', 'main'])
  const foreign = git(bare, ['rev-parse', 'main']).trim()
  t.not(foreign, head)

  await core.noteUpdateText({ spaceId: personalId, noteId: notes[2], text: 'changed after divergence' })
  const res = await core.backup.now({})
  t.is(res.state, 'diverged')
  t.is(res.ok, false)
  t.is(git(bare, ['rev-parse', 'main']).trim(), foreign, 'nothing was pushed, nothing force-pushed')
  t.is(commitCount(bare), 2)
  t.is((await core.backup.status()).state, 'diverged')

  // "Take over" for a diverged repo goes to a fresh branch and leaves main alone
  const to = await core.backup.takeOver({ newBranch: true })
  t.is(to.state, 'ok')
  t.ok(/^peernotes-\d{8}$/.test(to.branch), 'branch ' + to.branch)
  t.is(git(bare, ['rev-parse', 'main']).trim(), foreign, 'main untouched')
  t.ok(remoteFiles(bare, to.branch).includes('.peernotes/backup.json'), 'full backup on the new branch')
})

test('GB integration 5: second device is taken-over until it takes over', async function (t) {
  t.timeout(120000)
  const { BackupManager } = require('../lib/backup')
  const bare = initBare(await tmp(t))
  const { core, personalId } = await openCore(t, backupOpts())
  const { notes } = await smallFixture(core, personalId)
  await backupNow(core, bare, { mode: 'encrypted' })
  const base = commitCount(bare)

  const B = new BackupManager(core, { baseDir: await tmp(t), debounceMs: 50, retryDelaysMs: [20] })
  t.teardown(() => B.stop())
  t.not(B.device().id, core.backup.device().id, 'distinct device ids')
  const sb = await B.status()
  t.is(sb.state, 'taken-over')
  t.is(sb.isBackupDevice, false)
  await core.noteUpdateText({ spaceId: personalId, noteId: notes[3], text: 'edit on A' })
  await waitFor(() => commitCount(bare) === base + 1, 20000) // A's own debounced backup
  const base2 = commitCount(bare)
  const rb = await B.now({})
  t.is(rb.ok, false)
  t.is(rb.state, 'taken-over')
  t.is(commitCount(bare), base2, 'device B pushed nothing')

  const took = await B.takeOver({})
  t.is(took.state, 'ok')
  t.is(took.isBackupDevice, true)
  t.is(commitCount(bare), base2 + 1, 'device B pushes after take over')
  const bj = JSON.parse(git(bare, ['show', 'main:.peernotes/backup.json']))
  t.is(bj.backupDeviceId, B.device().id)

  const ra = await core.backup.now({})
  t.is(ra.state, 'taken-over', 'device A now stands down')
  t.is(commitCount(bare), base2 + 1, 'device A pushed nothing')
})

test('GB integration 6: restore into a fresh profile is identical; merge conflicts make copies', async function (t) {
  t.timeout(240000)
  const bare = initBare(await tmp(t))
  const { core, personalId } = await openCore(t, backupOpts())
  const family = (await core.createSharedSpace('Family trip')).id
  const fx = await smallFixture(core, personalId, 'P', { big: true })
  await smallFixture(core, family, 'Q')
  await backupNow(core, bare, { mode: 'encrypted', spaceIds: [family], attachmentLimitMB: 1 })
  const key = b4a.toString(await getBackupKey(core), 'hex')
  const srcP = await dump(core, personalId)
  const srcF = await dump(core, family)
  srcP.atts = srcP.atts.filter((a) => a[3] < 1 * MB) // the 2 MB attachment is skipped by the 1 MB limit

  const fresh = await openCore(t, backupOpts())
  try {
    await fresh.core.backup.restorePreview({ repoUrl: bare, authKind: 'ssh', backupKey: 'ab'.repeat(32) })
    t.fail('wrong key accepted')
  } catch (e) {
    t.ok(/does not match/.test(e.message), 'wrong key refused')
  }
  try {
    await fresh.core.backup.restorePreview({ repoUrl: bare, authKind: 'ssh' })
    t.fail('no key accepted')
  } catch (e) {
    t.ok(/key is required/.test(e.message), 'missing key refused')
  }
  const preview = await fresh.core.backup.restorePreview({ repoUrl: bare, authKind: 'ssh', backupKey: key })
  t.is(preview.spaces.length, 2)
  t.is(preview.spaces.find((s) => s.name === 'Personal').notes, 12)
  t.is(preview.spaces.find((s) => s.name === 'Personal').skippedAttachments, 1)
  t.is(preview.mode, 'encrypted')
  const report = await fresh.core.backup.restore({ restoreId: preview.restoreId, strategy: 'new' })
  t.is(report.failed.length, 0, 'nothing failed: ' + JSON.stringify(report.failed))
  t.is(report.notes, 24)
  t.is(report.skipped.length, 1, 'skipped attachment listed')
  t.is(report.smartFolders, 1, 'smart folder restored into the Personal space')
  const listed = await fresh.core.listSpaces()
  const rp = listed.find((s) => s.name === 'Personal (restored)')
  const rf = listed.find((s) => s.name === 'Family trip (restored)')
  t.ok(rp && rf, 'restored as new spaces')
  const gotP = await dump(fresh.core, rp.spaceId)
  const gotF = await dump(fresh.core, rf.spaceId)
  t.alike(gotP.folders, srcP.folders, 'folders: ids, names, order, icon, color, sort, view identical')
  t.alike(
    gotP.notes,
    srcP.notes,
    'notes: ids, names, order, pinned/favorite/color/icon and text (incl. properties) identical'
  )
  t.alike(gotP.atts, srcP.atts, 'attachment bytes identical (sha256)')
  const freshPersonal = listed.find((s) => s.kind === 'personal')
  t.alike((await dump(fresh.core, freshPersonal.spaceId)).smart, srcP.smart, 'smart folders identical')
  t.alike(gotF, srcF, 'shared space identical')
  t.absent(
    fs.readdirSync(path.join(fresh.core.storageDir, 'backup')).some((d) => d.startsWith('restore-')),
    'temp clone deleted'
  )

  // merge restore into the original profile (key comes from this device's Personal space)
  const preview2 = await core.backup.restorePreview({ repoUrl: bare, authKind: 'ssh' })
  await core.noteUpdateText({ spaceId: personalId, noteId: fx.notes[2], text: 'LOCAL EDIT made after the backup' })
  await core.noteDelete({ spaceId: personalId, noteId: fx.notes[3] })
  const before = (await core.notesList({ spaceId: personalId })).filter((n) => !n.deleted).length
  const rep2 = await core.backup.restore({ restoreId: preview2.restoreId, strategy: 'merge', spaceIds: [personalId] })
  t.is(rep2.failed.length, 0, JSON.stringify(rep2.failed))
  t.is(rep2.conflicts, 1, 'locally newer, different note -> copy')
  t.is(rep2.unchanged, 10)
  t.is(rep2.restored, 1, 'deleted note brought back')
  const live = (await core.notesList({ spaceId: personalId })).filter((n) => !n.deleted)
  t.ok(
    live.some((n) => n.name === 'P note 2 (from backup)'),
    'copy named (from backup)'
  )
  t.is(live.length, before + 2, 'the deleted note is back, plus one conflict copy')
  const edited = await core.noteGet({ spaceId: personalId, noteId: fx.notes[2] })
  t.is(edited.body, 'LOCAL EDIT made after the backup', 'local version kept')
  t.ok(
    (await core.noteGet({ spaceId: personalId, noteId: fx.notes[3] })).body.includes('SECRET-BODY-MARKER'),
    'deleted note restored with its text'
  )
})

async function modeRoundTrip(t, { mode, hideNames, viaHttp }) {
  const bare = initBare(await tmp(t))
  const { core, personalId } = await openCore(t, backupOpts())
  const server = viaHttp ? await gitHttpServer(bare, { token: TOKEN }) : null
  if (server) t.teardown(() => server.close())
  await smallFixture(core, personalId)
  const setup = viaHttp
    ? { repoUrl: server.url, authKind: 'token', token: TOKEN, mode, hideNames }
    : { repoUrl: bare, authKind: 'ssh', mode, hideNames }
  await core.backup.setup(setup)
  const res = await core.backup.now({})
  t.is(res.ok, true, mode + ' backup ok')
  const files = remoteFiles(bare)
  const src = await dump(core, personalId)

  const fresh = await openCore(t, backupOpts())
  const key = mode === 'encrypted' ? b4a.toString(await getBackupKey(core), 'hex') : undefined
  const pv = await fresh.core.backup.restorePreview({
    repoUrl: server ? server.url : bare,
    authKind: viaHttp ? 'token' : 'ssh',
    token: viaHttp ? TOKEN : undefined,
    backupKey: key
  })
  const rep = await fresh.core.backup.restore({ restoreId: pv.restoreId, strategy: 'new' })
  t.is(rep.failed.length, 0, JSON.stringify(rep.failed))
  const rp = (await fresh.core.listSpaces()).find((s) => s.name === 'Personal (restored)')
  const got = await dump(fresh.core, rp.spaceId)
  const freshPersonal = (await fresh.core.listSpaces()).find((s) => s.kind === 'personal')
  const smart = (await dump(fresh.core, freshPersonal.spaceId)).smart
  t.alike({ ...got, smart }, src, mode + ' restore identical')
  return { files, bare, core, key }
}

test('GB integration 7a: Encrypted mode (system git)', async function (t) {
  t.timeout(240000)
  const r = await modeRoundTrip(t, { mode: 'encrypted', hideNames: false, viaHttp: false })
  t.ok(
    r.files.some((f) => f.startsWith('Personal/SF1/SF2/') && f.endsWith('.md.enc')),
    'names visible'
  )
  t.ok(r.files.every((f) => f === 'README.md' || f.startsWith('.peernotes/') || f.endsWith('.enc')))
  const bj = JSON.parse(git(r.bare, ['show', 'main:.peernotes/backup.json']))
  t.is(bj.mode, 'encrypted')
  t.ok(bcrypto.verifyKeyCheck(b4a.from(r.key, 'hex'), bj.keyCheck), 'keyCheck verifies with the key')
  t.absent(bcrypto.verifyKeyCheck(bcrypto.generateKey(), bj.keyCheck))
})

test('GB integration 7b: Hide names mode (isomorphic-git over authenticated HTTP)', async function (t) {
  t.timeout(240000)
  const r = await modeRoundTrip(t, { mode: 'encrypted', hideNames: true, viaHttp: true })
  const data = r.files.filter((f) => !f.startsWith('.peernotes/') && f !== 'README.md')
  t.ok(
    data.length > 0 && data.every((f) => /^data\/[0-9a-f]{8}\/(a\/[0-9a-f]{64}|[0-9a-f]{32})\.enc$/.test(f)),
    'only opaque ids under data/'
  )
  t.absent(/Personal|SF1|S note/.test(r.files.join('\n')), 'no names anywhere in the tree')
  const bj = JSON.parse(git(r.bare, ['show', 'main:.peernotes/backup.json']))
  t.is(bj.hideNames, true)
  const cfg = await r.core.backup.getConfig()
  t.absent(JSON.stringify(cfg).includes(TOKEN), 'token not in config')
  const gitConfig = fs.readFileSync(
    path.join(r.core.storageDir, 'backup', cfg.repoId, 'work', '.git', 'config'),
    'utf8'
  )
  t.absent(gitConfig.includes(TOKEN), 'token not in .git/config')
  t.absent(JSON.stringify(await r.core.backup.status()).includes(TOKEN), 'token not in status')
})

test('GB integration 7c: Readable mode', async function (t) {
  t.timeout(240000)
  const r = await modeRoundTrip(t, { mode: 'readable', hideNames: false, viaHttp: false })
  t.ok(r.files.includes('.peernotes/manifest.json'), 'plain manifest')
  const noteFile = r.files.find((f) => f === 'Personal/SF1/S note 0.md')
  t.ok(noteFile, 'plain Markdown path')
  const text = git(r.bare, ['show', 'main:' + noteFile])
  t.ok(text.startsWith('---\npeernotes_id: '))
  t.ok(text.includes('SECRET-BODY-MARKER S 0 [[Other]] ![[a.png]]'), 'wiki links and embeds preserved')
  t.ok(text.includes('status: active'), 'own properties preserved')
  t.ok(
    r.files.find((f) => f.includes('/_attachments/') && f.endsWith('.webp')),
    'plain attachment with real extension'
  )
  const bj = JSON.parse(git(r.bare, ['show', 'main:.peernotes/backup.json']))
  t.is(bj.mode, 'readable')
  t.absent('keyCheck' in bj)
})

test('GB token mode: wrong token is refused without echoing secrets', async function (t) {
  t.timeout(60000)
  const bare = initBare(await tmp(t))
  const server = await gitHttpServer(bare, { token: TOKEN })
  t.teardown(() => server.close())
  const { core } = await openCore(t, backupOpts())
  try {
    await core.backup.setup({
      repoUrl: server.url,
      authKind: 'token',
      token: 'ghp_WRONG_TOKEN_value',
      mode: 'readable'
    })
    t.fail('setup accepted a bad token')
  } catch (e) {
    t.absent(/ghp_WRONG_TOKEN_value|ghp_TESTTOKEN/.test(e.message), 'no token in error: ' + e.message)
  }
  try {
    await core.backup.setup({ repoUrl: 'https://user:pw@example.com/a/b.git', authKind: 'token', token: 'x' })
    t.fail()
  } catch (e) {
    t.is(e.code, 'INVALID_INPUT', 'credentials in URL refused')
  }
  // git would read these as options rather than as the repository address.
  for (const repoUrl of ['--mirror=push', '--upload-pack=touch']) {
    try {
      await core.backup.setup({ repoUrl, authKind: 'ssh' })
      t.fail('setup accepted ' + repoUrl)
    } catch (e) {
      t.is(e.code, 'INVALID_INPUT', 'leading dash refused: ' + repoUrl)
      t.is(e.message, 'repoUrl is invalid', 'refused by the address check, before git runs')
    }
  }
})

test('GB integration 8: remote unavailable -> backoff retries -> error -> recovers', async function (t) {
  t.timeout(120000)
  const bare = initBare(await tmp(t))
  const { core, personalId } = await openCore(t, backupOpts())
  const server = await gitHttpServer(bare, { token: TOKEN })
  t.teardown(() => server.close())
  const { notes } = await smallFixture(core, personalId)
  await core.backup.setup({ repoUrl: server.url, authKind: 'token', token: TOKEN, mode: 'encrypted' })
  t.is((await core.backup.now({})).ok, true)
  const base = commitCount(bare)

  await core.noteUpdateText({ spaceId: personalId, noteId: notes[1], text: 'edited while offline' })
  server.setDown(true)
  const r = await core.backup.now({})
  t.is(r.ok, false, 'first attempt fails')
  await waitFor(async () => (await core.backup.status()).state === 'error', 20000)
  const st = await core.backup.status()
  t.is(st.error.code, 'NETWORK')
  t.absent(JSON.stringify(st).includes(TOKEN), 'no token in error status')
  t.is(commitCount(bare), base)

  server.setDown(false)
  await waitFor(async () => (await core.backup.status()).state === 'ok', 20000)
  t.is(commitCount(bare), base + 1, 'recovered: the pending change was pushed')
  t.is((await core.backup.status()).error, null)
})

test('GB public repository is refused; pause / disable controls', async function (t) {
  t.timeout(120000)
  let visible = 'private'
  const fetchImpl = async () => ({ status: 200, ok: true, json: async () => ({ private: visible === 'private' }) })
  const { core, personalId } = await openCore(t, backupOpts({ fetchImpl }))
  await smallFixture(core, personalId)
  const url = 'https://github.com/me/peernotes-backup'

  visible = 'public'
  try {
    await core.backup.setup({ repoUrl: url, authKind: 'token', token: 'x', mode: 'encrypted' })
    t.fail('setup accepted a public repo')
  } catch (e) {
    t.ok(/public/i.test(e.message), 'setup refuses a public repo')
  }

  // configured earlier, repo made public later: every run refuses before touching Git
  await core.backup._saveConfig({
    enabled: true,
    paused: false,
    repoId: 'ab'.repeat(16),
    repoUrl: url,
    branch: 'main',
    authKind: 'token',
    mode: 'readable',
    hideNames: false,
    spaceIds: [personalId],
    attachmentLimitMB: 50,
    dailyAt: '02:00',
    backupDeviceId: core.backup.device().id,
    backupDeviceLabel: 'x',
    adopt: false
  })
  core.backup.setToken('tok')
  const r = await core.backup.now({})
  t.is(r.ok, false)
  t.is(r.state, 'error')
  t.is(r.error.code, 'REPO_PUBLIC')
  t.ok(/private/.test(r.error.message))

  const paused = await core.backup.pause({})
  t.is(paused.state, 'paused')
  const resumed = await core.backup.pause({ paused: false })
  t.not(resumed.state, 'paused')
  const off = await core.backup.disable({ deleteLocal: true })
  t.is(off.state, 'off')
  t.absent(fs.existsSync(path.join(core.storageDir, 'backup', 'ab'.repeat(16))), 'local working copy removed')
})

test('GB recovery kit carries the backup key; RPC surface', async function (t) {
  t.timeout(120000)
  const bare = initBare(await tmp(t))
  const { core, personalId } = await openCore(t, backupOpts())
  t.absent('backupKey' in (await core.recoveryKit()), 'no key before backup is enabled')
  await smallFixture(core, personalId)
  await core.backup.setup({ repoUrl: bare, authKind: 'ssh', mode: 'encrypted' })
  const kit = await core.recoveryKit()
  t.is(kit.backupKey, b4a.toString(await getBackupKey(core), 'hex'))
  t.absent(JSON.stringify(await core.backup.status()).includes(kit.backupKey), 'status never contains the key')

  const createDispatcher = require('../lib/dispatcher')
  const d = createDispatcher(() => core)
  const s = await d.handle('backup.status', {})
  t.is(s.ok, true)
  t.is(s.result.state, 'ok')
  const bad = await d.handle('backup.restore', { restoreId: 'nope' })
  t.is(bad.ok, false)
  t.is(bad.error.code, 'INVALID_INPUT')
  const missing = await d.handle('backup.restore', { restoreId: 'a'.repeat(32) })
  t.is(missing.error.code, 'NOT_FOUND')
  const nonexistent = await d.handle('backup.setup', { repoUrl: bare, authKind: 'ssh', spaceIds: ['c'.repeat(64)] })
  t.is(nonexistent.error.code, 'NOT_FOUND')
})

test('GB restore: a readable backup is refused where encrypted backups are used, unless allowed', async function (t) {
  t.timeout(240000)
  const bare = initBare(await tmp(t))
  const quiet = backupOpts({ debounceMs: 10 * 60 * 1000 })
  const { core, personalId } = await openCore(t, quiet)
  await smallFixture(core, personalId)
  await backupNow(core, bare, { mode: 'encrypted' })
  // The Git host swaps in a readable backup made elsewhere (no key needed to forge it).
  const fake = initBare(await tmp(t))
  const other = await openCore(t, quiet)
  await smallFixture(other.core, other.personalId, 'X')
  await backupNow(other.core, fake, { mode: 'readable' })
  git(fake, ['push', '--force', '-q', bare, 'main'])

  await t.exception(core.backup.restorePreview({ repoUrl: bare, authKind: 'ssh' }), /not encrypted/)
  await t.exception(
    core.backup.restorePreview({ repoUrl: bare + '/', authKind: 'ssh' }),
    /not encrypted/,
    'the same repository written differently'
  )
  await t.exception(
    core.backup.restorePreview({ repoUrl: fake, authKind: 'ssh', backupKey: 'aa'.repeat(32) }),
    /not encrypted/,
    'a key typed for the restore expects an encrypted backup'
  )
  t.absent(
    fs.readdirSync(path.join(core.storageDir, 'backup')).some((d) => d.startsWith('restore-')),
    'refused clone deleted'
  )
  const other0 = await core.backup.restorePreview({ repoUrl: fake, authKind: 'ssh' })
  t.is(other0.mode, 'readable', 'another readable repo, with no key typed, still previews')
  const d = require('../lib/dispatcher')(() => core)
  const params = { repoUrl: bare, authKind: 'ssh' }
  const invalid = await d.handle('backup.restorePreview', { ...params, allowReadable: 'true' })
  t.is(invalid.error?.code, 'INVALID_INPUT', 'the override must be a boolean')
  const pv = await d.handle('backup.restorePreview', { ...params, allowReadable: true })
  t.is(pv.result?.mode, 'readable', 'an explicit RPC override still previews it')

  await core.backup.setup({ repoUrl: fake, authKind: 'ssh', mode: 'readable' })
  const mine = await core.backup.restorePreview({ repoUrl: fake, authKind: 'ssh' })
  t.is(mine.mode, 'readable', 'the configured readable repo restores even though a key is stored')

  const own = await other.core.backup.restorePreview({ repoUrl: fake, authKind: 'ssh' })
  t.is(own.mode, 'readable', 'a readable repo with no key can be previewed')
  const config = await other.core.backup.getConfig()
  await other.core.settingPut({
    spaceId: other.personalId,
    key: 'backup.config',
    value: { ...config, mode: 'encrypted' }
  })
  t.absent(await getBackupKey(other.core), 'the device has no backup key')
  await t.exception(
    other.core.backup.restorePreview({ repoUrl: fake, authKind: 'ssh' }),
    /not encrypted/,
    'encrypted configuration requires an override even without a key'
  )
})

test('GB restore: leftover restore clones are deleted when the backup manager starts', async function (t) {
  const { BackupManager } = require('../lib/backup')
  const { core } = await openCore(t)
  const baseDir = await tmp(t)
  fs.mkdirSync(path.join(baseDir, 'restore-abc', 'Personal'), { recursive: true })
  fs.writeFileSync(path.join(baseDir, 'restore-abc', 'Personal', 'n.md'), 'plain text')
  fs.mkdirSync(path.join(baseDir, 'keep-restore-x'))
  fs.writeFileSync(path.join(baseDir, 'restore-file'), 'not a clone')
  new BackupManager(core, { baseDir }) // eslint-disable-line no-new
  t.absent(fs.existsSync(path.join(baseDir, 'restore-abc')), 'abandoned clone removed')
  t.ok(fs.existsSync(path.join(baseDir, 'keep-restore-x')), 'other directories kept')
  t.ok(fs.existsSync(path.join(baseDir, 'restore-file')), 'files kept')
  new BackupManager(core, { baseDir: path.join(baseDir, 'missing') }) // eslint-disable-line no-new
})

test('GB restore: an attachment whose bytes do not match its hash is not imported', async function (t) {
  t.timeout(240000)
  const bare = initBare(await tmp(t))
  const { core, personalId } = await openCore(t, backupOpts({ debounceMs: 10 * 60 * 1000 }))
  const fx = await smallFixture(core, personalId)
  await backupNow(core, bare, { mode: 'encrypted' })
  const key = await getBackupKey(core)

  const fresh = await openCore(t, backupOpts())
  const pv = await fresh.core.backup.restorePreview({
    repoUrl: bare,
    authKind: 'ssh',
    backupKey: b4a.toString(key, 'hex')
  })
  const rs = fresh.core.backup.restores.get(pv.restoreId)
  const att = rs.manifest.spaces[0].attachments.find((a) => a.hash === fx.hashes[0])
  fs.writeFileSync(path.join(rs.dir, att.file), bcrypto.encrypt(key, Buffer.from('swapped bytes')))
  const rep = await fresh.core.backup.restore({ restoreId: pv.restoreId, strategy: 'new' })
  t.alike(rep.failed, [{ kind: 'attachment', hash: fx.hashes[0], reason: 'checksum' }])
  t.is(rep.attachments, fx.hashes.length - 1, 'matching attachments imported')
  const rp = (await fresh.core.listSpaces()).find((s) => s.name === 'Personal (restored)')
  const got = (await fresh.core.attachmentsList({ spaceId: rp.spaceId })).map((a) => a.hash).sort()
  t.alike(got, fx.hashes.slice(1).sort(), 'the swapped bytes were not stored')
})

test('GB snapshot reads note text without loading the Yjs state twice', async function (t) {
  t.timeout(60000)
  const reader = require('../lib/reader')
  const { buildSnapshot } = require('../lib/backup/snapshot')
  const { core, personalId } = await openCore(t)
  await smallFixture(core, personalId)
  const orig = reader.getNoteYdoc
  let calls = 0
  reader.getNoteYdoc = async (...args) => {
    calls++
    return orig(...args)
  }
  t.teardown(() => {
    reader.getNoteYdoc = orig
  })
  const snap = await buildSnapshot(core, {
    spaceIds: [personalId],
    attachmentLimitBytes: MB,
    layout: { mode: 'encrypted', hideNames: false }
  })
  t.is(calls, 0, 'no Yjs state encoded for the backup')
  const notes = snap.spaces[0].notes
  t.is(notes.length, 12)
  t.ok(b4a.toString(await snap.files.get(notes[0].file).read()).includes('SECRET-BODY-MARKER'), 'body included')
})

test('GB local backup folder with a space in its path (regression)', async function (t) {
  t.timeout(120000)
  // e.g. C:\Users\Jane Doe\My Backups on Windows: git gets the path as one argument
  const bare = initBare(path.join(await tmp(t), 'My Backups', 'notes.git'))
  const { core, personalId } = await openCore(t, backupOpts({ debounceMs: 10 * 60 * 1000 }))
  await smallFixture(core, personalId)
  await backupNow(core, bare, { mode: 'readable' })
  t.ok(commitCount(bare) > 0, 'backed up')
  const pv = await core.backup.restorePreview({ repoUrl: bare, authKind: 'ssh' })
  t.is(pv.mode, 'readable', 'restore preview reads it')
  await t.exception(core.backup.setup({ repoUrl: 'https://example.com/a b.git', authKind: 'ssh' }), /invalid/)
})
