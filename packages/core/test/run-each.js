const { spawn } = require('child_process')
const fs = require('fs')
const path = require('path')

const TEST_DIR = __dirname
const TIMEOUT_MS = Number(process.env.CORE_TEST_TIMEOUT_MS) || 10 * 60 * 1000

// Locate the brittle-node runner the same way `npm test` (`brittle-node test/all.js`)
// does: resolve brittle's `brittle-node` bin and run it with the current `node`.
// Using node + the bin's JS entry (instead of the .bin shim) works on Windows and
// Linux without shell quoting or .cmd/.sh differences.
function resolveRunner() {
  let pkgPath
  try {
    pkgPath = require.resolve('brittle/package.json')
  } catch (err) {
    throw new Error(`cannot resolve "brittle" (is packages/core installed?): ${err.message}`, { cause: err })
  }
  const pkg = require(pkgPath)
  const bin = pkg.bin && (typeof pkg.bin === 'string' ? pkg.bin : pkg.bin['brittle-node'])
  if (!bin) throw new Error('brittle package.json does not declare a "brittle-node" bin')
  return path.join(path.dirname(pkgPath), bin)
}

function listTestFiles() {
  return fs
    .readdirSync(TEST_DIR)
    .filter((f) => f.endsWith('.test.js'))
    .sort()
}

function runFile(runner, file) {
  return new Promise((resolve) => {
    const start = Date.now()
    // Pass the bare filename with cwd set to the test dir: brittle's CLI globs its
    // file arguments and cannot resolve an absolute Windows path (backslashes).
    const child = spawn(process.execPath, [runner, file], { cwd: TEST_DIR, stdio: ['ignore', 'pipe', 'pipe'] })

    let out = ''
    let finished = false

    const finish = (result) => {
      if (finished) return
      finished = true
      clearTimeout(timer)
      resolve({ file, duration: Date.now() - start, output: out, ...result })
    }

    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      finish({ status: 'TIMEOUT' })
    }, TIMEOUT_MS)

    child.stdout.on('data', (d) => {
      out += d
    })
    child.stderr.on('data', (d) => {
      out += d
    })

    child.on('error', (err) => finish({ status: 'ERROR', message: err.message }))
    child.on('close', (code) => finish({ status: code === 0 ? 'PASS' : 'FAIL', code }))
  })
}

function tail(text, lines) {
  const all = text.split(/\r?\n/).filter((l) => l !== '')
  return all.slice(-lines).join('\n')
}

async function main() {
  const runner = resolveRunner()
  const files = listTestFiles()
  const results = []

  for (const file of files) {
    const r = await runFile(runner, file)
    results.push(r)
    const dur = (r.duration / 1000).toFixed(1).padStart(6) + 's'
    const note =
      r.status === 'FAIL'
        ? ` (exit ${r.code})`
        : r.status === 'ERROR'
          ? ` (${r.message})`
          : r.status === 'TIMEOUT'
            ? ` (>${(TIMEOUT_MS / 60000).toFixed(0)}m)`
            : ''
    console.log(`${r.status.padEnd(7)} ${file.padEnd(32)} ${dur}${note}`)
  }

  const by = (s) => results.filter((r) => r.status === s).length
  const failed = results.filter((r) => r.status !== 'PASS')

  console.log('')
  console.log(
    `summary: ${results.length} files, ${by('PASS')} passed, ${by('FAIL')} failed, ${by('TIMEOUT')} timed out, ${by('ERROR')} errored`
  )

  for (const r of failed) {
    console.log(`\n---- ${r.file} (${r.status}) ----`)
    console.log(tail(r.output, 40))
  }

  if (failed.length > 0) process.exitCode = 1
}

main().catch((err) => {
  console.error('run-each: ' + err.message)
  process.exitCode = 1
})
