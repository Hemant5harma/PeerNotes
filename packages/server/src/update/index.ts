import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { execFile } from 'node:child_process'
import { pipeline } from 'node:stream/promises'
import { Readable } from 'node:stream'
import { request } from '../control.ts'
import { paths } from '../paths.ts'

const require = createRequire(import.meta.url)
export const INSTALLED_VERSION = (require('../../package.json') as { version: string }).version
export interface Artifact {
  platform: string
  file: string
  url: string
  size: number
  sha256: string
}
export interface Manifest {
  app?: string
  version: string
  channel: 'stable' | 'beta'
  artifacts: Artifact[]
}
const { verifyManifest, pickArtifact, isNewer, isFeedRollback, verifyFile } =
  require('@peernotes/core/lib/updates.js') as {
    verifyManifest(json: string, sig: string, keys: string[]): Manifest
    pickArtifact(manifest: Manifest, platform: string): Artifact | null
    isNewer(installed: string, candidate: string): boolean
    isFeedRollback(seen: unknown, feedVersion: string): boolean
    verifyFile(file: string, artifact: Artifact): Promise<boolean>
  }
const { RELEASE_PUBLIC_KEYS } = require('@peernotes/core/lib/release-keys.js') as { RELEASE_PUBLIC_KEYS: string[] }

export interface UpdateConfig {
  channel: 'stable' | 'beta'
  auto: boolean
  checks: boolean
  window: string
  feed: string
  root: string
  data: string
  backups: string
  state: string
}

export function windowMinutes(window: string): { start: number; length: number } {
  const m = /^(\d{2}):(\d{2})-(\d{2}):(\d{2})$/.exec(window)
  if (!m) throw new Error('invalid update window; use HH:MM-HH:MM')
  const [h1, m1, h2, m2] = m.slice(1).map(Number)
  if (h1 > 23 || h2 > 23 || m1 > 59 || m2 > 59) throw new Error('invalid update window')
  const start = h1 * 60 + m1
  const length = (h2 * 60 + m2 - start + 1440) % 1440
  if (!length) throw new Error('update window must have a nonzero length')
  return { start, length }
}

export function inQuietWindow(window: string, now: Date): boolean {
  const { start, length } = windowMinutes(window)
  return (now.getHours() * 60 + now.getMinutes() - start + 1440) % 1440 < length
}

export function loadUpdateConfig(env: NodeJS.ProcessEnv = process.env, data?: string): UpdateConfig {
  const channel = env.PEERNOTES_UPDATE_CHANNEL || 'stable'
  if (channel !== 'stable' && channel !== 'beta') throw new Error('invalid update channel')
  function flag(name: string): boolean {
    const value = env[name] || '1'
    if (value !== '0' && value !== '1') throw new Error(`invalid ${name}; use 1 or 0`)
    return value === '1'
  }
  const window = env.PEERNOTES_UPDATE_WINDOW || '03:00-05:00'
  windowMinutes(window)
  return {
    channel,
    window,
    auto: flag('PEERNOTES_AUTO_UPDATE'),
    checks: flag('PEERNOTES_UPDATE_CHECK'),
    feed: (env.PEERNOTES_UPDATE_FEED || 'https://github.com/Hemant5harma/PeerNotes/releases/download/feed').replace(
      /\/$/,
      ''
    ),
    root: path.resolve(env.PEERNOTES_INSTALL_ROOT || '/opt/peernotes'),
    data: path.resolve(data || env.PEERNOTES_DATA || '/var/lib/peernotes'),
    backups: path.resolve(env.PEERNOTES_BACKUP_DIR || '/var/lib/peernotes-backups'),
    state: path.resolve(env.PEERNOTES_UPDATE_STATE || '/var/lib/peernotes-update/state.json')
  }
}

export interface UpdateResult {
  version: string
  result: 'ok' | 'failed' | 'disk-full'
  at: string
}
export interface UpdateState {
  available?: string | null
  checkedAt?: string
  last?: UpdateResult
  failed?: string[]
  // Newest verified feed version per channel, to detect a replayed older feed.
  seen?: Partial<Record<'stable' | 'beta', string>>
}
type FeedHistory = NonNullable<UpdateState['seen']>
type CheckResult = { available: string | null; checkedAt: string }
const channels = ['stable', 'beta'] as const
const serviceUnit = 'peernotes-server.service'

function mergeFeedHistory(current: FeedHistory | undefined, observed: FeedHistory | undefined): FeedHistory {
  const seen = { ...current }
  for (const channel of channels) {
    const candidate = observed?.[channel]
    const previous = seen[channel]
    if (typeof candidate === 'string' && (!previous || isFeedRollback(candidate, previous))) seen[channel] = candidate
  }
  return seen
}

export interface UpdateOps {
  fs: typeof fs
  fetch: typeof globalThis.fetch
  exec(command: string, args: string[], cwd?: string): Promise<void>
  now(): Date
  sleep(ms: number): Promise<void>
  health(data: string): Promise<unknown>
  log(message: string): void
  systemdUnitPath(): string | null
}

export const defaultOps: UpdateOps = {
  fs,
  fetch: (...args) => globalThis.fetch(...args),
  exec: (command, args, cwd) =>
    new Promise((resolve, reject) => {
      // Do not include subprocess output: npm / service output may contain secrets.
      const env = path.isAbsolute(command)
        ? { ...process.env, PATH: `${path.dirname(command)}${path.delimiter}${process.env.PATH ?? ''}` }
        : process.env
      execFile(command, args, { cwd, env }, (error) =>
        error ? reject(new Error(`update subprocess failed: ${path.basename(command)}`)) : resolve()
      )
    }),
  now: () => new Date(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  health: (data) => request(paths(data).controlSock, 'status', 2000),
  log: (message) => console.log(`update: ${message}`),
  systemdUnitPath: () => (process.geteuid?.() === 0 ? `/etc/systemd/system/${serviceUnit}` : null)
}

export function healthy(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false
  const s = value as Record<string, unknown>
  return s.coreOpen === true && s.allSpacesLoaded === true
}

export function createUpdater(
  config: UpdateConfig,
  options: { ops?: Partial<UpdateOps>; keys?: string[]; version?: string; persistChecks?: boolean } = {}
) {
  const ops = { ...defaultOps, ...options.ops }
  const f = ops.fs
  const version = options.version ?? INSTALLED_VERSION
  const app = path.join(config.root, 'app')
  const prev = path.join(config.root, 'app.prev')
  const staged = path.join(config.root, 'app.new')
  const reportOnly = options.persistChecks === false
  // The service owns this file. The installer reads it and mirrors the newest
  // observations in its own state, which survives a data restore.
  const feedStateFile = path.join(config.data, 'update-feed-state.json')
  let cachedCheck: CheckResult | null = null

  function readState(file = config.state): UpdateState {
    try {
      return JSON.parse(f.readFileSync(file, 'utf8')) as UpdateState
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return {}
      throw new Error('cannot read update state; refusing to forget update history')
    }
  }
  function readServiceHistory(): FeedHistory | undefined {
    let fd: number
    try {
      fd = f.openSync(
        feedStateFile,
        f.constants.O_RDONLY | (f.constants.O_NOFOLLOW ?? 0) | (f.constants.O_NONBLOCK ?? 0)
      )
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined
      throw err
    }
    try {
      // This directory is writable by the service account. Accept only a small,
      // regular file and read it through the checked descriptor.
      if (!f.fstatSync(fd).isFile()) throw new Error('invalid service update history')
      const bytes = Buffer.alloc(4096)
      const count = f.readSync(fd, bytes, 0, bytes.length, null)
      if (count === bytes.length) throw new Error('invalid service update history')
      return (JSON.parse(bytes.toString('utf8', 0, count)) as UpdateState).seen
    } finally {
      f.closeSync(fd)
    }
  }
  function writeState(
    update: Partial<UpdateState> | ((state: UpdateState) => Partial<UpdateState> | null),
    file = config.state
  ): boolean {
    const directory = path.dirname(file)
    f.mkdirSync(directory, { recursive: true, mode: 0o750 })
    // A concurrent --check must not overwrite a newly recorded failure with
    // its earlier snapshot. Refuse overlapping writers and merge under lock.
    const privateDir = path.join(directory, file === config.state ? '.state-lock' : '.update-feed-lock')
    f.mkdirSync(privateDir, { mode: 0o700 })
    try {
      const state = readState(file)
      const patch = typeof update === 'function' ? update(state) : update
      if (!patch) return false
      const temp = path.join(privateDir, 'state.json')
      f.writeFileSync(temp, JSON.stringify({ ...state, ...patch }) + '\n', { mode: 0o640, flag: 'wx' })
      f.chmodSync(temp, 0o640)
      f.renameSync(temp, file)
      return true
    } finally {
      f.rmSync(path.join(privateDir, 'state.json'), { force: true })
      f.rmdirSync(privateDir)
    }
  }
  function record(candidate: string, result: UpdateResult['result']) {
    const failed = readState().failed ?? []
    if (result === 'failed' && !failed.includes(candidate)) failed.push(candidate)
    writeState({
      last: { version: candidate, result, at: ops.now().toISOString() },
      failed,
      ...(result !== 'disk-full' ? { available: null } : {})
    })
    ops.log(`${candidate}: ${result}`)
  }
  function staleFeed(seen: FeedHistory, candidate: string) {
    if (!isFeedRollback(seen[config.channel], candidate)) return false
    ops.log(`${config.channel} feed offers ${candidate}, older than one seen before; it looks stale or rolled back`)
    return true
  }
  function syncInstallerHistory(candidate?: string, checked?: CheckResult): boolean {
    let stale = false
    writeState((state) => {
      const seen = mergeFeedHistory(state.seen, readServiceHistory())
      stale = candidate !== undefined && staleFeed(seen, candidate)
      if (checked && candidate !== undefined && !stale)
        return { ...checked, seen: { ...seen, [config.channel]: candidate } }
      if (stale && state.available === candidate) return { available: null, seen }
      if (channels.some((channel) => seen[channel] !== state.seen?.[channel])) return { seen }
      return null
    })
    return stale
  }
  function canInstall() {
    return !f.existsSync('/.dockerenv') && f.existsSync(app)
  }

  async function get(url: string, signal?: AbortSignal) {
    const timeout = AbortSignal.timeout(30000)
    const response = await ops.fetch(url, {
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      headers: { 'User-Agent': `PeerNotes-server/${version}` },
      credentials: 'omit'
    })
    if (!response.ok) throw new Error('update download unavailable')
    return response
  }
  async function check(signal?: AbortSignal): Promise<Manifest | null> {
    try {
      const url = `${config.feed}/server-${config.channel}.json`
      const json = await (await get(url, signal)).text()
      const sig = await (await get(`${url}.sig`, signal)).text()
      const manifest = verifyManifest(json, sig.trim(), options.keys ?? RELEASE_PUBLIC_KEYS)
      if (manifest.app !== 'server') throw new Error('wrong app')
      if (config.channel === 'stable' && manifest.channel !== 'stable') throw new Error('wrong update channel')
      const state = readState()
      const failed = state.failed ?? []
      if (state.last?.result === 'failed') failed.push(state.last.version)
      const available = isNewer(version, manifest.version) && !failed.includes(manifest.version) ? manifest : null
      const checked = { available: available?.version ?? null, checkedAt: ops.now().toISOString() }
      const stale = reportOnly
        ? !writeState((feedState) => {
            const seen = mergeFeedHistory(state.seen, feedState.seen)
            if (staleFeed(seen, manifest.version)) return null
            return { seen: { ...seen, [config.channel]: manifest.version } }
          }, feedStateFile)
        : syncInstallerHistory(manifest.version, checked)
      if (stale) {
        if (reportOnly) cachedCheck = { ...checked, available: null }
        return null
      }
      if (reportOnly) cachedCheck = checked
      ops.log(available ? `${available.version} available` : 'no update available')
      return available
    } catch {
      ops.log('check failed (offline or unverified feed)')
      throw new Error('update check failed (offline or unverified feed)')
    }
  }

  function size(dir: string): number {
    const stat = f.lstatSync(dir)
    if (stat.isSymbolicLink()) return stat.size
    if (!stat.isDirectory()) return stat.size
    return stat.size + f.readdirSync(dir).reduce((sum, name) => sum + size(path.join(dir, name)), 0)
  }
  function backups() {
    if (!f.existsSync(config.backups)) return []
    return f
      .readdirSync(config.backups)
      .filter((name) => /^\d+\.\d+\.\d+(?:-beta\.\d+)?-\d{13}$/.test(name))
      .map((name) => path.join(config.backups, name))
      .filter((dir) => f.lstatSync(dir).isDirectory())
      .sort((a, b) => Number(b.slice(-13)) - Number(a.slice(-13)))
  }
  function prune() {
    for (const dir of backups().slice(2)) f.rmSync(dir, { recursive: true })
  }
  async function copy(from: string, to: string) {
    await ops.exec('cp', ['-a', '--', from, to])
  }
  async function backup(installed: string) {
    f.mkdirSync(config.backups, { recursive: true, mode: 0o700 })
    const target = path.join(config.backups, `${installed}-${ops.now().getTime()}`)
    if (f.existsSync(target)) throw new Error('backup already exists; retry later')
    // A partial copy is never a selectable backup.
    const partial = `${target}.partial`
    await copy(config.data, partial)
    f.renameSync(partial, target)
    return target
  }
  async function restore(from: string): Promise<string> {
    const aside = f.mkdtempSync(`${config.data}.update-`)
    const original = path.join(aside, 'data')
    f.renameSync(config.data, original)
    try {
      await copy(from, config.data)
    } catch (err) {
      // Leave any partial restored tree intact for investigation, and put the
      // original data back. The backup also remains untouched.
      if (f.existsSync(config.data)) f.renameSync(config.data, path.join(aside, 'partial'))
      f.renameSync(original, config.data)
      throw err
    }
    return aside
  }
  async function waitHealthy() {
    const deadline = ops.now().getTime() + 120000
    do {
      try {
        if (healthy(await ops.health(config.data))) return true
      } catch {
        /* service still starting */
      }
      await ops.sleep(1000)
    } while (ops.now().getTime() < deadline)
    return false
  }
  async function service(action: 'start' | 'stop') {
    await ops.exec('systemctl', [action, serviceUnit])
  }
  async function refreshServiceUnit(previousApp: string) {
    const unit = ops.systemdUnitPath()
    if (!unit) return
    try {
      if (!f.existsSync(unit) || !f.lstatSync(unit).isFile()) return
      const installed = f.readFileSync(unit, 'utf8')
      // Match install-server.sh's substitutions, retaining its selected Node path.
      const execStart = installed.match(
        /^ExecStart=\/[^\r\n]+\/node \/opt\/peernotes\/app\/packages\/server\/bin\/peernotes-server\.mjs run$/m
      )?.[0]
      if (!execStart) return
      const renderUnit = (dir: string) =>
        f
          .readFileSync(path.join(dir, 'packages/server/deploy', serviceUnit), 'utf8')
          .replace(/^ExecStart=.*$/m, () => execStart)
          .replace(/^WorkingDirectory=.*$/m, 'WorkingDirectory=/opt/peernotes/app')
      if (installed !== renderUnit(previousApp)) return
      const next = renderUnit(app)
      if (installed === next) return
      const temporaryDirectory = f.mkdtempSync(path.join(path.dirname(unit), '.peernotes-unit-'))
      try {
        const temp = path.join(temporaryDirectory, serviceUnit)
        f.writeFileSync(temp, next, { mode: 0o644, flag: 'wx' })
        f.chmodSync(temp, 0o644)
        f.renameSync(temp, unit)
        await ops.exec('systemctl', ['daemon-reload'])
      } finally {
        f.rmSync(temporaryDirectory, { recursive: true, force: true })
      }
    } catch {
      ops.log('could not refresh or reload the systemd service unit')
    }
  }
  function appVersion(dir: string) {
    const value = JSON.parse(f.readFileSync(path.join(dir, 'packages/server/package.json'), 'utf8')) as {
      version: string
    }
    // Also validate before using a version as a path component.
    isNewer(value.version, value.version)
    return value.version
  }
  function validatePaths() {
    const locations = [config.root, config.data, config.backups, path.dirname(config.state)]
    for (let i = 0; i < locations.length; i++) {
      for (let j = i + 1; j < locations.length; j++) {
        const relative = path.relative(locations[i], locations[j])
        const reverse = path.relative(locations[j], locations[i])
        if (
          !relative ||
          (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative)) ||
          (!reverse.startsWith(`..${path.sep}`) && reverse !== '..' && !path.isAbsolute(reverse))
        ) {
          throw new Error('install, data, backup and state directories must be separate')
        }
      }
    }
    for (const dir of [config.root, config.data, config.backups, app, prev, staged]) {
      if (f.existsSync(dir) && f.lstatSync(dir).isSymbolicLink())
        throw new Error('update directories must not be symlinks')
    }
  }

  // Hold an exclusive installer lock across downloads, swaps and recovery.
  async function locked<T>(fn: () => Promise<T>): Promise<T> {
    validatePaths()
    const lock = path.join(config.root, '.update-lock')
    f.mkdirSync(lock)
    try {
      return await fn()
    } finally {
      f.rmdirSync(lock)
    }
  }

  async function activate(source: string, candidate: string, restoreFrom?: string): Promise<'ok' | 'failed'> {
    const held = path.join(config.root, `app.held-${ops.now().getTime()}`)
    const older = path.join(config.root, `app.older-${ops.now().getTime()}`)
    if (f.existsSync(held) || f.existsSync(older)) throw new Error('app recovery directory already exists')
    let saved = ''
    let moved = false
    let activated = false
    let oldPrev = false
    let aside = ''
    ops.log(`stopping service before installing ${candidate}`)
    await service('stop')
    try {
      ops.log('backing up data')
      saved = await backup(appVersion(app))
      // A check may finish during staging, shutdown or the backup.
      if (syncInstallerHistory(restoreFrom ? undefined : candidate)) {
        await service('start')
        f.rmSync(saved, { recursive: true })
        return 'ok'
      }
      if (source !== prev && f.existsSync(prev)) {
        f.renameSync(prev, older)
        oldPrev = true
      }
      ops.log('switching app directories')
      f.renameSync(app, held)
      moved = true
      f.renameSync(source, app)
      activated = true
      if (restoreFrom) aside = await restore(restoreFrom)
      await service('start')
      ops.log('waiting for core and spaces to open (up to 120 seconds)')
      if (!(await waitHealthy())) throw new Error('update health check failed')
    } catch {
      // Stop MUST succeed before touching either app or data. On recovery
      // failure all held copies and backups are kept for manual recovery.
      try {
        record(candidate, 'failed')
      } catch {
        ops.log('could not record failed version; recovering app and data')
      }
      ops.log('recovering previous app and data')
      await service('stop')
      if (activated) f.renameSync(app, source)
      if (moved) f.renameSync(held, app)
      if (oldPrev) f.renameSync(older, prev)
      const recoveryAside = saved ? await restore(saved) : ''
      await service('start')
      const recovered = await waitHealthy()
      if (!recovered) throw new Error('rollback health check failed; recovery copies retained')
      if (recoveryAside) f.rmSync(recoveryAside, { recursive: true })
      if (aside) f.rmSync(aside, { recursive: true })
      // A failed attempt is not the app.prev pair. Its restored data is now
      // live; leave older successful backup pairs selectable for rollback.
      if (saved) f.rmSync(saved, { recursive: true })
      record(candidate, 'failed')
      return 'failed'
    }
    // Commit only after health passes; app.prev always has its matching backup.
    f.renameSync(held, prev)
    if (oldPrev) f.rmSync(older, { recursive: true })
    if (aside) f.rmSync(aside, { recursive: true })
    record(candidate, 'ok')
    await refreshServiceUnit(prev)
    prune()
    return 'ok'
  }

  async function apply(manifest: Manifest): Promise<string> {
    if (!canInstall()) {
      ops.log('report only: Docker or no installer layout')
      return 'available'
    }
    return locked(async () => {
      if (syncInstallerHistory(manifest.version)) return 'ok'
      const state = readState()
      if (
        state.failed?.includes(manifest.version) ||
        (state.last?.result === 'failed' && state.last.version === manifest.version)
      ) {
        ops.log(`${manifest.version} was previously marked failed; skipping`)
        return 'failed'
      }
      if (!isNewer(appVersion(app), manifest.version)) {
        writeState({ available: null })
        ops.log('update already installed or superseded')
        return 'ok'
      }
      const artifact = pickArtifact(manifest, 'server-tar')
      if (!artifact) throw new Error('server artifact missing')
      const temp = f.mkdtempSync(path.join(config.root, '.update-download-'))
      const file = path.join(temp, 'server.tar.gz')
      let ownStaged = false
      try {
        const response = await get(artifact.url)
        if (!response.body) throw new Error('empty update download')
        await pipeline(
          Readable.fromWeb(response.body as import('node:stream/web').ReadableStream),
          f.createWriteStream(file, { mode: 0o600 })
        )
        await verifyFile(file, artifact)
        if (f.existsSync(staged)) throw new Error('app.new exists; inspect the previous update first')
        f.mkdirSync(staged)
        ownStaged = true
        await ops.exec('tar', ['-xzf', file, '-C', staged])
        if (appVersion(staged) !== manifest.version) throw new Error('bundle version differs from manifest')
        const privateNode = path.join(config.root, 'node/bin/node')
        const node = f.existsSync(privateNode) ? privateNode : process.execPath
        const npm = f.existsSync(privateNode)
          ? path.join(config.root, 'node/lib/node_modules/npm/bin/npm-cli.js')
          : 'npm'
        if (npm === 'npm')
          await ops.exec(npm, ['ci', '--omit=dev', '-w', 'packages/server', '--include-workspace-root=false'], staged)
        else
          await ops.exec(
            node,
            [npm, 'ci', '--omit=dev', '-w', 'packages/server', '--include-workspace-root=false'],
            staged
          )
        if (syncInstallerHistory(manifest.version)) return 'ok'
        // Check the backup filesystem (which can differ from /opt or data).
        f.mkdirSync(config.backups, { recursive: true, mode: 0o700 })
        const disk = f.statfsSync(config.backups)
        if (disk.bavail * disk.bsize < Math.ceil(size(config.data) * 1.1)) {
          record(manifest.version, 'disk-full')
          return 'disk-full'
        }
        return await activate(staged, manifest.version)
      } finally {
        f.rmSync(temp, { recursive: true, force: true })
        // app.new is only a download or the rejected new app, never user data.
        if (ownStaged && f.existsSync(staged)) f.rmSync(staged, { recursive: true })
      }
    })
  }
  async function rollback(): Promise<string> {
    if (!canInstall()) {
      ops.log('report only: Docker or no installer layout')
      return 'available'
    }
    return locked(async () => {
      const latest = backups()[0]
      if (!latest || !f.existsSync(prev)) throw new Error('no previous app and backup available')
      const candidate = appVersion(prev)
      if (path.basename(latest).slice(0, -14) !== candidate)
        throw new Error('previous app and newest backup do not match')
      const disk = f.statfsSync(config.backups)
      if (disk.bavail * disk.bsize < Math.ceil(size(config.data) * 1.1 + size(latest))) {
        record(candidate, 'disk-full')
        return 'disk-full'
      }
      return activate(prev, candidate, latest)
    })
  }
  function statusState(): UpdateState {
    const state = readState()
    // Runtime checks cache availability in memory. Only the installer writes
    // its durable state, including the failed-version list.
    if (
      cachedCheck &&
      cachedCheck.checkedAt > (state.checkedAt ?? '') &&
      cachedCheck.checkedAt > (state.last?.at ?? '')
    ) {
      return { ...state, ...cachedCheck }
    }
    return state
  }
  return { check, apply, rollback, readState: statusState, canInstall }
}

export interface CheckScheduler {
  every(callback: () => void, ms: number): () => void
}
const scheduler: CheckScheduler = {
  every(callback, ms) {
    const timer = setInterval(callback, ms)
    timer.unref()
    return () => clearInterval(timer)
  }
}
// No installation path is reachable from the runtime scheduler. Checks cannot
// overlap, and shutdown waits for an in-flight check to finish.
export function startUpdateChecks(
  updater: Pick<ReturnType<typeof createUpdater>, 'check'>,
  enabled: boolean,
  timers = scheduler
) {
  let pending: Promise<unknown> | null = null
  let controller: AbortController | null = null
  let closed = false
  const tick = () => {
    if (closed || pending) return
    controller = new AbortController()
    pending = updater
      .check(controller.signal)
      .catch(() => {})
      .finally(() => {
        pending = null
        controller = null
      })
  }
  const cancel = enabled ? timers.every(tick, 86400000) : () => {}
  return async () => {
    closed = true
    cancel()
    controller?.abort()
    await pending
  }
}
