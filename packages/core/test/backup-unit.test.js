const test = require('brittle')
const b4a = require('b4a')
const paths = require('../lib/backup/paths')
const md = require('../lib/backup/markdown')
const mf = require('../lib/backup/manifest')
const bcrypto = require('../lib/backup/crypto')
const gh = require('../lib/backup/github')
const { BackupScheduler, msUntilDaily } = require('../lib/backup/scheduler')
const { validateParams } = require('../lib/params')

// ---------------------------------------------------------------- paths (GB1)

test('path sanitizer: forbidden chars, trailing dots/spaces, reserved names, length', function (t) {
  const s = paths.sanitizeSegment
  t.is(s('a/b\\c:d*e?f"g<h>i|j'), 'a_b_c_d_e_f_g_h_i_j')
  t.is(s('hello. . '), 'hello')
  t.is(s('   '), '_')
  t.is(s(''), '_')
  t.is(s('CON'), 'CON_')
  t.is(s('nul'), 'nul_')
  t.is(s('com1'), 'com1_')
  t.is(s('LPT9.txt'), 'LPT9_.txt')
  t.is(s('console'), 'console', 'only exact reserved names change')
  t.is(s('.git'), '_git', 'leading dots never produce hidden or .git entries')
  t.is(s('a\u0001b'), 'a_b', 'control chars replaced')
  t.is(Array.from(s('x'.repeat(500))).length, paths.MAX_SEGMENT)
  const emoji = '\u{1F600}'.repeat(300)
  t.is(Array.from(s(emoji)).length, paths.MAX_SEGMENT, 'truncates by code point, no broken surrogates')
  t.is(
    s('\u0928\u094b\u091f\u094d\u0938 \u2013 \u092f\u094b\u091c\u0928\u093e'),
    '\u0928\u094b\u091f\u094d\u0938 \u2013 \u092f\u094b\u091c\u0928\u093e',
    'Hindi kept'
  )
  t.is(s('e\u0301'), '\u00e9', 'NFC normalised')
})

test('path collisions are stable across runs and input order', function (t) {
  const folders = [
    { folderId: 'f2', parentId: null, name: 'Work' },
    { folderId: 'f1', parentId: null, name: 'work' },
    { folderId: 'f3', parentId: 'f1', name: 'Sub' }
  ]
  const notes = [
    { noteId: 'n3', folderId: 'f1', name: 'Plan', createdAt: 30 },
    { noteId: 'n1', folderId: 'f1', name: 'plan', createdAt: 10 },
    { noteId: 'n2', folderId: 'f1', name: 'Plan', createdAt: 20 },
    { noteId: 'n4', folderId: 'f1', name: 'CON', createdAt: 40 },
    { noteId: 'n5', folderId: 'f3', name: 'a/b', createdAt: 1 }
  ]
  const a = paths.buildSpacePaths('Personal', folders, notes)
  const b = paths.buildSpacePaths('Personal', [...folders].reverse(), [...notes].reverse())
  for (const [id, p] of a.notePaths) t.is(b.notePaths.get(id), p, 'order-independent ' + id)
  for (const [id, p] of a.folderPaths) t.is(b.folderPaths.get(id), p, 'folder order-independent ' + id)
  t.is(a.folderPaths.get('f1'), 'Personal/work')
  t.is(a.folderPaths.get('f2'), 'Personal/Work (2)', 'case-insensitive collision gets a suffix')
  t.is(a.notePaths.get('n1'), 'Personal/work/plan.md', 'oldest note keeps the plain name')
  t.is(a.notePaths.get('n2'), 'Personal/work/Plan (2).md')
  t.is(a.notePaths.get('n3'), 'Personal/work/Plan (3).md')
  t.is(a.notePaths.get('n4'), 'Personal/work/CON_.md')
  t.is(a.notePaths.get('n5'), 'Personal/work/Sub/a_b.md')
})

test('top-level reserved names and space collisions', function (t) {
  const dirs = paths.allocateSpaceDirs([
    { id: 's2', name: 'Family' },
    { id: 's1', name: 'family' },
    { id: 's3', name: 'data' },
    { id: 's4', name: '.peernotes' }
  ])
  t.is(dirs.get('s1'), 'family')
  t.is(dirs.get('s2'), 'Family (2)')
  t.is(dirs.get('s3'), 'data (2)', 'data/ is reserved for hide-names mode')
  t.is(dirs.get('s4'), '_peernotes')
  const p = paths.buildSpacePaths('P', [{ folderId: 'f', parentId: null, name: '_attachments' }], [])
  t.is(p.folderPaths.get('f'), 'P/_attachments (2)', 'a folder cannot take the attachments directory')
  t.ok(paths.isSafeRelPath('P/a/b.md'))
  for (const bad of ['../x', 'a/../b', '/abs', 'C:/x', 'a\\b', '.git/config', 'a/.git/x', 'a//b', ''])
    t.absent(paths.isSafeRelPath(bad), bad)
})

// ---------------------------------------------------------------- markdown (GB1)

function roundTrip(t, body, extra = {}) {
  const file = md.toBackupMarkdown({
    noteId: '9b1e'.repeat(8),
    createdAt: 1760000000000,
    updatedAt: 1761000000000,
    pinned: true,
    favorite: false,
    body,
    ...extra
  })
  const back = md.restoreNoteText(file)
  t.is(back.text, body, 'exact text round-trip')
  t.is(back.noteId, '9b1e'.repeat(8))
  return file
}

test('front-matter round-trip: bodies with and without their own front-matter', function (t) {
  const f1 = roundTrip(t, '# Title\n\nBody with [[wiki]] and ![[img.png]]\n')
  t.ok(f1.startsWith('---\npeernotes_id: '), 'front-matter first')
  t.ok(/\ncreated: 2025-10-09T08:53:20Z\n/.test(f1))
  t.ok(f1.includes('pinned: true'))
  roundTrip(t, '')
  roundTrip(t, '---\n')
  roundTrip(t, '---\n---\nbody')
  const own = '---\nstatus: active\ntags: [work/planning]\ncreated: mine\n---\n# Heading\ntext'
  const f2 = roundTrip(t, own)
  t.ok(f2.includes('status: active'), 'user properties preserved')
  t.is((f2.match(/^created:/gm) || []).length, 1, 'user created key not duplicated')
  roundTrip(t, '---\r\nstatus: x\r\n---\r\nbody\r\nline2\r\n')
  roundTrip(t, '---\nonly: fm\n---')
  roundTrip(t, '---\n\n---\nx')
  roundTrip(t, '\u0928\u094b\u091f\u094d\u0938 \u{1F600}\n')
  roundTrip(t, '---\npeernotes_x: keep-looking-key\n---\nbody')
})

test('restore of a file without PeerNotes front-matter keeps it untouched', function (t) {
  const r = md.restoreNoteText('---\ntitle: foreign\n---\ntext')
  t.is(r.text, '---\ntitle: foreign\n---\ntext')
  t.is(r.noteId, null)
})

test('backup keeps Markdown between horizontal rules below its properties', function (t) {
  const body = '---\n# Title\n\nKeep this.\n\n---\nTail'
  const file = roundTrip(t, body)
  t.ok(file.endsWith('\n---\n' + body))
  const legacy = body.replace('---\n', '---\npeernotes_id: abc\n')
  t.alike(md.restoreNoteText(legacy), { text: body, noteId: 'abc' }, 'older backups still restore the full note')
})

// ---------------------------------------------------------------- manifest (GB1)

test('manifest round-trip and no secret fields', function (t) {
  const snap = {
    spaces: [
      {
        id: 'a'.repeat(64),
        name: 'Personal',
        kind: 'personal',
        folders: [
          {
            id: 'f',
            parentId: null,
            name: 'Work',
            order: 'a0',
            icon: 'briefcase',
            color: 'blue',
            sort: 'manual',
            view: 'list'
          }
        ],
        notes: [
          {
            id: 'n',
            folderId: 'f',
            name: 'Q4',
            order: 'a1',
            path: 'Personal/Work/Q4.md',
            file: 'Personal/Work/Q4.md.enc',
            pinned: true,
            favorite: false,
            color: null,
            icon: null,
            created: 'x',
            updated: 'y',
            sha256: 'z'
          }
        ],
        attachments: [
          { hash: 'h', path: 'p', file: 'p.enc', name: 'a.webp', mime: 'image/webp', size: 3, skipped: false }
        ]
      }
    ],
    settings: [
      { key: 'editor.fontSize', value: 14 },
      { key: 'identity.secretKey', value: 'SECRET' },
      { key: 'backup.key', value: 'KEY' },
      { key: 'backup.config', value: { repoUrl: 'x' } },
      { key: 'api.token', value: 'tok' },
      { key: 'x.tokenizer', value: 1 },
      { key: 'nested', value: { password: 'p' } }
    ],
    themes: [{ id: 't', name: 'Dark', mode: 'dark' }],
    snippets: []
  }
  const m = mf.buildManifest(snap, { app: '0.1.0', backupAt: '2026-10-29T11:05:00Z' })
  const back = mf.parseManifest(JSON.stringify(m))
  t.alike(back, m, 'round-trips through JSON')
  t.alike(Object.keys(m.settings), ['editor.fontSize'], 'secret-looking settings are dropped')
  const text = JSON.stringify(m)
  for (const needle of ['SECRET', 'tok', 'KEY', 'repoUrl']) t.absent(text.includes(needle), 'no ' + needle)
  t.exception(() => mf.assertNoSecrets({ a: { encryptionKey: 'x' } }), 'guard throws on secret-looking key')
  t.exception(() => mf.assertNoSecrets({ list: [{ backupKey: 'x' }] }))
  t.execution(() => mf.assertNoSecrets({ notes: [{ name: 'tokens in a note title are values, not keys' }] }))
  t.is(
    mf.manifestContentHash(m),
    mf.manifestContentHash({ ...m, backupAt: 'other' }),
    'time-only change is not a content change'
  )
  t.exception(() => mf.parseManifest('{"format":"nope"}'))
  t.exception(
    () => mf.parseManifest('{"format":"peernotes-manifest","version":99,"spaces":[]}'),
    'newer version refused'
  )
})

// ---------------------------------------------------------------- crypto (GB2)

test('encryption: round-trip, wrong key, tamper, truncation, keyCheck', function (t) {
  const key = bcrypto.generateKey()
  const other = bcrypto.generateKey()
  t.is(key.byteLength, 32)
  const sizes = [0, 1, 100, bcrypto.CHUNK - 1, bcrypto.CHUNK, bcrypto.CHUNK + 1, bcrypto.CHUNK * 2 + 5]
  for (const n of sizes) {
    const plain = b4a.alloc(n, 7)
    if (n > 3) plain[n >> 1] = 9
    const enc = bcrypto.encrypt(key, plain)
    t.ok(b4a.equals(bcrypto.decrypt(key, enc), plain), 'round-trip ' + n)
  }
  const a = bcrypto.encrypt(key, 'same')
  const b = bcrypto.encrypt(key, 'same')
  t.absent(b4a.equals(a, b), 'random header: same plaintext encrypts differently')
  t.exception(() => bcrypto.decrypt(other, a), 'wrong key fails')
  const tampered = b4a.from(a)
  tampered[tampered.length - 3] ^= 1
  t.exception(() => bcrypto.decrypt(key, tampered), 'tampered ciphertext fails')
  const hdr = b4a.from(a)
  hdr[6] ^= 1
  t.exception(() => bcrypto.decrypt(key, hdr), 'tampered header fails')
  const big = bcrypto.encrypt(key, b4a.alloc(bcrypto.CHUNK * 2 + 5, 1))
  t.exception(() => bcrypto.decrypt(key, big.subarray(0, big.length - 1000)), 'truncation fails')
  t.exception(
    () => bcrypto.decrypt(key, big.subarray(0, 4 + 24 + bcrypto.CHUNK + 17)),
    'dropping the final chunk fails'
  )
  t.exception(() => bcrypto.decrypt(key, b4a.from('garbage')), 'garbage fails')
  t.exception(() => bcrypto.encrypt(b4a.alloc(5), 'x'), 'bad key size refused')
  const kc = bcrypto.makeKeyCheck(key)
  t.ok(bcrypto.verifyKeyCheck(key, kc))
  t.absent(bcrypto.verifyKeyCheck(other, kc))
  t.absent(bcrypto.verifyKeyCheck(key, 'AAAA'))
})

// ---------------------------------------------------------------- github helpers

test('github helpers: url parsing, credential refusal, visibility check', async function (t) {
  t.alike(gh.parseGithubUrl('https://github.com/me/notes.git'), { owner: 'me', repo: 'notes' })
  t.alike(gh.parseGithubUrl('git@github.com:me/notes'), { owner: 'me', repo: 'notes' })
  t.is(gh.parseGithubUrl('https://gitlab.com/me/notes'), null)
  t.ok(gh.hasEmbeddedCredentials('https://user:pw@github.com/a/b'))
  t.ok(gh.hasEmbeddedCredentials('https://tok@github.com/a/b'))
  t.absent(gh.hasEmbeddedCredentials('https://github.com/a/b'))
  t.absent(gh.hasEmbeddedCredentials('git@github.com:a/b'))

  const fake = (status, body) => async () => ({ status, ok: status >= 200 && status < 300, json: async () => body })
  const url = 'https://github.com/me/notes'
  t.is(await gh.checkRepoVisibility({ url, token: 't', fetchImpl: fake(200, { private: true }) }), 'private')
  t.is(await gh.checkRepoVisibility({ url, token: 't', fetchImpl: fake(200, { private: false }) }), 'public')
  t.is(
    await gh.checkRepoVisibility({ url, token: null, fetchImpl: fake(404, {}) }),
    'unknown',
    'anonymous 404 = private or missing'
  )
  try {
    await gh.checkRepoVisibility({ url, token: 't', fetchImpl: fake(404, {}) })
    t.fail()
  } catch (e) {
    t.is(e.code, 'NOT_FOUND')
  }
  try {
    await gh.checkRepoVisibility({ url, token: 't', fetchImpl: fake(401, {}) })
    t.fail()
  } catch (e) {
    t.is(e.code, 'AUTH')
  }
  try {
    await gh.checkRepoVisibility({
      url,
      token: 't',
      fetchImpl: async () => {
        throw new Error('boom ghp_secret')
      }
    })
    t.fail()
  } catch (e) {
    t.is(e.code, 'NETWORK')
    t.absent(/ghp_secret/.test(e.message), 'no secret in error')
  }
  t.is(
    await gh.checkRepoVisibility({
      url: 'https://example.com/a/b',
      token: 't',
      fetchImpl: async () => {
        throw new Error('should not be called')
      }
    }),
    'unknown',
    'non-GitHub hosts skip the check'
  )
})

// ---------------------------------------------------------------- scheduler (GB4)

test('scheduler: debounce collapses edits, retry backs off, manual runs share', async function (t) {
  t.timeout(10000)
  let runs = 0
  let failNext = 0
  const times = []
  const s = new BackupScheduler({
    debounceMs: 60,
    retryDelaysMs: [30, 60, 120],
    run: async () => {
      runs++
      times.push(Date.now())
      if (failNext > 0) {
        failNext--
        return { ok: false, retryable: true }
      }
      return { ok: true }
    }
  })
  s.start()
  s.notifyChange()
  await new Promise((r) => setTimeout(r, 30))
  s.notifyChange()
  await new Promise((r) => setTimeout(r, 40))
  t.is(runs, 0, 'debounce restarted by the second edit')
  await new Promise((r) => setTimeout(r, 120))
  t.is(runs, 1, 'one run after the quiet period')

  failNext = 3
  const start = Date.now()
  const first = await s.runNow({ manual: true })
  t.absent(first.ok)
  await new Promise((r) => setTimeout(r, 400))
  t.is(runs, 5, '1 manual + retries until success (fail, fail, fail, ok)')
  t.is(s.failures, 0, 'failures reset after success')
  t.ok(times[3] - times[2] >= 50 && times[4] - times[3] >= 100, 'backoff grows: ' + (Date.now() - start))

  const [p1, p2] = [s.runNow({ manual: true }), s.runNow({ manual: true })]
  t.is(p1, p2, 'concurrent runs share one promise')
  await p1
  s.pause()
  const before = runs
  s.notifyChange()
  await new Promise((r) => setTimeout(r, 150))
  t.is(runs, before, 'paused scheduler does not run on edits')
  s.stop()
})

test('scheduler: "Back up now" after edits during a running backup backs up again', async function (t) {
  t.timeout(10000)
  let runs = 0
  let release = null
  const s = new BackupScheduler({
    debounceMs: 60000,
    run: async () => {
      const n = ++runs
      if (n === 1) await new Promise((r) => (release = r))
      return { ok: true, n }
    }
  })
  s.start()

  // An automatic run is in progress and has taken its snapshot.
  const background = s.runNow()
  t.is(s.runNow({ manual: true }), background, 'no edits since it started: a manual request shares it')

  // The user edits, then clicks "Back up now" while that run is still going.
  s.notifyChange()
  const manual = s.runNow({ manual: true })
  t.not(manual, background, 'the manual request does not reuse the older snapshot')
  t.is(s.runNow({ manual: true }), manual, 'further clicks share the same follow-up run')
  release()
  t.is((await background).n, 1)
  t.is((await manual).n, 2, '"Back up now" resolves with a run that started after the edits')
  t.is(runs, 2, 'exactly one extra run')
  s.stop()
})

test('scheduler: daily time computation', function (t) {
  const now = new Date(2026, 9, 29, 10, 0, 0)
  t.is(msUntilDaily(now, '11:30'), 90 * 60 * 1000)
  t.is(msUntilDaily(now, '09:00'), 23 * 3600 * 1000, 'rolls over to tomorrow')
  t.is(msUntilDaily(now, 'bad'), msUntilDaily(now, '02:00'), 'falls back to 02:00')
})

// ---------------------------------------------------------------- RPC params (GB6)

test('backup.* param validation', function (t) {
  t.execution(() => validateParams('backup.status', {}))
  t.execution(() =>
    validateParams('backup.setup', {
      repoUrl: 'https://github.com/a/b',
      token: 'x',
      mode: 'encrypted',
      spaceIds: ['a'.repeat(64)],
      attachmentLimitMB: 50
    })
  )
  t.exception(() => validateParams('backup.setup', { spaceIds: ['nothex'] }), 'spaceIds must be hex ids')
  t.exception(() => validateParams('backup.setup', { createRepo: 'yes' }), 'createRepo must be an object')
  t.exception(() => validateParams('backup.setup', { hideNames: 'yes' }))
  t.exception(() => validateParams('backup.test', {}), 'repoUrl required')
  t.exception(() => validateParams('backup.restore', { restoreId: 'x' }), 'restoreId hex32')
  t.execution(() =>
    validateParams('backup.restore', { restoreId: 'a'.repeat(32), strategy: 'merge', mapping: { x: 'y' } })
  )
  t.exception(() => validateParams('backup.restore', { restoreId: 'a'.repeat(32), mapping: [] }))
  t.exception(() => validateParams('backup.pause', { paused: 1 }))
  t.exception(() => validateParams('backup.takeOver', { newBranch: 'x' }))
})

function previewMgr(t, calls) {
  const os = require('os')
  const fs = require('fs')
  const path = require('path')
  const { BackupManager } = require('../lib/backup')
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pn-restore-'))
  t.teardown(() => fs.rmSync(baseDir, { recursive: true, force: true }))
  return new BackupManager(
    {},
    {
      baseDir,
      gitFactory: (o) => {
        calls.push(o)
        return {
          clone: async () => {
            throw new Error('offline')
          }
        }
      }
    }
  )
}

test('restorePreview: the stored token is only sent to https github.com URLs', async function (t) {
  const calls = []
  const mgr = previewMgr(t, calls)
  mgr.setToken('stored')
  for (const repoUrl of ['http://evil.example/x.git', 'https://evil.example/x.git', 'http://github.com/me/notes']) {
    await t.exception(mgr.restorePreview({ repoUrl }), /github/i, 'stored token refused for ' + repoUrl)
  }
  await t.exception(mgr.restorePreview({ repoUrl: '-uhttps://github.com/a/b', token: 'typed' }), /invalid/)
  await t.exception(mgr.restorePreview({ repoUrl: 'https://u:p@github.com/a/b', token: 'typed' }), /credentials/)
  t.is(calls.length, 0, 'no clone attempted')
})

test('restorePreview: a restore token does not replace the scheduled-backup token', async function (t) {
  const calls = []
  const mgr = previewMgr(t, calls)
  mgr.setToken('stored')
  await t.exception(mgr.restorePreview({ repoUrl: 'https://github.com/me/old-backup', token: 'restore-only' }))
  t.is(calls.length, 1)
  t.is(calls[0].auth.token, 'restore-only', 'preview clones with the typed token')
  t.is(mgr.token, 'stored', 'stored token unchanged')
})
