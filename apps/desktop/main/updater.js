const fs = require('fs')
const path = require('path')
const { verifyManifest, isNewer, isFeedRollback, pickArtifact, verifyFile } = require('@peernotes/core/lib/updates')
const { RELEASE_PUBLIC_KEYS } = require('@peernotes/core/lib/release-keys')

const FEED = 'https://github.com/Hemant5harma/PeerNotes/releases/download/feed/'
const PERIOD = 6 * 60 * 60 * 1000
const JITTER = 30 * 60 * 1000

function detectPlatform({
  platform = process.platform,
  arch = process.arch,
  env = process.env,
  resourcesPath = process.resourcesPath,
  execPath = process.execPath,
  exists = fs.existsSync,
  read = fs.readFileSync
} = {}) {
  if (arch !== 'x64') return null
  if (platform === 'win32') return 'win-x64-nsis'
  if (platform !== 'linux') return null
  if (env.APPIMAGE) return 'linux-x64-appimage'
  // This is the same identity file electron-updater 6.8.11 uses.
  try {
    const type = read(path.join(resourcesPath, 'package-type'), 'utf8').trim()
    if (type === 'deb' || type === 'pacman') return 'linux-x64-' + type
  } catch {
    /* Older installers do not ship package-type. Try the install path. */
  }
  if (/^\/usr\/lib\//.test(execPath)) {
    if (exists('/usr/bin/dpkg')) return 'linux-x64-deb'
    if (exists('/usr/bin/pacman')) return 'linux-x64-pacman'
  }
  return null
}

function createUpdater({
  app,
  autoUpdater,
  fetch = globalThis.fetch,
  keys = RELEASE_PUBLIC_KEYS,
  platform = detectPlatform(),
  packageSupport = { deb: true, pacman: true },
  prefs,
  save = () => {},
  changed = () => {},
  cleanQuit,
  now = Date.now,
  random = Math.random,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
  remove = (file) => fs.promises.rm(file, { force: true }),
  verify = verifyFile
}) {
  let state = { state: 'idle' }
  let artifact = null
  let release = null
  let checking = null
  let verification = null
  let timer = null
  let started = false
  let stopped = false
  let installing = false
  let installFailed = false
  autoUpdater.autoDownload = true
  autoUpdater.disableDifferentialDownload = true
  autoUpdater.autoInstallOnAppQuit = false
  // The signed feed selects prereleases. electron-updater must not filter them.
  autoUpdater.allowPrerelease = true
  autoUpdater.allowDowngrade = false
  // Its default logger prints provider URLs; keep update diagnostics data-free.
  autoUpdater.logger = null

  function status() {
    return {
      ...state,
      installedVersion: app.getVersion(),
      channel: prefs['updates.channel'] === 'beta' ? 'beta' : 'stable',
      autoCheck: prefs['updates.autoCheck'] !== false,
      lastCheck: typeof prefs['updates.lastCheck'] === 'number' ? prefs['updates.lastCheck'] : null
    }
  }
  function setState(next) {
    state = next
    changed(status())
  }
  function ready() {
    setState({ state: 'ready', version: release.version, notesUrl: release.notesUrl })
  }
  function fail(reason) {
    autoUpdater.autoInstallOnAppQuit = false
    if (reason === 'unverified' || reason === 'stale') console.warn('[updates] update-' + reason)
    setState({ state: 'failed', reason })
  }
  autoUpdater.on('error', () => {
    if (installing) {
      installFailed = true
      ready()
    } else fail('download')
  })
  autoUpdater.on('download-progress', ({ percent }) => {
    if (state.state === 'downloading' && Number.isFinite(percent)) {
      setState({ state: 'downloading', percent: Math.max(0, Math.min(100, percent)) })
    }
  })
  autoUpdater.on('update-downloaded', ({ downloadedFile }) => {
    // Do not enable the updater's synchronous quit handler while hashing.
    autoUpdater.autoInstallOnAppQuit = false
    verification = (async () => {
      try {
        if (!artifact || typeof downloadedFile !== 'string') throw new Error('Unverified')
        await verify(downloadedFile, artifact)
        autoUpdater.autoInstallOnAppQuit = true
        ready()
      } catch {
        if (typeof downloadedFile === 'string') {
          try {
            await remove(downloadedFile)
          } catch {
            /* Keep installation disabled if cache cleanup fails. */
          }
        }
        fail('unverified')
      }
    })()
  })

  async function runCheck() {
    const { channel } = status()
    autoUpdater.autoInstallOnAppQuit = false
    artifact = null
    verification = null
    setState({ state: 'checking' })
    prefs['updates.lastCheck'] = now()
    save()
    const controller = new AbortController()
    const timeout = setTimer(() => controller.abort(), 30000)
    let manifest
    try {
      const url = FEED + 'desktop-' + channel + '.json'
      const options = {
        headers: { 'User-Agent': 'PeerNotes/' + app.getVersion() },
        signal: controller.signal,
        credentials: 'omit'
      }
      const [json, sig] = await Promise.all(
        [url, url + '.sig'].map(async (endpoint) => {
          const response = await fetch(endpoint, options)
          if (!response.ok) throw new Error('Feed unavailable')
          return response.text()
        })
      )
      manifest = verifyManifest(json, sig.trim(), keys)
      if (manifest.app !== 'desktop' || (channel === 'stable' && manifest.channel !== 'stable')) {
        fail('unverified')
        return status()
      }
    } catch (err) {
      fail(err.code === 'UPDATE_UNVERIFIED' ? 'unverified' : 'network')
      return status()
    } finally {
      // If one request failed, also stop its still-pending companion request.
      controller.abort()
      clearTimer(timeout)
    }
    // Remember the newest verified feed per channel: leaving Beta legitimately lowers the version.
    const seenKey = channel === 'beta' ? 'updates.seenBeta' : 'updates.seenStable'
    if (isFeedRollback(prefs[seenKey], manifest.version)) {
      fail('stale')
      return status()
    }
    if (prefs[seenKey] !== manifest.version) {
      prefs[seenKey] = manifest.version
      save()
    }
    if (status().channel !== channel) {
      setState({ state: 'idle' })
      return status()
    }
    if (!isNewer(app.getVersion(), manifest.version)) {
      setState({ state: 'up-to-date' })
      return status()
    }
    const notesUrl =
      typeof manifest.notes === 'string' && /^https:\/\//.test(manifest.notes)
        ? manifest.notes
        : 'https://github.com/Hemant5harma/PeerNotes/releases'
    release = { version: manifest.version, notesUrl }
    artifact = pickArtifact(manifest, platform)
    const type = platform && platform.split('-').pop()
    if (!artifact || ((type === 'deb' || type === 'pacman') && !packageSupport[type])) {
      setState({ state: 'available', ...release, action: 'open-release-page' })
      return status()
    }
    try {
      autoUpdater.setFeedURL({ provider: 'generic', url: new URL('.', artifact.url).href, channel: 'latest' })
      setState({ state: 'downloading', percent: 0 })
      const result = await autoUpdater.checkForUpdates()
      if (!result) {
        fail('download')
        return status()
      }
      if (result.downloadPromise) await result.downloadPromise
      if (verification) await verification
      else if (state.state === 'downloading' && !result.downloadPromise) fail('download')
    } catch {
      fail('download')
    }
    return status()
  }
  function check({ automatic = false } = {}) {
    if (automatic && prefs['updates.autoCheck'] === false) return Promise.resolve(status())
    if (checking) return checking
    if (state.state === 'ready' || state.state === 'downloading') return Promise.resolve(status())
    checking = runCheck().finally(() => {
      checking = null
    })
    return checking
  }
  function schedule(delay) {
    timer = setTimer(async () => {
      timer = null
      await check({ automatic: true })
      if (!stopped) schedule(PERIOD + (random() * 2 - 1) * JITTER)
    }, delay)
    timer.unref?.()
  }
  function start() {
    if (started) return
    started = true
    stopped = false
    schedule(30000)
  }
  function stop() {
    stopped = true
    if (timer !== null) clearTimer(timer)
    timer = null
  }
  async function install(restart = true) {
    if (state.state !== 'ready' || installing) return status()
    installing = true
    installFailed = false
    try {
      await cleanQuit(() => {
        // Linux installers run synchronously; BaseUpdater only quits on reported
        // success. Its error event also covers cancelled Linux admin prompts.
        try {
          autoUpdater.quitAndInstall(!restart, restart)
        } catch {
          installFailed = true
        }
        if (installFailed) ready()
        return !installFailed
      })
    } finally {
      installing = false
    }
    return status()
  }
  return { status, check, install, start, stop }
}

module.exports = { createUpdater, detectPlatform }
