const test = require('brittle')
const path = require('path')
const { execFileSync } = require('child_process')

const CORE_DIR = path.join(__dirname, '..')
// require.resolve('#backup') only works from a file inside the package, so the
// probe is a script in lib/.
const PROBE = 'console.log(require.resolve("#backup").split(require("path").sep).join("/"))'

function resolveBackup(nodeArgs) {
  return execFileSync(process.execPath, [...nodeArgs, '-e', PROBE], {
    cwd: path.join(CORE_DIR, 'lib'),
    encoding: 'utf8'
  }).trim()
}

test('#backup resolves to the real manager by default', function (t) {
  t.ok(resolveBackup([]).endsWith('/lib/backup/index.js'))
})

test('#backup resolves to the stub under the bare condition', function (t) {
  t.ok(resolveBackup(['--conditions=bare']).endsWith('/lib/shim/backup-unavailable.js'))
})

test('the stub throws NOT_READY', function (t) {
  const { BackupManager } = require('../lib/shim/backup-unavailable')
  try {
    new BackupManager() // eslint-disable-line no-new
    t.fail('should throw')
  } catch (err) {
    t.is(err.code, 'NOT_READY')
  }
})
