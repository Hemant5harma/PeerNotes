'use strict'

// Backup runner. One call = one backup pass:
// prepare working copy -> divergence/single-device checks -> snapshot -> diff -> write
// -> commit -> push -> state. Never force-pushes, never merges. Node/Electron only.

const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const b4a = require('b4a')
const bcrypto = require('./crypto')
const { buildSnapshot } = require('./snapshot')
const { buildManifest, manifestContentHash, sha256Hex } = require('./manifest')
const { checkRepoVisibility, parseGithubUrl } = require('./github')
const { createGit, GitError } = require('./git')

const MB = 1024 * 1024
const BACKUP_JSON = '.peernotes/backup.json'
const MANIFEST_ENC = '.peernotes/manifest.json.enc'
const MANIFEST_PLAIN = '.peernotes/manifest.json'
const README = 'README.md'
const DEFAULT_BATCH_BYTES = 500 * MB
const AUTHOR = { name: 'PeerNotes Backup', email: 'backup@peernotes.local' }

class BackupError extends Error {
  constructor(code, message) {
    super(message)
    this.name = 'BackupError'
    this.code = code // NO_KEY | REPO_PUBLIC | TAKEN_OVER | DIVERGED | AUTH | NETWORK | NOT_FOUND | REJECTED | TOOL_MISSING | UNKNOWN | INTERNAL
  }
}

const FIXED_MESSAGES = {
  NO_KEY: 'The backup key is missing on this device.',
  REPO_PUBLIC: 'The repository is public. PeerNotes only backs up to private repositories.',
  TAKEN_OVER: 'Backups for this repository now run on another device.',
  DIVERGED: 'This repository changed outside PeerNotes.'
}

function toBackupError(err) {
  if (err instanceof BackupError) return err
  if (err instanceof GitError) return new BackupError(err.code, err.message)
  // anything else: never surface raw text (could contain paths or content)
  return new BackupError('INTERNAL', 'Backup failed unexpectedly.')
}

function keyFingerprint(key) {
  if (!key) return null
  return crypto.createHmac('sha256', key).update('peernotes-keyfp').digest('hex').slice(0, 16)
}

function readJsonSafe(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return fallback
  }
}

function writeFileAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = file + '.tmp'
  fs.writeFileSync(tmp, data)
  fs.renameSync(tmp, file)
}

function pruneEmptyDirs(root, relFile) {
  let dir = path.dirname(path.join(root, relFile))
  const stop = path.resolve(root)
  while (path.resolve(dir) !== stop && path.resolve(dir).startsWith(stop)) {
    try {
      if (fs.readdirSync(dir).length) break
      fs.rmdirSync(dir)
    } catch {
      break
    }
    dir = path.dirname(dir)
  }
}

function pad(n) {
  return String(n).padStart(2, '0')
}
function stamp(d) {
  return (
    d.getFullYear() +
    '-' +
    pad(d.getMonth() + 1) +
    '-' +
    pad(d.getDate()) +
    ' ' +
    pad(d.getHours()) +
    ':' +
    pad(d.getMinutes())
  )
}

function readmeText(config) {
  const lines = [
    '# PeerNotes backup',
    '',
    'This repository is an automatic backup made by [PeerNotes](https://github.com/), a peer-to-peer Markdown notes app.',
    'Do not edit files here: changes are not synced back and the next backup may overwrite them.',
    ''
  ]
  if (config.mode === 'encrypted') {
    lines.push(
      config.hideNames
        ? 'Contents and names are **encrypted**. Only the PeerNotes backup key can read them.'
        : 'Note contents and attachments are **encrypted**. Folder and note names are visible. Only the PeerNotes backup key can read the contents.'
    )
  } else {
    lines.push('This backup is **readable**: notes are plain Markdown and attachments are plain files.')
  }
  lines.push(
    '',
    '## Restore',
    '',
    'In PeerNotes open Settings, Backup and recovery, then **Restore from Git backup**.',
    ''
  )
  return lines.join('\n')
}

async function readBackupJson(git, oid, workDir) {
  let raw
  if (oid) raw = await git.readFileAt(oid, BACKUP_JSON)
  else {
    try {
      raw = fs.readFileSync(path.join(workDir, BACKUP_JSON))
    } catch {
      raw = null
    }
  }
  if (!raw) return null
  try {
    const j = JSON.parse(raw.toString('utf8'))
    return j && j.format === 'peernotes-git-backup' ? j : null
  } catch {
    return null
  }
}

// ctx: see manager.js. Returns a result object; throws BackupError.
async function runBackup(ctx) {
  const { core, config, key, auth, device, dirs, appVersion = require('../../package.json').version } = ctx
  const now = ctx.now ? ctx.now() : new Date()
  const progress = ctx.onProgress || (() => {})
  const gitFactory = ctx.gitFactory || createGit
  const encrypted = config.mode === 'encrypted'
  const layout = { mode: config.mode, hideNames: !!config.hideNames }
  const limit = Math.min(95, Math.max(1, config.attachmentLimitMB || 50)) * MB

  try {
    if (encrypted && !key) throw new BackupError('NO_KEY', FIXED_MESSAGES.NO_KEY)

    // GitHub: never push to a public repo (checked before every push).
    if (parseGithubUrl(config.repoUrl)) {
      const vis = await checkRepoVisibility({
        url: config.repoUrl,
        token: auth && auth.kind === 'token' ? auth.token : null,
        fetchImpl: ctx.fetchImpl
      })
      if (vis === 'public') throw new BackupError('REPO_PUBLIC', FIXED_MESSAGES.REPO_PUBLIC)
    }

    progress({ phase: 'prepare' })
    const git = gitFactory({
      dir: dirs.work,
      url: config.repoUrl,
      branch: config.branch || 'main',
      auth,
      gitBin: ctx.gitBin
    })
    await git.init()

    const state = readJsonSafe(dirs.state, null) || { v: 1, files: {}, fp: null }
    const fp = [config.mode, config.hideNames ? 'h' : 'n', keyFingerprint(key)].join('|')
    const sameLayout = state.fp === fp
    const known = sameLayout ? state.files : {}

    // ---- remote / divergence / single-device checks ----
    let remote = await git.remoteHead()
    let local = await git.localHead()
    let adopted = false
    if (remote) {
      if (remote !== local) await git.fetch()
      if (!local) {
        // fresh working copy of a non-empty remote
        const bj = await readBackupJson(git, remote, dirs.work)
        if (!bj) throw new BackupError('DIVERGED', FIXED_MESSAGES.DIVERGED)
        if (bj.backupDeviceId !== device.id && !config.adopt)
          throw new BackupError('TAKEN_OVER', FIXED_MESSAGES.TAKEN_OVER)
        await git.resetTo(remote)
        local = remote
        adopted = bj.backupDeviceId !== device.id
      } else if (remote !== local) {
        if (await git.isAncestor(remote, local)) {
          // local is ahead (a previous push failed): fine, push below
        } else if (await git.isAncestor(local, remote)) {
          const bj = await readBackupJson(git, remote, dirs.work)
          if (bj && bj.backupDeviceId !== device.id) {
            if (!config.adopt) throw new BackupError('TAKEN_OVER', FIXED_MESSAGES.TAKEN_OVER)
            await git.resetTo(remote)
            local = remote
            adopted = true
          } else {
            throw new BackupError('DIVERGED', FIXED_MESSAGES.DIVERGED)
          }
        } else {
          throw new BackupError('DIVERGED', FIXED_MESSAGES.DIVERGED)
        }
      }
    }
    const existingBj = await readBackupJson(git, null, dirs.work)
    if (existingBj && existingBj.backupDeviceId !== device.id && !config.adopt)
      throw new BackupError('TAKEN_OVER', FIXED_MESSAGES.TAKEN_OVER)

    // ---- snapshot ----
    progress({ phase: 'snapshot' })
    const snap = await buildSnapshot(core, { spaceIds: config.spaceIds, attachmentLimitBytes: limit, layout })
    const desired = new Map(snap.files) // repoPath -> {sha, size, read, kind}

    // manifest (rewritten only when content other than backupAt changed)
    const manifest = buildManifest(snap, { app: appVersion, backupAt: now.toISOString() })
    const manifestPath = encrypted ? MANIFEST_ENC : MANIFEST_PLAIN
    const mHash = manifestContentHash(manifest)
    desired.set(manifestPath, {
      repoPath: manifestPath,
      kind: 'meta',
      sha: mHash,
      size: 0,
      read: async () => b4a.from(JSON.stringify(manifest, null, 2))
    })
    const readme = b4a.from(readmeText(config))
    desired.set(README, {
      repoPath: README,
      kind: 'meta',
      sha: sha256Hex(readme),
      size: readme.byteLength,
      read: async () => readme,
      plain: true
    })

    const keyCheck = encrypted
      ? existingBj && existingBj.keyCheck && bcrypto.verifyKeyCheck(key, existingBj.keyCheck)
        ? existingBj.keyCheck
        : bcrypto.makeKeyCheck(key)
      : undefined
    const bjObj = {
      format: 'peernotes-git-backup',
      version: 1,
      mode: config.mode,
      hideNames: !!config.hideNames,
      createdAt: (existingBj && existingBj.createdAt) || now.toISOString(),
      backupDeviceId: device.id,
      backupDeviceLabel: device.label,
      ...(keyCheck ? { keyCheck } : {})
    }
    const bjBytes = b4a.from(JSON.stringify(bjObj, null, 2))
    desired.set(BACKUP_JSON, {
      repoPath: BACKUP_JSON,
      kind: 'meta',
      sha: sha256Hex(bjBytes),
      size: bjBytes.byteLength,
      read: async () => bjBytes,
      plain: true
    })

    // ---- diff ----
    const tracked = new Set(await git.listTracked())
    const writes = []
    let added = 0
    let changed = 0
    for (const [p, f] of desired) {
      if (tracked.has(p) && known[p] === f.sha && fs.existsSync(path.join(dirs.work, p))) continue
      writes.push(f)
      if (f.kind !== 'meta') {
        if (tracked.has(p)) changed++
        else added++
      }
    }
    // (moves are counted as removed + added; fine for a commit message)
    const removes = [...tracked].filter((p) => !desired.has(p))
    const removed = removes.filter((p) => !p.startsWith('.peernotes/') && p !== README).length

    const aheadOfRemote = !!local && local !== remote
    const noopContent = writes.length === 0 && removes.length === 0
    if (noopContent && !aheadOfRemote) {
      return {
        state: 'ok',
        noop: true,
        commit: local,
        counts: { changed: 0, added: 0, removed: 0 },
        skipped: snap.skipped,
        warnings: snap.warnings,
        pushed: false
      }
    }

    // ---- write / commit / push, in <=maxBatchBytes batches ----
    const maxBatch = ctx.maxBatchBytes || DEFAULT_BATCH_BYTES
    const batches = []
    let cur = []
    let curBytes = 0
    for (const f of writes.filter((w) => w.kind !== 'meta')) {
      if (cur.length && curBytes + f.size > maxBatch) {
        batches.push(cur)
        cur = []
        curBytes = 0
      }
      cur.push(f)
      curBytes += f.size
    }
    batches.push(cur.concat(writes.filter((w) => w.kind === 'meta'))) // meta + deletions ride in the last batch
    const total = writes.length
    let done = 0
    let lastCommit = local
    const newState = { v: 1, fp, files: { ...known }, lastPushed: state.lastPushed || null }

    // A removed file whose content reappears at a new path (rename / move) is moved on disk,
    // so Git records a pure rename instead of delete + add of fresh ciphertext.
    const movable = new Map() // sha -> [old paths]
    for (const p of removes) {
      const sha = known[p]
      if (!sha || p.startsWith('.peernotes/') || p === README) continue
      if (!movable.has(sha)) movable.set(sha, [])
      movable.get(sha).push(p)
    }
    const moves = new Map() // new path -> old path
    for (const f of writes) {
      if (f.kind === 'meta') continue
      const olds = movable.get(f.sha)
      if (olds && olds.length) moves.set(f.repoPath, olds.shift())
    }
    // Stage the old content under temporary names first, so case-only renames (a.md -> A.md)
    // on a case-insensitive disk cannot clobber each other.
    const stash = new Map()
    for (const [np, op] of moves) {
      const tmpName = path.join(dirs.work, '.peernotes', 'tmp-move-' + stash.size)
      try {
        fs.mkdirSync(path.dirname(tmpName), { recursive: true })
        fs.renameSync(path.join(dirs.work, op), tmpName)
        stash.set(np, tmpName)
      } catch {
        /* fall back to a normal write */
      }
    }
    for (const p of removes) {
      try {
        fs.rmSync(path.join(dirs.work, p), { force: true })
      } catch {
        // The backup drops the file from its state even if removal fails.
      }
      pruneEmptyDirs(dirs.work, p)
      delete newState.files[p]
    }

    if (!noopContent) {
      for (let i = 0; i < batches.length; i++) {
        const batch = batches[i]
        const last = i === batches.length - 1
        const addPaths = []
        for (const f of batch) {
          const stashed = stash.get(f.repoPath)
          if (stashed) {
            fs.mkdirSync(path.dirname(path.join(dirs.work, f.repoPath)), { recursive: true })
            fs.renameSync(stashed, path.join(dirs.work, f.repoPath))
          } else {
            const plain = await f.read()
            const bytes = encrypted && !f.plain ? bcrypto.encrypt(key, plain) : plain
            writeFileAtomic(path.join(dirs.work, f.repoPath), bytes)
          }
          addPaths.push(f.repoPath)
          newState.files[f.repoPath] = f.sha
          done++
          progress({ phase: 'write', done, total })
        }
        await git.stage({ add: addPaths, remove: last ? removes.filter((p) => tracked.has(p)) : [] })
        const parts = batches.length > 1 ? ' (part ' + (i + 1) + '/' + batches.length + ')' : ''
        const detail =
          changed + added + removed === 0
            ? 'settings updated'
            : [changed + ' changed', added + ' added', removed + ' removed'].join(', ')
        const message = 'Backup ' + stamp(now) + ' · ' + detail + ' · ' + device.label + parts
        lastCommit = await git.commit({ message, author: ctx.author || AUTHOR })
        writeFileAtomic(dirs.state, JSON.stringify(newState))
        progress({ phase: 'push' })
        await git.push()
        newState.lastPushed = lastCommit
        writeFileAtomic(dirs.state, JSON.stringify(newState))
      }
    } else {
      // nothing to commit but local is ahead of the remote: just push
      progress({ phase: 'push' })
      await git.push()
      newState.lastPushed = lastCommit
      writeFileAtomic(dirs.state, JSON.stringify(newState))
    }

    if (ctx.reportFile) {
      writeFileAtomic(
        ctx.reportFile,
        JSON.stringify(
          {
            at: now.toISOString(),
            commit: lastCommit,
            counts: { changed, added, removed },
            skipped: snap.skipped,
            warnings: snap.warnings
          },
          null,
          2
        )
      )
    }
    return {
      state: 'ok',
      noop: false,
      commit: lastCommit,
      counts: { changed, added, removed },
      skipped: snap.skipped,
      warnings: snap.warnings,
      pushed: true,
      adopted
    }
  } catch (err) {
    const be = toBackupError(err)
    // a rejected push after our own divergence check means someone pushed in between
    if (be.code === 'REJECTED') throw new BackupError('DIVERGED', FIXED_MESSAGES.DIVERGED)
    throw be
  }
}

module.exports = { runBackup, BackupError, keyFingerprint, BACKUP_JSON, MANIFEST_ENC, MANIFEST_PLAIN, README, AUTHOR }
