const test = require('brittle')
const fs = require('fs')
const path = require('path')
const createDispatcher = require('../lib/dispatcher')
const { TABLES } = require('../lib/params')

test('rpc surface: update and version methods are registered with explicit params', async function (t) {
  const dispatcher = createDispatcher(() => null)
  t.alike(TABLES['devices.versions'], {})
  t.alike(TABLES['updates.verifyFile'], { path: 'string', manifest: 'string', sig: 'string', platform: 'string' })
  t.is((await dispatcher.handle('devices.versions', {})).error.code, 'NOT_READY')
  t.is(
    (
      await dispatcher.handle('updates.verifyFile', {
        path: '/tmp/update',
        manifest: '{}',
        sig: '',
        platform: 'android-apk'
      })
    ).error.code,
    'NOT_READY'
  )
})

const ALLOWLIST = new Set([
  // Handled by apps/desktop/main/main.js before reaching the core dispatcher.
  'app.flushed',
  'app.openExternal',
  'app.exportMarkdown',
  'app.noteFile',
  'app.showNoteFile',
  'app.mcpInfo',
  'app.setSettings',
  'app.mcpClient',
  'app.mcpRespond',
  'app.backupTokenState',
  'app.backupSetToken',
  'app.backupClearToken',
  'app.saveRecoveryKit',
  'app.recoveryFile.save',
  'ai.info',
  'ai.save',
  'ai.models',
  'ai.test',
  'ai.signIn',
  'ai.signOut',
  'ai.transcribe',
  'ai.run',
  'ai.cancel',
  'app.recoveryFile.pick',
  'app.recoveryFile.restore',
  'app.backupPickFolder',
  'app.backupGitAvailable',
  'app.backupSaveToken',
  'app.setPref',
  'app.getSettings',
  'app.update.status',
  'app.update.check',
  'app.update.install',
  'spell.languages',
  'spell.setLanguages',
  // Handled by the mobile backend to open the core.
  'app.init'
])

// Variable method names (for example backend.call(method, params)) cannot be
// checked statically. Match literal calls, including nested generic type args.
function callMethods(source) {
  return [...source.matchAll(/\bcall\s*(?:<[^()]*>)?\s*\(\s*(['"])([^'"]+)\1/g)].map((m) => m[2])
}

function sourceFiles(dir) {
  const files = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name)
    if (entry.isDirectory()) files.push(...sourceFiles(file))
    else if (/\.[cm]?[jt]sx?$/.test(entry.name)) files.push(file)
  }
  return files
}

test('rpc surface: scans plain and generic string-literal calls', function (t) {
  t.alike(
    callMethods(`
    call('spaces.list', {})
    call <{ devices: Array<{ id: string }> }> ("account.devices", {})
    backend.call<string>(
      'join.cancel', {}
    )
    call(method, {})
  `),
    ['spaces.list', 'account.devices', 'join.cancel']
  )
})

test('rpc surface: every app literal method has a dispatcher handler', async function (t) {
  const d = createDispatcher(() => null)
  const root = path.resolve(__dirname, '../../..')
  for (const app of ['desktop', 'mobile']) {
    const files = sourceFiles(path.join(root, 'apps', app, 'src'))
    t.ok(files.length > 0, app + ' sources found')
    let count = 0
    for (const file of files) {
      for (const method of new Set(callMethods(fs.readFileSync(file, 'utf8')))) {
        count++
        if (ALLOWLIST.has(method)) continue
        const r = await d.handle(method, {})
        t.not(r.error && r.error.code, 'UNKNOWN_METHOD', path.relative(root, file) + ': ' + method)
      }
    }
    t.ok(count > 0, app + ' RPC calls found')
  }
  const unknown = await d.handle('regression.nonexistent', {})
  t.is(unknown.error.code, 'UNKNOWN_METHOD', 'negative control rejects unknown methods')
})
