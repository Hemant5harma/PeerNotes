const path = require('path')
const fs = require('fs')
const { execFile } = require('child_process')
const { pathToFileURL } = require('url')
const {
  app,
  BrowserWindow,
  Menu,
  dialog,
  clipboard,
  globalShortcut,
  ipcMain,
  protocol,
  safeStorage,
  session,
  Tray,
  nativeImage,
  nativeTheme,
  powerMonitor,
  shell
} = require('electron')
const { startMcpServer } = require('./mcp')
const { retryOnAddrInUse } = require('./mcp-retry')
const { CLIENTS, createClients, cleanClients } = require('./mcp-clients')
const { isChoice, createApprovalBroker } = require('./mcp-approval')
const { writeExport } = require('./export-utils')
const { createNoteFile, validNoteFile } = require('./note-file')
const { settingsAfterErase } = require('./erase')
const { createAiWriting } = require('./ai-writing')
const spell = require('./spellcheck-utils')
const { allowPermission } = require('./permissions')

// Fallback scheme for the bundled Linux spelling dictionaries (see
// setupSpellDictionaries). Must be registered before app is ready.
const DICT_SCHEME = 'peernotes-dict'
protocol.registerSchemesAsPrivileged([
  { scheme: DICT_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } }
])

// 1. --profile=<name>: separate userData dir (and therefore a separate
// single-instance lock) so two instances can run on one PC for testing.
// Must run before app.whenReady() and before requestSingleInstanceLock().
const profileArg = process.argv.find((a) => a.startsWith('--profile='))
if (profileArg !== undefined) {
  const profileName = profileArg.slice('--profile='.length)
  if (/^[a-z0-9-]{1,20}$/.test(profileName)) {
    app.setPath('userData', app.getPath('userData') + '-' + profileName)
  }
}

// --hidden starts without a window (autostart / second instance that
// should keep syncing in the tray only).
const HIDDEN = process.argv.includes('--hidden')
// --quick-note opens the quick-capture window (global shortcut on
// Linux/Wayland goes through this CLI rather than Electron globalShortcut).
const QUICK_NOTE = process.argv.includes('--quick-note')
const PAUSE_SYNC_MS = 60 * 60 * 1000 // "Pause sync 1 h"

// 2. single instance lock per profile.
if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  main()
}

function main() {
  let win = null
  const noteFile = createNoteFile({ app, clipboard, dialog, shell })
  let winLoaded = false
  let pendingQuickNote = false
  // peernotes:// links received before the renderer finished loading (cold start).
  let pendingUrls = []
  let quitting = false
  let core = null // v2 SpacesCore
  let dispatcher = null // v2 dispatcher
  let coreError = null
  let opening = null
  let coreModule = null
  let flushWaiter = null
  let osEnding = false // the OS is shutting down or logging off: never ask, never wait long
  let quitPrompt = null // AbortController of the open "not saved" question
  let mcp = null
  let tray = null
  let pauseTimer = null
  let syncStatusLabel = 'Searching…'
  let traySyncTimer = null
  let settings = loadSettings()
  let assistants
  const aiWriting = createAiWriting({
    getSettings: () => settings,
    saveSettings,
    safeStorage,
    openExternal: (url) => shell.openExternal(url),
    readWritingPage: async (target) => require('./mcp-lib.cjs').readWritingPage(dispatcher, target)
  })
  let updater = null

  function getUpdater() {
    if (updater !== null) return updater
    const { createUpdater, detectPlatform } = require('./updater')
    const electronUpdater = require('electron-updater')
    const platform = detectPlatform()
    // Select the matching installer even on old packages without package-type.
    const Installer =
      platform === 'linux-x64-deb'
        ? electronUpdater.DebUpdater
        : platform === 'linux-x64-pacman'
          ? electronUpdater.PacmanUpdater
          : null
    updater = createUpdater({
      app,
      platform,
      autoUpdater: Installer ? new Installer() : electronUpdater.autoUpdater,
      packageSupport: { deb: !!electronUpdater.DebUpdater, pacman: !!electronUpdater.PacmanUpdater },
      prefs: settings.prefs,
      save: saveSettings,
      changed: (state) => emitEvent('app.update.changed', state),
      cleanQuit: (install) => quitApp(install)
    })
    return updater
  }

  function settingsPath() {
    return path.join(app.getPath('userData'), 'settings.json')
  }

  function loadSettings() {
    try {
      const raw = fs.readFileSync(settingsPath(), 'utf8')
      const parsed = JSON.parse(raw)
      if (parsed && typeof parsed === 'object') {
        return {
          startAtLogin: !!parsed.startAtLogin,
          backgroundSync: parsed.backgroundSync !== false,
          // Legacy credentials and blanket permissions are never inherited.
          aiAccess: parsed.aiAccess === true && !!parsed.mcpClients,
          aiWriting: parsed.aiWriting,
          mcpClients: cleanClients(parsed.mcpClients),
          prefs: cleanPrefs(parsed.prefs)
        }
      }
    } catch {
      // Unreadable settings fall back to defaults.
    }
    return {
      startAtLogin: false,
      backgroundSync: true,
      aiAccess: false,
      mcpClients: {},
      prefs: {}
    }
  }

  // UI preferences (Settings dialog): { 'appearance.theme': 'dark', ... }.
  // Only primitive values under dotted keys are kept; the renderer validates
  // them against the shared schema and ignores keys it does not know.
  function cleanPrefs(raw) {
    const out = {}
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return out
    for (const [key, value] of Object.entries(raw)) {
      if (Object.keys(out).length >= 64) break
      if (isPrefKey(key) && isPrefValue(value, key)) out[key] = value
    }
    return out
  }

  function isPrefKey(key) {
    return typeof key === 'string' && /^[a-z]+\.[A-Za-z]+$/.test(key)
  }

  function isPrefValue(value, key) {
    if (key === 'appearance.theme' && typeof value === 'string' && value.startsWith('custom:')) {
      return /^custom:[a-f0-9]{32}:[a-fA-F0-9]{48}:(serif|sans|mono):[^\r\n]{1,36}$/.test(value)
    }
    return (
      typeof value === 'boolean' ||
      (typeof value === 'number' && Number.isFinite(value)) ||
      (typeof value === 'string' && value.length <= 64)
    )
  }

  // Theme -> native theme + window background, so the next launch (and a
  // window shown before the renderer paints) has no white flash. Colours come
  // from packages/shared/src/palette.ts; they are concrete here because the
  // native window cannot read CSS custom properties before the renderer loads.
  const THEME_BACKGROUNDS = {
    default: { light: '#FCFCFD', dark: '#15191F' },
    clay: { light: '#FAF9F5', dark: '#262624' },
    paper: { light: '#FAF5E9', dark: '#221D14' },
    nord: { light: '#ECEFF4', dark: '#2E3440' },
    catppuccin: { light: '#EFF1F5', dark: '#1E1E2E' },
    rosepine: { light: '#FFFAF3', dark: '#191724' },
    gruvbox: { light: '#FBF1C7', dark: '#282828' },
    solarized: { light: '#FDF6E3', dark: '#002B36' },
    tokyonight: { light: '#E1E2E7', dark: '#1A1B26' },
    dracula: { dark: '#282A36' },
    github: { light: '#FFFFFF', dark: '#0D1117' },
    oled: { dark: '#000000' },
    harbour: { dark: '#162526' },
    dusk: { dark: '#231F2B' },
    'high-contrast': { light: '#FFFFFF', dark: '#000000' }
  }

  const THEME_FAMILIES = Object.keys(THEME_BACKGROUNDS)
  const THEME_MODES = ['system', 'light', 'dark']

  function isThemeFamily(value) {
    return typeof value === 'string' && THEME_FAMILIES.includes(value)
  }

  function isThemeMode(value) {
    return typeof value === 'string' && THEME_MODES.includes(value)
  }

  function themeFamilyAndMode() {
    const theme = settings.prefs['appearance.theme']
    const mode = settings.prefs['appearance.mode']
    return { family: isThemeFamily(theme) ? theme : 'default', mode: isThemeMode(mode) ? mode : 'system' }
  }

  function resolveFamilyVariant(family, mode) {
    const familyBg = THEME_BACKGROUNDS[family]
    if (!familyBg) return 'light'
    if (mode !== 'system') return familyBg[mode] ? mode : familyBg.dark ? 'dark' : 'light'
    return nativeTheme.shouldUseDarkColors
      ? familyBg.dark
        ? 'dark'
        : familyBg.light
          ? 'light'
          : 'dark'
      : familyBg.light
        ? 'light'
        : familyBg.dark
          ? 'dark'
          : 'light'
  }

  function themeBackground() {
    const { family, mode } = themeFamilyAndMode()
    const variant = resolveFamilyVariant(family, mode)
    const theme = settings.prefs['appearance.theme']
    if (typeof theme === 'string' && theme.startsWith('custom:') && isPrefValue(theme, 'appearance.theme')) {
      const start = variant === 'dark' ? 24 : 0
      return '#' + theme.split(':')[2].slice(start, start + 6)
    }
    const familyBg = THEME_BACKGROUNDS[family]
    return (familyBg && familyBg[variant]) || (variant === 'dark' ? '#000000' : '#FFFFFF')
  }

  function linuxWindowIcon() {
    return app.isPackaged
      ? path.join(process.resourcesPath, 'icon.png')
      : path.join(__dirname, '..', 'build', 'icon.png')
  }

  function applyThemePref() {
    const { mode } = themeFamilyAndMode()
    nativeTheme.themeSource = mode === 'light' ? 'light' : mode === 'dark' ? 'dark' : 'system'
    if (win !== null && !win.isDestroyed()) win.setBackgroundColor(themeBackground())
  }

  function saveSettings(required = false) {
    try {
      fs.writeFileSync(settingsPath(), JSON.stringify(settings, null, 2), 'utf8')
    } catch (error) {
      if (required === true) throw error
      // settings are non-critical
    }
  }

  function applyLoginItemSetting() {
    if (!app.isPackaged) return
    try {
      app.setLoginItemSettings({
        openAtLogin: settings.startAtLogin,
        args: ['--hidden']
      })
    } catch {
      // non-fatal (e.g. portable install)
    }
  }

  const mcpApprovals = createApprovalBroker({
    canAsk: () => win !== null && !win.isDestroyed(),
    ask: (request) => {
      if (win === null || win.isDestroyed()) throw new Error('No window')
      // Like a device-link request: bring the window up even from the tray.
      if (win.isMinimized()) win.restore()
      win.show()
      win.focus()
      win.flashFrame(true)
      emitEvent('mcp.approval', request)
    },
    ended: (requestId) => emitEvent('mcp.approval.ended', { requestId })
  })

  // Starts and stops are serialized: a start waits for the previous server to
  // release its port, and retries EADDRINUSE with backoff.
  let mcpChain = Promise.resolve()
  let mcpWanted = false
  // The final error after retries gave up, shown in Settings while MCP is on.
  let mcpLastError = null

  // startMcpServer reports listen failures through server.state, not by
  // throwing, so wait for it to settle and turn "in use" into EADDRINUSE.
  async function startMcpOnce() {
    const server = startMcpServer(dispatcher, {
      enabled: true,
      connections: () => (settings.aiAccess && !quitting && !restartingAfterErase ? assistants.connections() : []),
      connected: assistants.connected,
      onSaved: (client) => emitEvent('mcp.saved', { client }),
      approveWrite: mcpApprovals.approve
    })
    if (server === null) return
    mcp = server
    // Bounded wait: a server that never settles must not block later toggles.
    const deadline = Date.now() + 10000
    while (!server.state.running && server.state.error === null && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
    if (!server.state.running && server.state.error === null) {
      server.close()
      if (mcp === server) mcp = null
      throw Object.assign(new Error('MCP server did not start in time'), { code: 'EMCP' })
    }
    if (server.state.error !== null) {
      server.close()
      if (mcp === server) mcp = null
      throw Object.assign(new Error(server.state.error), {
        code: /already in use/.test(server.state.error) ? 'EADDRINUSE' : 'EMCP'
      })
    }
  }

  function startMcpWithRetry() {
    mcpLastError = null
    return retryOnAddrInUse(async () => {
      if (!mcpWanted) return
      await startMcpOnce()
    }).catch((err) => {
      // MCP is optional; never block the app. Keep the reason for Settings.
      mcpLastError = err && err.message ? err.message : String(err)
    })
  }

  function applyMcpSetting() {
    const want = settings.aiAccess && dispatcher !== null
    if (want && !mcpWanted) {
      mcpWanted = true
      mcpChain = mcpChain.then(startMcpWithRetry)
    } else if (!want && mcpWanted) {
      mcpWanted = false
      mcpApprovals.denyAll()
      mcpChain = mcpChain
        .then(() => {
          const old = mcp
          mcp = null
          if (old === null) return undefined
          old.close()
          // close() is not awaitable; give the port a moment to be released
          return new Promise((resolve) => setTimeout(resolve, 150))
        })
        .catch(() => {})
    }
  }

  // Raw keys never go to the renderer.
  async function mcpInfo() {
    const res = dispatcher !== null ? await dispatcher.handle('spaces.list', {}) : { ok: false }
    const names = new Map(res.ok ? res.result.map((s) => [s.spaceId, s.name]) : [])
    const running = mcp !== null && mcp.state.running === true
    return {
      enabled: settings.aiAccess === true,
      running,
      error: mcp !== null ? mcp.state.error : settings.aiAccess === true ? mcpLastError : null,
      url: running ? mcp.url : null,
      clients: assistants.info(),
      helper: path.join(__dirname, 'assistants', 'peernotes-mcp.cjs'),
      activity:
        mcp !== null
          ? mcp.activityList(30).map((a) => ({
              id: a.id,
              tool: a.tool,
              ok: a.ok,
              client: a.client,
              spaceName: a.spaceId ? names.get(a.spaceId) || '' : '',
              description: a.description,
              at: a.at
            }))
          : []
    }
  }

  function timeout(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms))
  }

  function emitEvent(name, data) {
    if (win !== null && !win.isDestroyed()) win.webContents.send('peernotes:event', { name, data })
  }

  function backendErrorMessage() {
    return coreError !== null && coreError.message ? String(coreError.message) : 'Backend failed to open'
  }

  function notifyBackendError() {
    if (winLoaded) emitEvent('backend.error', { code: 'INTERNAL', message: backendErrorMessage() })
  }

  // 3. create + open the core. Never throws: failures are kept in coreError.
  async function openCore() {
    // core.opened precedes Personal-space setup, migration and the dispatcher.
    // Concurrent renderer calls must wait for the entire startup operation.
    if (opening !== null) return opening
    if (dispatcher !== null && core !== null && core.opened === true) return true
    opening = runOpen()
    try {
      return await opening
    } finally {
      opening = null
    }
  }

  async function runOpen() {
    try {
      if (coreModule === null) coreModule = require('@peernotes/core')
      coreError = null

      // Open the engine and ensure the Personal space before any data request.
      core = new coreModule.SpacesCore({
        storageDir: path.join(app.getPath('userData'), 'spaces'),
        platform: 'windows',
        appVersion: app.getVersion(),
        // OS keystore (DPAPI / Keychain / libsecret) protects the identity seed on disk.
        // safeStorage only works after app 'ready'; availability is checked at each use.
        secretsCodec: {
          isAvailable: () => {
            try {
              return app.isReady() && safeStorage.isEncryptionAvailable()
            } catch {
              return false
            }
          },
          encrypt: (buf) => safeStorage.encryptString(Buffer.from(buf).toString('latin1')),
          decrypt: (buf) => Buffer.from(safeStorage.decryptString(Buffer.from(buf)), 'latin1')
        }
      })
      core.on('event', (name, data) => {
        // A device is waiting for approval: the prompt lives in the window, so
        // bring it up even when it was minimized or closed to the tray.
        if (name === 'link.request' && win !== null && !win.isDestroyed()) {
          if (win.isMinimized()) win.restore()
          win.show()
          win.focus()
          win.flashFrame(true)
        }
        // Log out of this device / remote erase: the engine deleted its data and
        // closed. Clear what the main process keeps for the account, then restart
        // into onboarding with a fresh engine.
        if (name === 'account.erased') {
          void restartAfterErase()
          return
        }
        emitEvent(name, data)
      })
      await core.open()
      // Git backup: hand the stored token (safeStorage) to the engine, in memory only.
      applyStoredBackupToken()
      await core.ensurePersonalSpace({ seed: true })
      void refreshTraySync()

      dispatcher = coreModule.createDispatcher(() => (core !== null && core.opened === true ? core : null))
      applyMcpSetting()

      return true
    } catch (err) {
      if (core !== null) {
        await Promise.race([
          Promise.resolve()
            .then(() => core.close())
            .catch(() => {}),
          new Promise((resolve) => setTimeout(resolve, 5000))
        ])
      }
      core = null
      dispatcher = null
      coreError = err
      notifyBackendError()
      return false
    }
  }

  function syncLabelFor(state) {
    const labels = {
      'up-to-date': 'Synced',
      syncing: 'Syncing…',
      offline: 'Offline',
      paused: 'Paused',
      searching: 'Searching…',
      'no-peers': 'Waiting for devices',
      solo: 'Only on this device',
      'update-required': 'Update required',
      error: 'Sync error'
    }
    return labels[state] || state
  }

  // ---- Spell checking ----
  // Words the person chose "Ignore" for. Electron has no session-only ignore
  // API, so an ignored word goes into the spell checker's custom dictionary and
  // is taken out again on quit unless it was added deliberately afterwards. A
  // crash before quit can leave an ignored word in the dictionary; accepted.
  const ignoredWords = new Set()
  let dictMode = 'none' // 'none' | 'file' | 'protocol' (Linux bundled dictionaries only)

  function dictionaryDir() {
    return app.isPackaged
      ? path.join(process.resourcesPath, 'dictionaries')
      : path.join(__dirname, '..', 'resources', 'dictionaries')
  }

  function setDictionaryUrl(mode) {
    const base = mode === 'file' ? pathToFileURL(dictionaryDir()).href + '/' : DICT_SCHEME + '://dictionaries/'
    session.defaultSession.setSpellCheckerDictionaryDownloadURL(base)
    dictMode = mode
  }

  // Electron's spell checker (hunspell) downloads each .bdic dictionary from a
  // Google server the first time a language is used. PeerNotes must never
  // fetch dictionaries from the network at runtime, so on Linux the download
  // base URL points at the dictionaries bundled with the app
  // (extraResources, fetched at build time by scripts/fetch-dictionaries.mjs).
  // A file:// base is tried first. The download goes through Chromium's network
  // stack, which may refuse file://; the 'spellcheck-dictionary-download-failure'
  // event then switches to the privileged peernotes-dict:// scheme, served by
  // protocol.handle from the dictionary directory only (never the network).
  // Nothing is requested until a base URL is set, so this runs before any
  // language is set. macOS uses the OS spell checker, so nothing is needed there.
  function setupSpellDictionaries() {
    if (!spell.usesBundledDictionaries(process.platform)) return
    const ses = session.defaultSession
    ses.protocol.handle(DICT_SCHEME, async (request) => {
      try {
        const dir = dictionaryDir()
        const name = spell.resolveDictionaryName(request.url, await fs.promises.readdir(dir))
        const file = name === null ? null : spell.dictionaryFilePath(dir, name)
        if (file === null) return new Response('Not found', { status: 404 })
        const data = await fs.promises.readFile(file)
        return new Response(data, { status: 200, headers: { 'content-type': 'application/octet-stream' } })
      } catch {
        return new Response('Not found', { status: 404 })
      }
    })
    setDictionaryUrl('file')
    ses.on('spellcheck-dictionary-download-failure', () => {
      if (dictMode !== 'file') return
      setDictionaryUrl('protocol')
      try {
        ses.setSpellCheckerLanguages(ses.getSpellCheckerLanguages())
      } catch {
        // The protocol URL remains set for later dictionary requests.
      }
    })
  }

  function spellLanguagesInfo() {
    const ses = session.defaultSession
    return {
      available: ses.availableSpellCheckerLanguages,
      managedByOs: process.platform === 'darwin',
      systemDefault: spell.resolveSpellLanguages(
        [],
        ses.availableSpellCheckerLanguages,
        app.getPreferredSystemLanguages(),
        process.platform
      )
    }
  }

  function setSpellLanguages(params) {
    const ses = session.defaultSession
    const requested = params ? params.codes : undefined
    if (!spell.allKnownLanguages(requested, ses.availableSpellCheckerLanguages)) {
      return { ok: false, error: { code: 'INVALID_INPUT', message: 'Unknown spelling language' } }
    }
    const codes = spell.resolveSpellLanguages(
      requested,
      ses.availableSpellCheckerLanguages,
      app.getPreferredSystemLanguages(),
      process.platform
    )
    if (codes !== null && codes.length > 0) ses.setSpellCheckerLanguages(codes)
    return { ok: true, result: { applied: codes !== null } }
  }

  function removeIgnoredWords() {
    for (const word of ignoredWords) {
      try {
        session.defaultSession.removeWordFromSpellCheckerDictionary(word)
      } catch {
        // A failed removal may leave the temporary word in the dictionary.
      }
    }
    ignoredWords.clear()
  }

  function showEditMenu(contents, params) {
    const items = spell.buildEditMenuTemplate(params, { ignored: ignoredWords })
    if (items.length === 0) return
    const ses = session.defaultSession
    const menu = Menu.buildFromTemplate(
      items.map((item) => {
        if (item.type === 'separator') return { type: 'separator' }
        if (item.type === 'suggestion')
          return { label: item.label, click: () => contents.replaceMisspelling(item.label) }
        if (item.type === 'action' && item.id === 'addToDictionary') {
          return {
            label: item.label,
            click: () => {
              ses.addWordToSpellCheckerDictionary(item.word)
              ignoredWords.delete(item.word) // explicitly added: keep it past quit
            }
          }
        }
        if (item.type === 'action') {
          return {
            label: item.label,
            click: async () => {
              // Only track the word for removal at quit if it was not already a
              // permanent dictionary entry.
              let existed = false
              try {
                existed = (await ses.listWordsInSpellCheckerDictionary()).includes(item.word)
              } catch {
                // A failed lookup may mark a permanent word for removal on quit.
              }
              if (!existed) ignoredWords.add(item.word)
              ses.addWordToSpellCheckerDictionary(item.word)
            }
          }
        }
        return { label: item.label, role: item.role, enabled: item.enabled }
      })
    )
    menu.popup()
  }

  function createWindow() {
    win = new BrowserWindow({
      width: 1200,
      height: 800,
      minWidth: 800,
      minHeight: 500,
      title: 'PeerNotes',
      show: false,
      backgroundColor: themeBackground(),
      // Linux takes the window/taskbar icon from the BrowserWindow; Windows uses the
      // icon embedded in the exe by electron-builder.
      ...(process.platform === 'linux' ? { icon: linuxWindowIcon() } : {}),
      webPreferences: {
        preload: path.join(__dirname, 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        spellcheck: true
      }
    })

    win.once('show', () => getUpdater().start())
    win.once('ready-to-show', () => {
      if (!HIDDEN && !win.isDestroyed()) win.show()
    })

    win.webContents.on('did-finish-load', () => {
      winLoaded = true
      if (coreError !== null) notifyBackendError()
      // A quick note asked for before the page existed: give React a moment to mount.
      if (pendingQuickNote) {
        pendingQuickNote = false
        setTimeout(() => emitEvent('quick-note', {}), 1500)
      }
      // Links that arrived before the page existed: give React a moment to mount.
      if (pendingUrls.length > 0) {
        const urls = pendingUrls
        pendingUrls = []
        setTimeout(() => {
          for (const url of urls) emitEvent('command', { command: 'open-url', url })
        }, 1500)
      }
    })

    // Right-click menu for editable targets (the note editor and the title).
    // Image targets get the renderer's own menu; elsewhere there is no menu.
    win.webContents.on('context-menu', (_event, params) => showEditMenu(win.webContents, params))

    // 4. keep devtools reachable (Ctrl+Shift+I) without the default menu.
    if (!app.isPackaged) {
      win.webContents.on('before-input-event', (event, input) => {
        if (input.type === 'keyDown' && input.control && input.shift && input.key.toLowerCase() === 'i') {
          event.preventDefault()
          win.webContents.toggleDevTools()
        }
      })
    }

    // Closing the window hides it; the process keeps syncing in the
    // tray. Only an explicit quit (tray "Quit", or app.quit) exits.
    win.on('close', (e) => {
      if (quitting === 'closing') return
      e.preventDefault()
      win.hide()
    })
    win.on('hide', aiWriting.abortRequests)
    win.webContents.on('render-process-gone', aiWriting.abortRequests)
    // Windows shutdown, restart and log-off skip Electron's before-quit event.
    // query-session-end can hold the shutdown briefly while edits are saved (both
    // waits are capped at 500 ms); session-end is the last chance if it was skipped.
    if (process.platform === 'win32') {
      win.on('query-session-end', (e) => {
        if (quitting === 'closing') return
        e.preventDefault()
        void quitApp(null, true)
      })
      win.on('session-end', () => void quitApp(null, true))
    }

    win.loadFile(path.join(__dirname, '../dist/index.html'))
  }

  // Ask the renderer to save. 'timeout' means it never answered.
  async function flushRenderer() {
    const flushed = new Promise((resolve) => {
      flushWaiter = resolve
    })
    emitEvent('app.flush', {})
    const result = await Promise.race([flushed, timeout(osEnding ? 500 : 2000).then(() => 'timeout')])
    flushWaiter = null
    // A page that never loaded has no edits to lose.
    return result === 'timeout' && !winLoaded ? 'saved' : result
  }

  async function askUnsaved(result) {
    showWindow()
    quitPrompt = new AbortController()
    const { response } = await dialog.showMessageBox(win, {
      type: 'warning',
      title: 'PeerNotes',
      message: 'Some changes are not saved',
      detail:
        result === 'timeout'
          ? 'PeerNotes could not confirm that your latest changes are saved. If you quit now, you may lose them.'
          : 'PeerNotes could not save your latest changes. If you quit now, you will lose them.',
      buttons: ['Try again', 'Keep PeerNotes open', 'Quit anyway'],
      defaultId: 0,
      cancelId: 1,
      noLink: true,
      signal: quitPrompt.signal
    })
    quitPrompt = null
    return ['retry', 'stay', 'quit'][response]
  }

  function cleanupNoteFiles(quit = false) {
    try {
      if (quit) noteFile.close()
      else noteFile.cleanupShared()
    } catch {
      console.warn('Could not clean up temporary note files')
    }
  }

  async function quitApp(install = null, sessionEnding = false) {
    if (sessionEnding) {
      osEnding = true
      if (quitPrompt !== null) quitPrompt.abort() // the quit already running finishes without asking
    }
    if (quitting) return
    // Later means install on the next real quit, through the same flush path.
    if (!sessionEnding && install === null && updater !== null && updater.status().state === 'ready')
      return updater.install(false)
    quitting = 'flushing'
    try {
      for (;;) {
        const result = await flushRenderer()
        if (result === 'saved' || osEnding) break
        const choice = await askUnsaved(result)
        if (osEnding) continue // one last short save attempt
        if (choice === 'quit') break
        if (choice === 'stay') {
          quitting = false
          return
        }
      }
      if (osEnding) install = null // do not start an installer during shutdown
      try {
        globalShortcut.unregisterAll()
      } catch {
        // The process releases its shortcuts on exit.
      }
      mcpWanted = false // a pending retry must not start a server after quit
      if (mcp !== null) {
        mcp.close()
        mcp = null
      }
      if (core !== null) {
        await Promise.race([core.close(), timeout(osEnding ? 500 : 5000)])
      }
    } catch {
      // exiting anyway
    }
    quitting = 'closing'
    if (install !== null && !(await install())) {
      // An admin prompt was cancelled or installation failed. Resume the old
      // app with a new backend; the verified installer remains ready to retry.
      quitting = false
      core = null
      dispatcher = null
      await openCore()
      registerQuickNoteShortcut()
      return
    }
    if (updater !== null) updater.stop()
    cleanupNoteFiles(true)
    removeIgnoredWords()
    clearInterval(traySyncTimer)
    if (tray !== null) tray.destroy()
    tray = null
    // quitAndInstall schedules app.quit itself, only after a successful install.
    if (install === null) app.exit(0)
  }

  function pauseSync() {
    if (pauseTimer !== null) return
    // Really stop networking + storage replication until resumed.
    if (core !== null) core.suspend().catch(() => {})
    syncStatusLabel = 'Paused (1 h)'
    rebuildTrayMenu()
    pauseTimer = setTimeout(() => {
      pauseTimer = null
      resumeSync()
    }, PAUSE_SYNC_MS)
  }

  function resumeSync() {
    if (pauseTimer !== null) {
      clearTimeout(pauseTimer)
      pauseTimer = null
    }
    if (core !== null) core.resume().catch(() => {})
    syncStatusLabel = 'Searching…'
    rebuildTrayMenu()
  }

  // Power/wake events trigger smart rediscovery + catch-up.
  // While the user has paused sync, wake events must not resume networking.
  function triggerWake(reason) {
    if (core === null || core.opened !== true || pauseTimer !== null) return
    if (core.suspended) {
      core.resume().catch(() => {})
    } else {
      core.appWake().catch(() => {})
    }
    void reason
  }

  // A simple in-memory tray icon (16px filled circle).
  function createTrayIcon() {
    const size = 16
    const buf = Buffer.alloc(size * size * 4)
    const cx = 7.5
    const cy = 7.5
    const r = 7
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const dx = x - cx
        const dy = y - cy
        const i = (y * size + x) * 4
        if (dx * dx + dy * dy <= r * r) {
          buf[i] = 246 // B
          buf[i + 1] = 130 // G
          buf[i + 2] = 59 // R
          buf[i + 3] = 255
        } else {
          buf[i] = 0
          buf[i + 1] = 0
          buf[i + 2] = 0
          buf[i + 3] = 0
        }
      }
    }
    return nativeImage.createFromBitmap(buf, { width: size, height: size })
  }

  function showWindow() {
    if (win === null) {
      createWindow()
      return
    }
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
  }

  function requestQuickNote() {
    const ready = winLoaded && win !== null
    showWindow()
    if (ready) emitEvent('quick-note', {})
    else pendingQuickNote = true
  }

  // Quick capture: Ctrl+Alt+N (Cmd+Alt+N on mac) from anywhere. Registration
  // can fail (another app owns the combo); that must never break startup.
  const QUICK_NOTE_ACCELERATOR = 'CommandOrControl+Alt+N'
  function registerQuickNoteShortcut() {
    try {
      const ok = globalShortcut.register(QUICK_NOTE_ACCELERATOR, () => requestQuickNote())
      if (!ok)
        console.warn(
          '[quick-note] global shortcut ' + QUICK_NOTE_ACCELERATOR + ' is already taken; continuing without it'
        )
    } catch (err) {
      console.warn(
        '[quick-note] could not register the global shortcut: ' + (err && err.message ? err.message : String(err))
      )
    }
  }

  function rebuildTrayMenu() {
    if (tray === null) return
    const paused = pauseTimer !== null
    tray.setToolTip('PeerNotes — ' + syncStatusLabel)
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: 'Open PeerNotes', click: () => showWindow() },
        {
          label: 'New quick note',
          click: () => {
            requestQuickNote()
          }
        },
        { type: 'separator' },
        { label: 'Sync: ' + syncStatusLabel, enabled: false },
        {
          label: paused ? 'Resume sync' : 'Pause sync for 1 hour',
          click: () => (paused ? resumeSync() : pauseSync())
        },
        { type: 'separator' },
        {
          label: 'Start at login',
          type: 'checkbox',
          checked: settings.startAtLogin,
          click: (item) => {
            settings.startAtLogin = item.checked
            saveSettings()
            applyLoginItemSetting()
          }
        },
        { type: 'separator' },
        { label: 'Quit PeerNotes', click: () => quitApp() }
      ])
    )
  }

  async function refreshTraySync() {
    const engine = core
    if (!engine?.opened || pauseTimer !== null || quitting) return
    try {
      const spaces = await engine.syncStatus()
      if (core !== engine || pauseTimer !== null || quitting) return
      const states = [
        'update-required',
        'error',
        'paused',
        'offline',
        'syncing',
        'searching',
        'no-peers',
        'up-to-date',
        'solo'
      ]
      const state = states.find((state) => spaces.some((space) => space.state === state))
      const label = state ? syncLabelFor(state) : 'Searching…'
      if (label === syncStatusLabel) return
      syncStatusLabel = label
      rebuildTrayMenu()
    } catch {
      // The core may be restarting.
    }
  }

  function createTray() {
    if (tray !== null) return
    tray = new Tray(createTrayIcon())
    rebuildTrayMenu()
    tray.on('click', () => showWindow())
    traySyncTimer = setInterval(() => void refreshTraySync(), 5000)
    traySyncTimer.unref()
  }

  // Settings -> Your data -> Export as Markdown. The notes never leave the
  // main process: the folder is chosen here and the engine's export is written
  // here (see export-utils.js for the path safety rules).
  async function exportMarkdown(params) {
    const spaceId = params && params.spaceId
    if (typeof spaceId !== 'string' || dispatcher === null) {
      return { ok: false, error: { code: 'INVALID_INPUT', message: 'No space to export' } }
    }
    const picked = await dialog.showOpenDialog(win, {
      title: 'Choose a folder for your exported notes',
      buttonLabel: 'Export here',
      properties: ['openDirectory', 'createDirectory']
    })
    if (picked.canceled || picked.filePaths.length === 0) return { ok: true, result: { canceled: true } }
    const exported = await dispatcher.handle('export.space', { spaceId })
    if (!exported || exported.ok !== true) return exported
    const files = exported.result && Array.isArray(exported.result.files) ? exported.result.files : []
    const out = writeExport(picked.filePaths[0], files)
    return { ok: true, result: { canceled: false, notes: out.notes, files: out.written, folder: out.folder } }
  }

  // Settings -> Your data -> Save backup key file. The key goes from the engine
  // straight into the file the person chooses; they never reach the renderer
  // or the clipboard.
  async function saveRecoveryKit() {
    if (dispatcher === null) return { ok: false, error: { code: 'NOT_READY', message: 'Backend is not running' } }
    const picked = await dialog.showSaveDialog(win, {
      title: 'Save your backup key file',
      defaultPath: path.join(app.getPath('documents'), 'PeerNotes-backup-key.json'),
      buttonLabel: 'Save',
      filters: [{ name: 'JSON', extensions: ['json'] }]
    })
    if (picked.canceled || !picked.filePath) return { ok: true, result: { canceled: true } }
    const kit = await dispatcher.handle('recovery.kit', {})
    if (!kit || kit.ok !== true) return kit
    fs.writeFileSync(picked.filePath, JSON.stringify(kit.result, null, 2), { encoding: 'utf8', mode: 0o600 })
    return { ok: true, result: { canceled: false } }
  }

  // Settings -> Account -> Create recovery file.
  // The engine encrypts the seed under the password; this process writes the file,
  // so the renderer only ever sends the password.
  function recoveryFileName() {
    const d = new Date()
    const pad = (n) => String(n).padStart(2, '0')
    return `PeerNotes recovery ${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}.peernotes-recovery`
  }

  async function saveRecoveryFile(params) {
    if (dispatcher === null) return { ok: false, error: { code: 'NOT_READY', message: 'Backend is not running' } }
    const password = params && params.password
    if (typeof password !== 'string')
      return { ok: false, error: { code: 'INVALID_INPUT', message: 'password is invalid' } }
    const picked = await dialog.showSaveDialog(win, {
      title: 'Save your recovery file',
      defaultPath: path.join(app.getPath('documents'), recoveryFileName()),
      buttonLabel: 'Save',
      filters: [{ name: 'PeerNotes recovery file', extensions: ['peernotes-recovery'] }]
    })
    if (picked.canceled || !picked.filePath) return { ok: true, result: { canceled: true } }
    const res = await dispatcher.handle('account.recoveryFile.create', { password })
    if (!res || res.ok !== true) return res
    fs.writeFileSync(picked.filePath, JSON.stringify(res.result.file, null, 2), { encoding: 'utf8', mode: 0o600 })
    return { ok: true, result: { canceled: false, fileName: path.basename(picked.filePath) } }
  }

  // First run -> Restore from recovery file. The picked file stays in this process
  // until app.recoveryFile.restore sends it to the engine with the password.
  let pickedRecoveryFile = null
  async function pickRecoveryFile() {
    const picked = await dialog.showOpenDialog(win, {
      title: 'Choose your recovery file',
      properties: ['openFile'],
      filters: [
        { name: 'PeerNotes recovery file', extensions: ['peernotes-recovery', 'json'] },
        { name: 'All files', extensions: ['*'] }
      ]
    })
    if (picked.canceled || !picked.filePaths || !picked.filePaths[0]) return { ok: true, result: { canceled: true } }
    const file = picked.filePaths[0]
    let text
    try {
      if (fs.statSync(file).size > 16384) throw new Error('too big')
      text = fs.readFileSync(file, 'utf8')
      const parsed = JSON.parse(text)
      if (!parsed || parsed.kind !== 'peernotes-recovery') throw new Error('not a recovery file')
    } catch {
      pickedRecoveryFile = null
      return { ok: false, error: { code: 'NOT_RECOVERY_FILE', message: 'That is not a PeerNotes recovery file' } }
    }
    pickedRecoveryFile = text
    return { ok: true, result: { canceled: false, fileName: path.basename(file) } }
  }

  async function restoreFromRecoveryFile(params) {
    if (dispatcher === null) return { ok: false, error: { code: 'NOT_READY', message: 'Backend is not running' } }
    if (!pickedRecoveryFile)
      return { ok: false, error: { code: 'NOT_RECOVERY_FILE', message: 'Choose your recovery file first' } }
    const password = params && params.password
    const deviceName = params && typeof params.deviceName === 'string' ? params.deviceName : undefined
    if (typeof password !== 'string')
      return { ok: false, error: { code: 'INVALID_INPUT', message: 'password is invalid' } }
    const res = await dispatcher.handle('account.restore', { file: pickedRecoveryFile, password, deviceName })
    if (res && res.ok === true) pickedRecoveryFile = null
    return res
  }

  // ---- Git backup: token in safeStorage ----
  // The token is encrypted at rest with the OS (DPAPI / keychain / libsecret) and
  // lives in memory only inside the main process and the engine. The renderer can
  // set, replace or remove it but never read it back. It is never logged.
  let backupMemToken = null

  function backupTokenPath() {
    return path.join(app.getPath('userData'), 'backup-token.bin')
  }

  // After account.erased: drop the account-tied settings, the backup token and the
  // renderer's stored tabs and lists, then relaunch into onboarding.
  let restartingAfterErase = false
  async function restartAfterErase() {
    if (restartingAfterErase) return
    restartingAfterErase = true
    try {
      await aiWriting.erase()
      mcpApprovals.denyAll()
      assistants.reset()
      settings = settingsAfterErase(settings)
      applyMcpSetting()
      saveSettings()
      backupMemToken = null
      try {
        fs.rmSync(backupTokenPath(), { force: true })
      } catch {
        // A failed deletion may leave the saved backup token on disk.
      }
      try {
        await session.defaultSession.clearStorageData({
          storages: ['localstorage', 'indexdb', 'serviceworkers', 'cachestorage']
        })
      } catch {
        // A failed clear may leave renderer data on disk.
      }
    } finally {
      cleanupNoteFiles(true)
      app.relaunch()
      app.exit(0)
    }
  }

  function backupStorageInfo() {
    let available = false
    let weak = false
    try {
      available = safeStorage.isEncryptionAvailable()
      if (available && process.platform === 'linux' && typeof safeStorage.getSelectedStorageBackend === 'function') {
        weak = safeStorage.getSelectedStorageBackend() === 'basic_text'
      }
    } catch {
      // A failed backend check may leave weak storage reported as strong.
    }
    return { available, weak }
  }

  function readStoredBackupToken() {
    try {
      if (!safeStorage.isEncryptionAvailable()) return null
      const buf = fs.readFileSync(backupTokenPath())
      const t = safeStorage.decryptString(buf)
      return t || null
    } catch {
      return null
    }
  }

  function applyBackupTokenToCore(token) {
    if (core === null || core.opened !== true) return
    try {
      core.backup.setToken(token)
    } catch {
      // The core may keep its previous backup token.
    }
  }

  function applyStoredBackupToken() {
    const t = readStoredBackupToken()
    if (t) {
      backupMemToken = t
      applyBackupTokenToCore(t)
    }
  }

  function backupTokenState() {
    const info = backupStorageInfo()
    const stored = fs.existsSync(backupTokenPath())
    return {
      ok: true,
      result: {
        hasToken: backupMemToken !== null || stored,
        stored,
        encryptionAvailable: info.available,
        weakStorage: info.weak
      }
    }
  }

  function backupSetToken(params) {
    const token = params && typeof params.token === 'string' ? params.token.trim() : ''
    if (token.length < 8 || token.length > 400 || /\s/.test(token)) {
      return {
        ok: false,
        error: {
          code: 'INVALID_INPUT',
          message: 'That does not look like a token. Paste the whole token without spaces.'
        }
      }
    }
    backupMemToken = token
    applyBackupTokenToCore(token)
    if (params.persist === true) return backupSaveToken()
    return backupTokenState()
  }

  // Writes the in-memory token to safeStorage. Never writes plain text.
  function backupSaveToken() {
    if (backupMemToken === null) return { ok: false, error: { code: 'INVALID_INPUT', message: 'No token to save' } }
    if (!backupStorageInfo().available) return backupTokenState()
    try {
      fs.writeFileSync(backupTokenPath(), safeStorage.encryptString(backupMemToken), { mode: 0o600 })
    } catch {
      return { ok: false, error: { code: 'INTERNAL', message: "Couldn't save the token on this computer." } }
    }
    return backupTokenState()
  }

  function backupClearToken() {
    backupMemToken = null
    try {
      fs.rmSync(backupTokenPath(), { force: true })
    } catch {
      // A failed deletion may leave the saved token available on restart.
    }
    applyBackupTokenToCore(null)
    return backupTokenState()
  }

  function backupGitAvailable() {
    return new Promise((resolve) => {
      try {
        execFile('git', ['--version'], { timeout: 5000, windowsHide: true }, (err) =>
          resolve({ ok: true, result: { available: !err } })
        )
      } catch {
        resolve({ ok: true, result: { available: false } })
      }
    })
  }

  async function backupPickFolder(params) {
    const picked = await dialog.showOpenDialog(win, {
      title:
        params && params.title === 'restore'
          ? 'Choose the folder that holds your backup'
          : 'Choose a folder for your backup repository',
      buttonLabel: 'Choose folder',
      properties: ['openDirectory', 'createDirectory']
    })
    if (picked.canceled || picked.filePaths.length === 0) return { ok: true, result: { canceled: true } }
    return { ok: true, result: { canceled: false, path: picked.filePaths[0] } }
  }

  function isBadMessage(msg) {
    if (msg === null || typeof msg !== 'object' || Array.isArray(msg)) return true
    if (typeof msg.method !== 'string') return true
    if (msg.params === null || typeof msg.params !== 'object' || Array.isArray(msg.params)) return true
    return false
  }

  // Saved UI preferences for the preload (synchronous, before the first paint).
  ipcMain.on('peernotes:prefs-sync', (event) => {
    const url = event.senderFrame ? event.senderFrame.url : ''
    event.returnValue = url.startsWith('file://') ? { ...settings.prefs } : {}
  })

  // 6. single IPC entry point. 9. never logs params.
  ipcMain.handle('peernotes:invoke', async (event, msg) => {
    if (event.senderFrame === null || !event.senderFrame.url.startsWith('file://')) {
      return { ok: false, error: { code: 'INTERNAL', message: 'Rejected' } }
    }
    if (isBadMessage(msg)) {
      return { ok: false, error: { code: 'INVALID_INPUT', message: 'Bad message' } }
    }
    const { method, params } = msg
    try {
      if (method.startsWith('app.mcp') || method === 'privacy.set') {
        if (
          !win ||
          event.sender !== win.webContents ||
          event.senderFrame !== win.webContents.mainFrame ||
          quitting ||
          restartingAfterErase
        )
          return { ok: false, error: { code: 'ACCESS_DENIED', message: 'Request unavailable.' } }
        if (method === 'privacy.set') {
          mcpApprovals.denyAll()
          aiWriting.abortRequests()
        }
      }
      if (method.startsWith('ai.')) {
        if (
          !win ||
          event.sender !== win.webContents ||
          event.senderFrame !== win.webContents.mainFrame ||
          quitting ||
          restartingAfterErase
        ) {
          return { ok: false, error: { code: 'INTERNAL', message: 'AI writing is unavailable.' } }
        }
        if (method === 'ai.run') {
          const { spaceId, noteId, ...input } = params || {}
          const checkAccess = () => dispatcher?.handle('privacy.writing', { spaceId, noteId, text: input.text })
          const access = await checkAccess()
          if (!access?.ok)
            return {
              ok: false,
              error: {
                code: 'ACCESS_DENIED',
                message: 'AI writing is unavailable for private notes or text containing internal links.'
              }
            }
          if (Array.isArray(input.folders))
            input.folders = input.folders.filter((f) => access.result.folderIds.includes(f.id))
          return aiWriting.invoke(method, input, async () => {
            const current = await checkAccess()
            return (
              current?.ok && (!input.folders || input.folders.every((f) => current.result.folderIds.includes(f.id)))
            )
          })
        }
        return await aiWriting.invoke(method, params)
      }
      if (method === 'app.flushed') {
        const waiter = flushWaiter
        if (waiter !== null) {
          flushWaiter = null
          waiter(params.unsaved === false ? 'saved' : 'unsaved')
        }
        return { ok: true, result: {} }
      }
      if (method === 'app.retryOpen') {
        const opened = await openCore()
        if (!opened) {
          return { ok: false, error: { code: 'INTERNAL', message: backendErrorMessage() } }
        }
        return { ok: true, result: {} }
      }
      if (method === 'app.getSettings') {
        const { prefs, mcpClients, aiWriting: privateAiSettings, ...rest } = settings
        void privateAiSettings
        void prefs
        void mcpClients
        return { ok: true, result: { ...rest } }
      }
      if (method === 'app.update.status') return { ok: true, result: getUpdater().status() }
      if (method === 'app.update.check') return { ok: true, result: await getUpdater().check() }
      if (method === 'app.update.install') return { ok: true, result: await getUpdater().install() }
      if (method === 'app.setPref') {
        const key = params && params.key
        const value = params && params.value
        if (
          !isPrefKey(key) ||
          !isPrefValue(value, key) ||
          (key === 'updates.channel' && !['stable', 'beta'].includes(value)) ||
          (key === 'updates.autoCheck' && typeof value !== 'boolean') ||
          key === 'updates.lastCheck'
        ) {
          return { ok: false, error: { code: 'INVALID_INPUT', message: 'Bad setting' } }
        }
        settings.prefs[key] = value
        saveSettings()
        if (key === 'appearance.theme' || key === 'appearance.mode') applyThemePref()
        return { ok: true, result: {} }
      }
      if (method === 'app.noteFile' || method === 'app.showNoteFile') {
        if (!win || event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame || quitting) {
          return { ok: false, error: { code: 'INTERNAL', message: 'Note export unavailable' } }
        }
        if (method === 'app.noteFile' ? !validNoteFile(params) : Object.keys(params).length > 0) {
          return { ok: false, error: { code: 'INVALID_INPUT', message: 'Invalid note export request' } }
        }
        if (method === 'app.showNoteFile') {
          noteFile.showSaved()
          return { ok: true, result: {} }
        }
        return { ok: true, result: await noteFile.write(params, win) }
      }
      if (method === 'app.exportMarkdown') {
        return await exportMarkdown(params)
      }
      if (method === 'app.saveRecoveryKit') {
        return await saveRecoveryKit()
      }
      if (method === 'app.recoveryFile.save') return await saveRecoveryFile(params)
      if (method === 'app.recoveryFile.pick') return await pickRecoveryFile()
      if (method === 'app.recoveryFile.restore') return await restoreFromRecoveryFile(params)
      if (method === 'app.backupTokenState') return backupTokenState()
      if (method === 'app.backupSetToken') return backupSetToken(params)
      if (method === 'app.backupSaveToken') return backupSaveToken()
      if (method === 'app.backupClearToken') return backupClearToken()
      if (method === 'app.backupGitAvailable') return await backupGitAvailable()
      if (method === 'app.backupPickFolder') return await backupPickFolder(params)
      if (method === 'app.setSettings') {
        if (params && typeof params.startAtLogin === 'boolean') settings.startAtLogin = params.startAtLogin
        if (params && typeof params.backgroundSync === 'boolean') settings.backgroundSync = params.backgroundSync
        if (typeof params?.aiAccess === 'boolean') {
          settings.aiAccess = params.aiAccess
          if (!params.aiAccess) assistants.reset()
        }
        saveSettings(typeof params?.aiAccess === 'boolean')
        applyLoginItemSetting()
        applyMcpSetting()
        rebuildTrayMenu()
        const { prefs, mcpClients, aiWriting: privateAiSettings, ...rest } = settings
        void privateAiSettings
        void prefs
        void mcpClients
        return { ok: true, result: { ...rest } }
      }
      if (method === 'spell.languages') return { ok: true, result: spellLanguagesInfo() }
      if (method === 'spell.setLanguages') return setSpellLanguages(params)
      if (method === 'app.mcpInfo') return { ok: true, result: await mcpInfo() }
      if (method === 'app.mcpRespond') {
        const requestId = params && params.requestId
        const choice = params && params.choice
        if (typeof requestId !== 'string' || !isChoice(choice)) {
          return { ok: false, error: { code: 'INVALID_INPUT', message: 'Bad approval answer' } }
        }
        // false: already answered, timed out, or MCP was turned off.
        return { ok: true, result: { answered: mcpApprovals.respond(requestId, choice) } }
      }
      if (method === 'app.mcpClient') {
        if (!settings.aiAccess || !params || !CLIENTS.includes(params.client))
          return { ok: false, error: { code: 'INVALID_INPUT', message: 'Turn on AI access first.' } }
        const token = assistants.token(params.client)
        if (params.action === 'copy' && token) {
          clipboard.writeText(token)
          setTimeout(() => {
            if (clipboard.readText() === token) clipboard.clear()
          }, 60000).unref()
        } else if (params.action === 'reveal' && (params.client !== 'MCP' || params.skill === true)) {
          const filename = params.skill
            ? 'peernotes-skill.zip'
            : params.client === 'ChatGPT'
              ? 'peernotes-chatgpt.zip'
              : 'peernotes-claude.mcpb'
          const file = path.join(__dirname, 'assistants', filename)
          if (!fs.existsSync(file))
            return {
              ok: false,
              error: { code: 'NOT_FOUND', message: 'Assistant package missing. Rebuild the desktop app.' }
            }
          shell.showItemInFolder(file)
        } else if (params.action === 'test' && token && mcp?.state.running) {
          const response = await fetch(mcp.url, {
            method: 'POST',
            redirect: 'error',
            signal: AbortSignal.timeout(5000),
            headers: {
              'content-type': 'application/json',
              accept: 'application/json, text/event-stream',
              authorization: 'Bearer ' + token,
              'x-peernotes-check': 'local'
            },
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} })
          })
          if (!response.ok || !(await response.text()).includes('"read_note"'))
            return { ok: false, error: { code: 'NOT_READY', message: 'The local connection failed.' } }
        } else {
          if (!assistants.configure(params))
            return { ok: false, error: { code: 'INVALID_INPUT', message: 'Invalid assistant setting.' } }
          mcpApprovals.denyAll(params.client)
          saveSettings(true)
        }
        return { ok: true, result: await mcpInfo() }
      }
      if (method === 'app.wake') {
        triggerWake('wake')
        return { ok: true, result: {} }
      }
      if (method === 'app.openExternal') {
        const url = params && typeof params.url === 'string' ? params.url : ''
        if (!/^https?:\/\//i.test(url)) {
          return { ok: false, error: { code: 'INVALID_INPUT', message: 'Only http(s) links can be opened' } }
        }
        await shell.openExternal(url)
        return { ok: true, result: {} }
      }
      if (dispatcher === null) {
        const opened = await openCore()
        if (!opened || dispatcher === null) {
          return { ok: false, error: { code: 'INTERNAL', message: backendErrorMessage() } }
        }
      }
      if (method.startsWith('backup.') && method !== 'backup.restorePreview' && 'token' in params) {
        // the saved token only ever comes from safeStorage / app.backupSetToken, never per call;
        // a restore preview may carry a one-time token, which core uses without saving it
        const { token, ...rest } = params
        void token
        return await dispatcher.handle(method, rest)
      }
      return await dispatcher.handle(method, params)
    } catch {
      return { ok: false, error: { code: 'INTERNAL', message: 'Internal error' } }
    }
  })

  function handleUrl(url) {
    // Forward peernotes:// URLs to the renderer. It opens code joins and
    // says so when a URL is not a code link.
    if (typeof url === 'string' && url.startsWith('peernotes://')) {
      // Cold start: handleUrl runs before createWindow. Never create a window
      // here (createWindow follows in whenReady); queue until the page loaded.
      if (!app.isReady() || win === null || !winLoaded) {
        pendingUrls.push(url)
        if (app.isReady() && win !== null) showWindow()
        return
      }
      showWindow()
      emitEvent('command', { command: 'open-url', url })
    }
  }

  app.on('second-instance', (event, argv) => {
    showWindow()
    const url = argv && argv.find((a) => typeof a === 'string' && a.startsWith('peernotes://'))
    if (url) {
      handleUrl(url)
    } else if (argv && argv.includes('--quick-note')) {
      requestQuickNote()
    }
  })

  app.on('open-url', (event, url) => {
    event.preventDefault()
    handleUrl(url)
  })

  // 5. No new windows or navigation away. See permissions.js for the allowlist.
  app.on('web-contents-created', (_, contents) => {
    contents.setWindowOpenHandler(() => ({ action: 'deny' }))
    contents.on('will-navigate', (e) => e.preventDefault())
  })

  // Installer / app.quit(): let the window close handler stand
  // aside so the quit isn't swallowed by "hide to tray".
  // Route every quit path through quitApp so the editor flushes and the core
  // closes. Both waits are time-limited; only the "not saved" question waits for the user.
  app.on('before-quit', (e) => {
    if (quitting === 'closing') return
    e.preventDefault()
    if (!quitting) void quitApp()
  })

  app.on('will-quit', () => {
    aiWriting.clear()
    try {
      globalShortcut.unregisterAll()
    } catch {
      // The process releases its shortcuts on exit.
    }
    removeIgnoredWords()
  })

  app.on('window-all-closed', () => {
    // Do NOT quit — keep syncing in the tray. The process only exits
    // via the tray "Quit" action (quitApp).
  })

  app.whenReady().then(() => {
    // Existing connection keys can only be decrypted after Electron is ready.
    assistants = createClients(settings, safeStorage)
    cleanupNoteFiles()
    app.setAppUserModelId('app.peernotes.desktop')
    Menu.setApplicationMenu(null)
    // "Show images from web links" is also enforced here: the CSP lets http(s)
    // images through, so cancel them unless the pref is on (unknown = block).
    session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (details, callback) => {
      callback({ cancel: !spell.allowImageRequest(details, settings.prefs['privacy.webImages']) })
    })
    session.defaultSession.setPermissionRequestHandler((contents, permission, callback, details) => {
      callback(allowPermission(win, contents, permission, details))
    })

    // Power/wake/unlock triggers rediscovery + catch-up.
    powerMonitor.on('resume', () => triggerWake('resume'))
    powerMonitor.on('unlock-screen', () => triggerWake('unlock-screen'))
    // macOS and Linux shutdown (Windows uses the session-end events): save, then
    // exit without asking. preventDefault gives us the moment that takes on Linux.
    powerMonitor.on('shutdown', (e) => {
      e?.preventDefault()
      void quitApp(null, true)
    })
    if (process.platform === 'darwin')
      powerMonitor.on('user-did-become-active', () => triggerWake('user-did-become-active'))

    // Protocol handler for peernotes:// invite links.
    if (process.defaultApp && process.argv.length >= 2) {
      app.setAsDefaultProtocolClient('peernotes', process.execPath, [path.resolve(process.argv[1])])
    } else {
      app.setAsDefaultProtocolClient('peernotes')
    }
    const startupUrl = process.argv.find((a) => typeof a === 'string' && a.startsWith('peernotes://'))
    if (startupUrl) handleUrl(startupUrl)

    setupSpellDictionaries()
    applyLoginItemSetting()
    applyThemePref()
    registerQuickNoteShortcut()
    createWindow()
    createTray()
    if (QUICK_NOTE) requestQuickNote()
    openCore()
  })
}
