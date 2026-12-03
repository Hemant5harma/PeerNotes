const { spawn, spawnSync } = require('child_process')
const path = require('path')

// Root-level `npm run` orchestration. Each suite is a root npm script run one at a
// time; a failure never stops the rest so every suite still gets exercised.
// An object entry runs a command directly (the licence suite has no root npm
// script of its own; node --test is enough). The same goes for the version-check suite.
const SUITES = [
  'test:core',
  'test:shared',
  'test:editor',
  'test:mcp',
  'test:server',
  'test:pack-server',
  'test:install-server-static',
  'test:desktop',
  'test:mobile',
  'typecheck',
  'lint',
  'format:check',
  'lint:banned',
  'test:wiring',
  'check-versions',
  'links:check',
  { name: 'test:licenses', cmd: process.execPath, args: ['--test', 'scripts/test/licenses.test.mjs'] },
  { name: 'test:brand', cmd: process.execPath, args: ['--test', 'scripts/test/brand-assets.test.mjs'] },
  {
    name: 'test:gen-release-manifest',
    cmd: process.execPath,
    args: ['--test', 'scripts/test/gen-release-manifest.test.mjs']
  },
  { name: 'test:versions', cmd: process.execPath, args: ['--test', 'scripts/test/check-versions.test.mjs'] },
  { name: 'test:links', cmd: process.execPath, args: ['--test', 'scripts/test/check-links.test.mjs'] },
  { name: 'test:pr-title', cmd: process.execPath, args: ['--test', 'scripts/test/check-pr-title.test.mjs'] },
  { name: 'test:dco', cmd: process.execPath, args: ['--test', 'scripts/test/check-dco.test.mjs'] },
  {
    name: 'test:release-checksums',
    cmd: process.execPath,
    args: ['--test', 'scripts/test/release-checksums.test.mjs']
  },
  { name: 'test:release-links', cmd: process.execPath, args: ['--test', 'scripts/test/release-links.test.mjs'] },
  { name: 'test:install-scripts', cmd: process.execPath, args: ['--test', 'scripts/test/install-scripts.test.mjs'] },
  { name: 'test:workflows', cmd: process.execPath, args: ['--test', 'scripts/test/workflows.test.mjs'] }
]

const NPM = process.platform === 'win32' ? 'cmd.exe' : 'npm'
const ROOT = path.join(__dirname, '..')

// Opt-in guards against a known flaky or hung suite (the export script turns them on; a plain
// `npm test` behaves as before). TEST_ALL_SUITE_TIMEOUT is seconds per attempt (0 = no limit);
// TEST_ALL_RETRIES is how many times a failed or timed-out suite is run again (0 = never).
const SUITE_TIMEOUT_MS = Number(process.env.TEST_ALL_SUITE_TIMEOUT || 0) * 1000
const RETRIES = Number(process.env.TEST_ALL_RETRIES || 0)

// Kills the suite and everything it started (npm -> node -> the test).
function killTree(child) {
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore' })
  } else {
    try {
      process.kill(-child.pid, 'SIGKILL')
    } catch {
      child.kill('SIGKILL')
    }
  }
}

// One attempt at a suite: resolves { ok, message?, timedOut? }.
function attempt(cmd, args) {
  return new Promise((resolve) => {
    // A new process group off Windows, so killTree can reach the whole tree.
    const child = spawn(cmd, args, { cwd: ROOT, stdio: 'inherit', detached: process.platform !== 'win32' })
    let timedOut = false
    const timer =
      SUITE_TIMEOUT_MS > 0
        ? setTimeout(() => {
            timedOut = true
            killTree(child)
          }, SUITE_TIMEOUT_MS)
        : null
    child.on('error', (err) => {
      clearTimeout(timer)
      resolve({ ok: false, message: err.message })
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      resolve({ ok: code === 0 && !timedOut, timedOut })
    })
  })
}

// Runs a suite, then again up to RETRIES times while it fails.
async function withRetries(name, cmd, args) {
  const start = Date.now()
  let r = await attempt(cmd, args)
  let retries = 0
  while (!r.ok && retries < RETRIES) {
    retries++
    console.log(`\n[${name}] ${r.timedOut ? 'TIMED OUT' : 'FAIL'}; running it once more (${retries}/${RETRIES})`)
    r = await attempt(cmd, args)
  }
  return { name, duration: Date.now() - start, retries, ...r }
}

function runScript(name) {
  // On Windows, `npm` is `npm.cmd`, which modern Node refuses to spawn without a
  // shell; going through cmd.exe keeps spawn errors (ENOENT) observable on both.
  const args = process.platform === 'win32' ? ['/d', '/s', '/c', `npm run ${name}`] : ['run', name]
  return withRetries(name, NPM, args)
}

function runCommand(name, cmd, args) {
  return withRetries(name, cmd, args)
}

async function main() {
  const results = []
  for (const suite of SUITES) {
    const label = typeof suite === 'object' ? suite.name : suite
    const r = typeof suite === 'object' ? await runCommand(suite.name, suite.cmd, suite.args) : await runScript(suite)
    results.push(r)
    const extra =
      (r.message ? ` (spawn error: ${r.message})` : '') +
      (r.retries ? ` (after ${r.retries} retry)` : '') +
      (r.timedOut ? ' (timed out)' : '')
    console.log(`\n[${label}] ${r.ok ? 'PASS' : 'FAIL'} (${(r.duration / 1000).toFixed(1)}s)${extra}`)
  }

  console.log('\nSuite results:')
  for (const r of results) {
    const note = r.ok && r.retries ? '  (passed on retry)' : ''
    console.log(`  ${r.name.padEnd(14)} ${r.ok ? 'PASS' : 'FAIL'}  ${(r.duration / 1000).toFixed(1)}s${note}`)
  }

  const failed = results.filter((r) => !r.ok)
  if (failed.length > 0) {
    console.log(`\n${failed.length} suite(s) failed: ${failed.map((r) => r.name).join(', ')}`)
    process.exitCode = 1
  }
}

main()
