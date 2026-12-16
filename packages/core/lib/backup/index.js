'use strict'

// BackupManager: config + status in the Personal space, device lock,
// scheduling, and the backup.* RPC surface. Node/Electron only (never bundled into the
// Android worklet; core.js loads this module through a computed require).
//
// Secrets: the GitHub token is accepted per call (or via setToken) and kept in memory
// only; the desktop shell stores it with safeStorage. The backup key lives in the
// Personal space (key.js). Neither is ever logged, returned by status(), or put in errors.

const fs = require('fs')
const path = require('path')
const reader = require('../reader')
const { newId } = require('../ids')
const { PeerNotesError } = require('../errors')
const { runBackup, BackupError } = require('./runner')
const { BackupScheduler } = require('./scheduler')
const { ensureBackupKey, getBackupKey, personalSpaceId } = require('./key')
const { createGit } = require('./git')
const { checkRepoVisibility, createPrivateRepo, parseGithubUrl, hasEmbeddedCredentials } = require('./github')
const restoreMod = require('./restore')

const CONFIG_KEY = 'backup.config'
const STATUS_KEY = 'backup.status'
const MODES = ['encrypted', 'readable']
const AUTH_KINDS = ['token', 'ssh']
const NON_RETRYABLE = new Set(['AUTH', 'NOT_FOUND', 'REPO_PUBLIC', 'NO_KEY', 'TOOL_MISSING', 'TAKEN_OVER', 'DIVERGED'])
const ERROR_AFTER_FAILURES = 3

function invalid(msg) {
  return new PeerNotesError('INVALID_INPUT', msg)
}

function validateRepoUrl(url) {
  // eslint-disable-next-line no-control-regex -- Repository URLs must reject control characters.
  if (typeof url !== 'string' || url.length < 3 || url.length > 500 || /[\u0000-\u001f\u007f]/.test(url))
    throw invalid('repoUrl is invalid')
  // spaces are fine in a local folder (git gets it as one argument), never in an address
  const localPath = /^([a-zA-Z]:[\\/]|\/|\\\\)/.test(url)
  if (!localPath && /\s/.test(url)) throw invalid('repoUrl is invalid')
  if (hasEmbeddedCredentials(url)) throw invalid('repoUrl must not contain credentials')
  // git would read a leading dash as an option, not as an address.
  if (url.startsWith('-')) throw invalid('repoUrl is invalid')
  if (/^https?:\/\//i.test(url) && !/^https?:\/\/[^/]+\/.+/i.test(url)) throw invalid('repoUrl is invalid')
}

class BackupManager {
  constructor(core, opts = {}) {
    this.core = core
    this.opts = opts
    this.baseDir = opts.baseDir || path.join(core.storageDir, 'backup')
    this.token = null
    this.scheduler = null
    this.restores = new Map()
    this.runtime = { running: false, progress: null, failures: 0, error: null, state: null, lastCheckedAt: null }
    this._onEvent = null
    this._lastStatusWritten = null
    this._stopped = false
    this._removeAbandonedRestores()
  }

  // Restore clones can hold plain notes and names; one left by a crash or an unfinished preview
  // must not stay on disk. Only baseDir/restore-* directories are touched.
  _removeAbandonedRestores() {
    let entries
    try {
      entries = fs.readdirSync(this.baseDir, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries) {
      if (!e.isDirectory() || !e.name.startsWith('restore-')) continue
      try {
        fs.rmSync(path.join(this.baseDir, e.name), { recursive: true, force: true })
      } catch {
        // A failed removal leaves an abandoned restore clone on disk.
      }
    }
  }

  // ---- device identity (local to this install) ----
  device() {
    const file = path.join(this.baseDir, 'device.json')
    let d = null
    try {
      d = JSON.parse(fs.readFileSync(file, 'utf8'))
    } catch {
      // An unreadable device file is replaced, which can lose backup ownership.
    }
    if (!d || typeof d.id !== 'string') {
      d = { id: newId() }
      fs.mkdirSync(this.baseDir, { recursive: true })
      fs.writeFileSync(file, JSON.stringify(d))
    }
    return { id: d.id, label: this.core._defaultDeviceLabel() }
  }

  setToken(token) {
    this.token = typeof token === 'string' && token ? token : null
  }

  _auth(config, token) {
    if (config.authKind === 'token') {
      const t = token || this.token
      return t ? { kind: 'token', token: t } : { kind: 'token', token: null }
    }
    return { kind: 'ssh' }
  }

  _dirs(config) {
    const root = path.join(this.baseDir, config.repoId)
    return {
      root,
      work: path.join(root, 'work'),
      state: path.join(root, 'state.json'),
      report: path.join(root, 'report.json')
    }
  }

  // ---- config / status (Personal space settings) ----
  async _readSetting(key) {
    const sid = await personalSpaceId(this.core)
    if (!sid) return null
    const s = await reader.getSetting(this.core._getSpace(sid).view, key)
    return s ? s.value : null
  }

  async _writeSetting(key, value) {
    const sid = await personalSpaceId(this.core)
    if (!sid) throw new PeerNotesError('NOT_FOUND', 'Personal space not found')
    await this.core.settingPut({ spaceId: sid, key, value })
  }

  async getConfig() {
    const c = await this._readSetting(CONFIG_KEY)
    return c && typeof c === 'object' && c.repoId ? c : null
  }

  async _saveConfig(c) {
    await this._writeSetting(CONFIG_KEY, c)
  }

  async _writeStatus(patch) {
    const prev = (await this._readSetting(STATUS_KEY)) || {}
    const next = { ...prev, ...patch }
    const cmp = JSON.stringify({ ...next, lastAttemptAt: null })
    if (cmp === this._lastStatusWritten) return
    this._lastStatusWritten = cmp
    await this._writeSetting(STATUS_KEY, next)
  }

  // ---- public status (no secrets) ----
  async status() {
    const config = await this.getConfig()
    const shared = (await this._readSetting(STATUS_KEY)) || {}
    const device = this.device()
    if (!config || !config.enabled) {
      return { configured: !!config, enabled: false, state: 'off', running: false, isBackupDevice: false }
    }
    const isBackupDevice = config.backupDeviceId === device.id
    let state = shared.state || 'ok'
    if (!isBackupDevice) state = 'taken-over'
    else if (this.runtime.running) state = 'running'
    else if (config.paused) state = 'paused'
    else if (this.runtime.state && this.runtime.state !== 'ok') state = this.runtime.state
    return {
      configured: true,
      enabled: true,
      state,
      running: this.runtime.running,
      progress: this.runtime.running ? this.runtime.progress : null,
      paused: !!config.paused,
      isBackupDevice,
      backupDeviceLabel: config.backupDeviceLabel || null,
      lastSuccessAt: shared.lastSuccessAt || null,
      lastCommit: shared.lastCommit || null,
      filesSkipped: shared.filesSkipped || 0,
      error: isBackupDevice ? this.runtime.error || shared.error || null : null,
      nextRunAt: this.scheduler && this.scheduler.nextRunAt ? new Date(this.scheduler.nextRunAt).toISOString() : null,
      repoUrl: config.repoUrl,
      branch: config.branch,
      mode: config.mode,
      hideNames: !!config.hideNames,
      authKind: config.authKind,
      spaceIds: config.spaceIds,
      attachmentLimitMB: config.attachmentLimitMB,
      dailyAt: config.dailyAt
    }
  }

  _emitChanged() {
    this.status()
      .then((s) => {
        if (!this._stopped) this.core.emit('event', 'backup.changed', s)
      })
      .catch(() => {})
  }

  // ---- RPC: setup / test ----
  async setup(p) {
    const mode = p.mode || 'encrypted'
    const authKind = p.authKind || 'token'
    if (!MODES.includes(mode)) throw invalid('mode is invalid')
    if (!AUTH_KINDS.includes(authKind)) throw invalid('authKind is invalid')
    const hideNames = !!p.hideNames
    if (hideNames && mode !== 'encrypted') throw invalid('hideNames requires encrypted mode')
    const limit = p.attachmentLimitMB === undefined ? 50 : p.attachmentLimitMB
    if (!(limit >= 1 && limit <= 95)) throw invalid('attachmentLimitMB is invalid')
    const dailyAt = p.dailyAt === undefined ? '02:00' : p.dailyAt
    if (!/^([01]?\d|2[0-3]):[0-5]\d$/.test(dailyAt)) throw invalid('dailyAt is invalid')
    const branch = p.branch === undefined ? 'main' : p.branch
    if (!/^[A-Za-z0-9._\-/]{1,100}$/.test(branch) || branch.includes('..')) throw invalid('branch is invalid')
    if (authKind === 'token' && !(p.token || this.token)) throw invalid('token is required')
    if (p.token) this.setToken(p.token)
    const token = p.token || this.token

    let repoUrl = p.repoUrl
    if (p.createRepo) {
      if (authKind !== 'token') throw invalid('createRepo needs a token')
      const name = typeof p.createRepo === 'object' && p.createRepo.name ? p.createRepo.name : 'peernotes-backup'
      if (!/^[A-Za-z0-9._-]{1,100}$/.test(name)) throw invalid('repository name is invalid')
      repoUrl = await createPrivateRepo({ name, token, fetchImpl: this.opts.fetchImpl })
    }
    validateRepoUrl(repoUrl)

    const personalId = await personalSpaceId(this.core)
    if (!personalId) throw new PeerNotesError('NOT_FOUND', 'Personal space not found')
    const spaceIds = [...new Set([personalId, ...(p.spaceIds || [])])]
    const known = await this.core.listSpaces()
    for (const id of spaceIds) {
      const s = known.find((x) => x.spaceId === id)
      if (!s) throw new PeerNotesError('NOT_FOUND', 'Space not found')
      if (s.kind === 'shared' && s.role !== 'admin')
        throw new PeerNotesError('NOT_ADMIN', 'Only an admin can back up a shared space')
    }

    const test = await this.test({ repoUrl, authKind, token, branch })
    if (!test.ok) throw new PeerNotesError(test.code === 'AUTH' ? 'INVALID_INPUT' : 'INVALID_INPUT', test.message)
    if (test.visibility === 'public')
      throw new PeerNotesError(
        'INVALID_INPUT',
        'The repository is public. PeerNotes only backs up to private repositories.'
      )

    if (mode === 'encrypted') await ensureBackupKey(this.core)

    const device = this.device()
    const prev = await this.getConfig()
    const config = {
      enabled: true,
      paused: false,
      repoId: prev && prev.repoUrl === repoUrl ? prev.repoId : newId(),
      repoUrl,
      branch,
      authKind,
      mode,
      hideNames,
      spaceIds,
      attachmentLimitMB: limit,
      dailyAt,
      backupDeviceId: device.id,
      backupDeviceLabel: device.label,
      adopt: !!(test.hasBackup && !(prev && prev.repoUrl === repoUrl)),
      createdAt: prev ? prev.createdAt : new Date().toISOString()
    }
    await this._saveConfig(config)
    this.runtime.state = null
    this.runtime.error = null
    this.runtime.failures = 0
    await this._writeStatus({ state: 'ok', error: null, deviceLabel: device.label, deviceId: device.id })
    this.start()
    this._emitChanged()
    if (p.runNow) await this.now({})
    return this.status()
  }

  // Test connection: reachability, auth, visibility, whether the repo is empty / already a backup.
  async test(p) {
    const authKind = p.authKind || 'token'
    if (!AUTH_KINDS.includes(authKind)) throw invalid('authKind is invalid')
    validateRepoUrl(p.repoUrl)
    if (p.token) this.setToken(p.token)
    const auth = authKind === 'token' ? { kind: 'token', token: p.token || this.token } : { kind: 'ssh' }
    if (authKind === 'token' && !auth.token) throw invalid('token is required')
    const fail = (e) => ({
      ok: false,
      code: e.code || 'UNKNOWN',
      message: e.code && e.message ? e.message : 'Connection test failed.'
    })

    let visibility = 'unknown'
    if (parseGithubUrl(p.repoUrl)) {
      try {
        visibility = await checkRepoVisibility({
          url: p.repoUrl,
          token: auth.token || null,
          fetchImpl: this.opts.fetchImpl
        })
      } catch (e) {
        return fail(e)
      }
    }
    if (visibility === 'public') return { ok: true, visibility, empty: false, hasBackup: false }
    const tmp = path.join(this.baseDir, 'tmp-' + newId())
    try {
      const git = (this.opts.gitFactory || createGit)({
        dir: tmp,
        url: p.repoUrl,
        branch: p.branch || 'main',
        auth,
        gitBin: this.opts.gitBin
      })
      if (git.available && !(await git.available()))
        return { ok: false, code: 'TOOL_MISSING', message: 'Git is not installed or not on PATH.' }
      await git.init()
      const head = await git.remoteHead()
      let hasBackup = false
      if (head) {
        await git.fetch()
        hasBackup = !!(await git.readFileAt(head, '.peernotes/backup.json'))
      }
      return { ok: true, visibility, empty: !head, hasBackup }
    } catch (e) {
      return fail(e)
    } finally {
      try {
        fs.rmSync(tmp, { recursive: true, force: true })
      } catch {
        // A failed removal leaves the probe clone on disk.
      }
    }
  }

  // ---- running ----
  start() {
    if (this.scheduler) return
    this._stopped = false
    this.scheduler = new BackupScheduler({
      run: (o) => this._runOnce(o),
      debounceMs: this.opts.debounceMs,
      retryDelaysMs: this.opts.retryDelaysMs,
      now: this.opts.now
    })
    this.getConfig()
      .then((c) => {
        if (this.scheduler && c && c.dailyAt) this.scheduler.dailyAt = c.dailyAt
        if (this.scheduler && c && c.paused) this.scheduler.pause()
      })
      .catch(() => {})
    this.scheduler.start()
    this._onEvent = (name) => {
      if (name === 'space.changed' && this.scheduler) this.scheduler.notifyChange()
    }
    this.core.on('event', this._onEvent)
  }

  async stop() {
    this._stopped = true
    if (this._onEvent) {
      this.core.removeListener('event', this._onEvent)
      this._onEvent = null
    }
    if (this.scheduler) {
      const running = this.scheduler._running
      this.scheduler.stop()
      this.scheduler = null
      if (running) {
        try {
          await running
        } catch {
          // The scheduler is already stopped even if its final run rejects.
        }
      }
    }
  }

  // Called by the core after open on desktop platforms.
  async autostart() {
    const config = await this.getConfig()
    if (config && config.enabled && config.backupDeviceId === this.device().id) this.start()
  }

  async _runOnce() {
    const config = await this.getConfig()
    const device = this.device()
    if (!config || !config.enabled) return { ok: true, skipped: 'off' }
    if (config.backupDeviceId !== device.id) {
      this.runtime.state = 'taken-over'
      if (this.scheduler) this.scheduler.stop() // another device owns this repo now
      this._emitChanged()
      return { ok: false, retryable: false, code: 'TAKEN_OVER' }
    }
    this.runtime.running = true
    this.runtime.progress = null
    this._emitChanged()
    try {
      const key = config.mode === 'encrypted' ? await getBackupKey(this.core) : null
      const dirs = this._dirs(config)
      const res = await runBackup({
        core: this.core,
        config,
        key,
        auth: this._auth(config),
        device,
        dirs: { work: dirs.work, state: dirs.state },
        reportFile: dirs.report,
        fetchImpl: this.opts.fetchImpl,
        gitFactory: this.opts.gitFactory,
        gitBin: this.opts.gitBin,
        now: this.opts.now,
        maxBatchBytes: this.opts.maxBatchBytes,
        appVersion: this.opts.appVersion,
        onProgress: (p) => {
          this.runtime.progress = p
        }
      })
      this.runtime.failures = 0
      this.runtime.error = null
      this.runtime.state = 'ok'
      this.runtime.lastCheckedAt = new Date().toISOString()
      if (config.adopt && res.pushed) {
        await this._saveConfig({ ...config, adopt: false })
      }
      if (!res.noop) {
        await this._writeStatus({
          state: 'ok',
          lastSuccessAt: new Date().toISOString(),
          lastCommit: res.commit,
          deviceLabel: device.label,
          deviceId: device.id,
          filesSkipped: res.skipped.length,
          error: null
        })
      } else {
        await this._writeStatus({ state: 'ok', error: null, filesSkipped: res.skipped.length })
      }
      return { ok: true, result: res }
    } catch (err) {
      const be = err instanceof BackupError ? err : new BackupError('INTERNAL', 'Backup failed unexpectedly.')
      this.core.log('warn', 'backup-failed', { code: be.code })
      this.runtime.failures++
      const retryable = !NON_RETRYABLE.has(be.code)
      const hard = !retryable || this.runtime.failures >= ERROR_AFTER_FAILURES
      const state = be.code === 'TAKEN_OVER' ? 'taken-over' : be.code === 'DIVERGED' ? 'diverged' : 'error'
      this.runtime.error = { code: be.code, message: be.message }
      if (hard) {
        this.runtime.state = state
        try {
          await this._writeStatus({ state, error: this.runtime.error, deviceLabel: device.label, deviceId: device.id })
        } catch {
          // The runtime retains the error, but the persisted status may stay stale.
        }
      }
      return { ok: false, retryable, code: be.code }
    } finally {
      this.runtime.running = false
      this.runtime.progress = null
      this._emitChanged()
    }
  }

  async now(p) {
    const config = await this.getConfig()
    if (!config || !config.enabled) throw new PeerNotesError('NOT_READY', 'Git backup is not set up')
    if (p && p.token) this.setToken(p.token)
    if (!this.scheduler) this.start()
    if (config.paused) await this._saveConfig({ ...config, paused: false })
    this.scheduler.resume()
    this.runtime.failures = 0
    const res = await this.scheduler.runNow({ manual: true })
    const s = await this.status()
    return {
      ...s,
      ok: res.ok !== false,
      ...(res.result ? { commit: res.result.commit, counts: res.result.counts, noop: res.result.noop } : {})
    }
  }

  async pause(p) {
    const paused = !p || p.paused === undefined ? true : !!p.paused
    const config = await this.getConfig()
    if (!config || !config.enabled) throw new PeerNotesError('NOT_READY', 'Git backup is not set up')
    await this._saveConfig({ ...config, paused })
    if (this.scheduler) {
      if (paused) this.scheduler.pause()
      else this.scheduler.resume()
    }
    await this._writeStatus({ state: paused ? 'paused' : 'ok' })
    this._emitChanged()
    return this.status()
  }

  async disable(p) {
    const config = await this.getConfig()
    await this.stop()
    if (config) {
      await this._saveConfig({ ...config, enabled: false })
      await this._writeStatus({ state: 'off', error: null })
      if (p && p.deleteLocal) {
        try {
          fs.rmSync(path.join(this.baseDir, config.repoId), { recursive: true, force: true })
        } catch {
          // The requested local backup deletion may be incomplete.
        }
      }
    }
    this.runtime.state = null
    this.runtime.error = null
    this._emitChanged()
    return this.status()
  }

  async takeOver(p) {
    const config = await this.getConfig()
    if (!config || !config.enabled) throw new PeerNotesError('NOT_READY', 'Git backup is not set up')
    if (p && p.token) this.setToken(p.token)
    if (config.authKind === 'token' && !this.token) throw invalid('token is required')
    if (config.mode === 'encrypted' && !(await getBackupKey(this.core)))
      throw new PeerNotesError('NOT_READY', 'The backup key is missing on this device')
    // let any in-flight run finish (and stop timers) before the config / working copy changes
    await this.stop()
    const device = this.device()
    const next = { ...config, backupDeviceId: device.id, backupDeviceLabel: device.label, adopt: true, paused: false }
    if (p && p.newBranch) {
      const d = new Date()
      next.branch =
        'peernotes-' +
        d.getFullYear() +
        String(d.getMonth() + 1).padStart(2, '0') +
        String(d.getDate()).padStart(2, '0')
      next.adopt = false
      try {
        fs.rmSync(path.join(this.baseDir, config.repoId), { recursive: true, force: true })
      } catch {
        // A failed removal can leave the previous backup worktree in place.
      }
    }
    await this._saveConfig(next)
    this.runtime.state = null
    this.runtime.error = null
    this.runtime.failures = 0
    await this._writeStatus({ state: 'ok', error: null, deviceLabel: device.label, deviceId: device.id })
    this.start()
    return this.now({})
  }

  async report() {
    const config = await this.getConfig()
    if (!config) return { report: null }
    try {
      return { report: JSON.parse(fs.readFileSync(this._dirs(config).report, 'utf8')) }
    } catch {
      return { report: null }
    }
  }

  // ---- restore (GB5) ----
  // A restore token is used for this clone only (restore.js reads p.token); it never
  // replaces the scheduled-backup token. The stored token only goes to GitHub over https.
  async restorePreview(p) {
    validateRepoUrl(p.repoUrl)
    if (
      (p.authKind || 'token') === 'token' &&
      !p.token &&
      !(/^https:\/\//i.test(p.repoUrl) && parseGithubUrl(p.repoUrl))
    )
      throw invalid('The saved token works only with https://github.com repositories. Paste a token for this one.')
    return restoreMod.preview(this, p)
  }

  async restore(p) {
    return restoreMod.restore(this, p)
  }
}

module.exports = { BackupManager, CONFIG_KEY, STATUS_KEY }
