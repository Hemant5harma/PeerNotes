import test from 'node:test'
import { findBash } from './find-bash.mjs'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, readdir, writeFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn, spawnSync } from 'node:child_process'
import { createServer } from 'node:http'
import { releaseChecksums } from '../release-checksums.mjs'

const bashCmd = findBash() ?? 'bash'
const root = fileURLToPath(new URL('../../', import.meta.url))
const version = '9.9.9'
const assets = {
  nsis: `PeerNotes-${version}-x64.exe`,
  deb: `peernotes_${version}_amd64.deb`,
  pacman: `peernotes-${version}-x86_64.pacman`,
  appimage: `PeerNotes-${version}-x86_64.AppImage`,
  arm64: `PeerNotes-${version}-mac-arm64.zip`,
  x86_64: `PeerNotes-${version}-mac-x64.zip`
}
const forward = (value) => value.replaceAll('\\', '/')
const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('PEERNOTES_')))

// Let Windows PowerShell 5.1 construct its own module path for Get-FileHash
// when the test runner inherited PowerShell 7's modules.
if (process.platform === 'win32') {
  for (const key of Object.keys(cleanEnv)) {
    if (key.toLowerCase() === 'psmodulepath') delete cleanEnv[key]
  }
}

for (const [file, dir] of [
  ['scripts/install.sh', 'apps/desktop'],
  ['scripts/install-server.sh', 'packages/server']
]) {
  test(`${file} pins the ${dir} version as its default`, async () => {
    const { version } = JSON.parse(await readFile(path.join(root, dir, 'package.json'), 'utf8'))
    const installer = await readFile(path.join(root, file), 'utf8')
    const pinned = installer.match(/^VERSION="\$\{PEERNOTES_VERSION:-([^}]+)\}"$/m)?.[1]
    assert.equal(pinned, version)
  })
}

async function fixture(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'peernotes installers '))
  t.after(() => rm(dir, { recursive: true, force: true }))
  for (const name of Object.values(assets)) await writeFile(path.join(dir, name), `fake asset: ${name}\n`)
  await releaseChecksums(dir)
  for (const name of ['home', 'tmp']) await mkdir(path.join(dir, name))
  for (const distro of ['ubuntu', 'arch', 'fedora']) await writeFile(path.join(dir, distro), `ID=${distro}\n`)
  return dir
}

function bash(dir, { distro = 'ubuntu', osName = 'Linux', arch = 'x86_64', args = [], from = dir } = {}) {
  const options = {
    cwd: root,
    encoding: 'utf8',
    timeout: 15000,
    input: '',
    env: {
      ...cleanEnv,
      HOME: forward(path.join(dir, 'home')),
      TMPDIR: forward(path.join(dir, 'tmp')),
      PEERNOTES_OS_RELEASE: forward(path.join(dir, distro)),
      PEERNOTES_UNAME_S: osName,
      PEERNOTES_UNAME_M: arch
    }
  }
  const argv = ['--dry-run', '--from', forward(from), '--version', version, ...args]
  return spawnSync(bashCmd, ['scripts/install.sh', ...argv], options)
}

function plan(result, method, asset, checksum = 'ok', status = 0) {
  assert.equal(result.error, undefined, String(result.error))
  assert.equal(result.status, status, result.stdout + result.stderr)
  const lines = result.stdout.split(/\r?\n/).filter((line) => /^(method|asset|checksum)=/.test(line))
  assert.deepEqual(lines, [`method=${method}`, `asset=${asset}`, `checksum=${checksum}`])
}

for (const [distro, method] of [
  ['ubuntu', 'deb'],
  ['arch', 'pacman'],
  ['fedora', 'appimage']
]) {
  test(`Bash selects ${method} for ${distro} and dry-run writes nothing outside its cleaned temp dir`, async (t) => {
    const dir = await fixture(t)
    plan(bash(dir, { distro }), method, assets[method])
    assert.deepEqual(await readdir(path.join(dir, 'home')), [])
    assert.deepEqual(await readdir(path.join(dir, 'tmp')), [])
  })
}

for (const arch of ['arm64', 'x86_64']) {
  test(`Darwin ${arch} selects its macOS zip without installing`, async (t) => {
    const dir = await fixture(t)
    plan(bash(dir, { osName: 'Darwin', arch }), 'mac', assets[arch])
    assert.deepEqual(await readdir(path.join(dir, 'home')), [])
    assert.deepEqual(await readdir(path.join(dir, 'tmp')), [])
  })
}

test('ID_LIKE, explicit method, and a local file select the Linux package', async (t) => {
  const dir = await fixture(t)
  await writeFile(path.join(dir, 'fedora'), 'ID=custom\nID_LIKE="ubuntu debian"\nVERSION=42\n')
  plan(bash(dir, { distro: 'fedora' }), 'deb', assets.deb)
  await writeFile(path.join(dir, 'fedora'), 'ID=custom\nID_LIKE="arch linux"\n')
  plan(bash(dir, { distro: 'fedora' }), 'pacman', assets.pacman)
  plan(bash(dir, { args: ['--method', 'appimage'] }), 'appimage', assets.appimage)
  plan(bash(dir, { from: path.join(dir, assets.pacman) }), 'pacman', assets.pacman)
})

test('Bash rejects a mismatch, prints both hashes and preserves the local source', async (t) => {
  const dir = await fixture(t)
  const sums = await readFile(path.join(dir, 'SHA256SUMS'), 'utf8')
  const expected = sums
    .split('\n')
    .find((line) => line.endsWith(`  ${assets.deb}`))
    .slice(0, 64)
  await writeFile(path.join(dir, assets.deb), 'corrupted')
  const result = bash(dir)
  plan(result, 'deb', assets.deb, 'mismatch', 1)
  assert.ok(result.stderr.includes(`expected=${expected}`))
  assert.match(result.stderr, /actual=[a-f0-9]{64}/)
  assert.equal(await readFile(path.join(dir, assets.deb), 'utf8'), 'corrupted')
  assert.deepEqual(await readdir(path.join(dir, 'tmp')), [])
})

test('Bash rejects a missing entry even with --yes', async (t) => {
  const dir = await fixture(t)
  const sums = await readFile(path.join(dir, 'SHA256SUMS'), 'utf8')
  await writeFile(
    path.join(dir, 'SHA256SUMS'),
    sums
      .split('\n')
      .filter((line) => !line.endsWith(`  ${assets.deb}`))
      .join('\n')
  )
  const result = bash(dir, { args: ['--yes'] })
  plan(result, 'deb', assets.deb, 'missing', 1)
  assert.match(result.stderr, /expected=missing actual=[a-f0-9]{64}/)
})

test('an unverified local file needs explicit --yes, even in a dry run', async (t) => {
  const dir = await fixture(t)
  await rm(path.join(dir, 'SHA256SUMS'))
  const denied = bash(dir)
  plan(denied, 'deb', assets.deb, 'unverified', 1)
  assert.match(denied.stderr, /WARNING:.*unverified/)
  plan(bash(dir, { args: ['--yes'] }), 'deb', assets.deb, 'unverified')
})

test('Bash rejects unsupported CPUs, operating systems, and cross-platform methods', async (t) => {
  const dir = await fixture(t)
  for (const overrides of [
    { arch: 'aarch64' },
    { osName: 'Darwin', arch: 'i386' },
    { osName: 'FreeBSD' },
    { args: ['--method', 'mac'] }
  ]) {
    const result = bash(dir, overrides)
    assert.equal(result.status, 1, result.stdout + result.stderr)
  }
})

test('piping the script to bash is safe and uninstall dry-run preserves data and the app', async (t) => {
  const dir = await fixture(t)
  const input = await readFile(path.join(root, 'scripts/install.sh'), 'utf8')
  const result = spawnSync(bashCmd, ['-s', '--', '--dry-run', '--from', forward(dir), '--version', version], {
    cwd: root,
    encoding: 'utf8',
    timeout: 15000,
    input,
    env: {
      ...cleanEnv,
      PEERNOTES_UNAME_S: 'Darwin',
      PEERNOTES_UNAME_M: 'arm64',
      TMPDIR: forward(path.join(dir, 'tmp'))
    }
  })
  plan(result, 'mac', assets.arm64)
  const app = path.join(dir, 'home', 'Applications', 'PeerNotes.app')
  await mkdir(app, { recursive: true })
  await writeFile(path.join(app, 'kept'), 'old app')
  const uninstall = bash(dir, { osName: 'Darwin', arch: 'arm64', args: ['--uninstall', '--yes'] })
  assert.equal(uninstall.status, 0, uninstall.stderr)
  assert.equal(await readFile(path.join(app, 'kept'), 'utf8'), 'old app')
})

test('bash -n accepts the script', () => {
  const result = spawnSync(bashCmd, ['-n', 'scripts/install.sh'], {
    cwd: root,
    encoding: 'utf8',
    timeout: 10000,
    input: ''
  })
  assert.equal(result.status, 0, result.stderr)
})

const powershell = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', 'exit 0'], {
  encoding: 'utf8',
  timeout: 15000,
  input: ''
})
test('PowerShell 5.1 parser and fixture dry-runs verify before any NSIS launch', async (t) => {
  if (powershell.error?.code === 'ENOENT') return t.skip('powershell is not on PATH')
  assert.equal(powershell.status, 0, powershell.stderr)
  const parsed = spawnSync(
    'powershell',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      "$tokens = $null; $errors = $null; [System.Management.Automation.Language.Parser]::ParseFile((Join-Path (Get-Location) 'scripts/install.ps1'), [ref]$tokens, [ref]$errors) | Out-Null; if ($errors.Count) { $errors | Out-String | Write-Error; exit 1 }"
    ],
    { cwd: root, encoding: 'utf8', timeout: 15000, input: '' }
  )
  assert.equal(parsed.status, 0, parsed.stderr)
  const dir = await fixture(t)
  const exe = path.join(dir, assets.nsis)
  const run = (extra = {}) =>
    spawnSync(
      'powershell',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', 'scripts/install.ps1'],
      {
        cwd: root,
        encoding: 'utf8',
        timeout: 15000,
        input: '',
        env: {
          ...cleanEnv,
          TEMP: path.join(dir, 'tmp'),
          TMP: path.join(dir, 'tmp'),
          PEERNOTES_VERSION: version,
          PEERNOTES_FROM: exe,
          PEERNOTES_DRY_RUN: '1',
          ...extra
        }
      }
    )
  plan(run(), 'nsis', assets.nsis)
  plan(run({ PEERNOTES_FROM: dir }), 'nsis', assets.nsis)
  await writeFile(exe, 'corrupted')
  const mismatch = run()
  plan(mismatch, 'nsis', assets.nsis, 'mismatch', 1)
  assert.match(mismatch.stderr, /expected=[a-f0-9]{64}\s+actual=[a-f0-9]{64}/)
  await writeFile(path.join(dir, 'SHA256SUMS'), '')
  plan(run(), 'nsis', assets.nsis, 'missing', 1)
  await rm(path.join(dir, 'SHA256SUMS'))
  plan(run(), 'nsis', assets.nsis, 'unverified', 1)
  plan(run({ PEERNOTES_YES: '1' }), 'nsis', assets.nsis, 'unverified')
  assert.deepEqual(await readdir(path.join(dir, 'tmp')), [])
})

function runAsync(command, args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: root, env, windowsHide: true })
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => {
      child.kill()
      reject(new Error(`${command} timed out`))
    }, 15000)
    child.stdin.end()
    child.stdout.on('data', (chunk) => {
      stdout += chunk
    })
    child.stderr.on('data', (chunk) => {
      stderr += chunk
    })
    child.on('error', (error) => {
      clearTimeout(timer)
      reject(error)
    })
    child.on('close', (status) => {
      clearTimeout(timer)
      resolve({ status, stdout, stderr })
    })
  })
}

test('URL downloads require checksums and are deleted after success or rejection', async (t) => {
  const dir = await fixture(t)
  const sums = await readFile(path.join(dir, 'SHA256SUMS'), 'utf8')
  const payloads = new Map([['/SHA256SUMS', sums]])
  for (const name of [assets.deb, assets.nsis]) payloads.set(`/${name}`, await readFile(path.join(dir, name)))
  const server = createServer((request, response) => {
    const body = payloads.get(request.url)
    response.writeHead(body === undefined ? 404 : 200)
    response.end(body)
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  t.after(() => new Promise((resolve) => server.close(resolve)))
  const url = `http://127.0.0.1:${server.address().port}`
  const env = {
    ...cleanEnv,
    HOME: forward(path.join(dir, 'home')),
    TMPDIR: forward(path.join(dir, 'tmp')),
    TEMP: path.join(dir, 'tmp'),
    TMP: path.join(dir, 'tmp'),
    PEERNOTES_UNAME_S: 'Linux',
    PEERNOTES_UNAME_M: 'x86_64',
    PEERNOTES_OS_RELEASE: forward(path.join(dir, 'ubuntu')),
    PEERNOTES_VERSION: version,
    PEERNOTES_RELEASE_URL: url,
    PEERNOTES_DRY_RUN: '1',
    PEERNOTES_YES: '1'
  }
  const commands = [[bashCmd, ['scripts/install.sh', '--dry-run', '--version', version, '--from', url, '--yes'], 'deb']]
  if (!powershell.error && powershell.status === 0) {
    commands.push([
      'powershell',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', 'scripts/install.ps1'],
      'nsis'
    ])
  }
  for (const [command, args, method] of commands) {
    const name = assets[method]
    const original = payloads.get(`/${name}`)
    payloads.set('/SHA256SUMS', sums)
    plan(await runAsync(command, args, env), method, name)
    payloads.set(`/${name}`, 'corrupted download')
    plan(await runAsync(command, args, env), method, name, 'mismatch', 1)
    assert.deepEqual(await readdir(path.join(dir, 'tmp')), [])
    payloads.set(`/${name}`, original)
    payloads.set(
      '/SHA256SUMS',
      sums
        .split('\n')
        .filter((line) => !line.endsWith(`  ${name}`))
        .join('\n')
    )
    plan(await runAsync(command, args, env), method, name, 'missing', 1)
    payloads.delete('/SHA256SUMS')
    plan(await runAsync(command, args, env), method, name, 'missing', 1)
    assert.deepEqual(await readdir(path.join(dir, 'tmp')), [])
  }
  assert.deepEqual(await readdir(path.join(dir, 'home')), [])
})

test('D7 asset patterns agree across the builder, installers and user guide', async () => {
  const [builder, sh, ps1, guide] = await Promise.all(
    ['apps/desktop/electron-builder.yml', 'scripts/install.sh', 'scripts/install.ps1', 'docs/user/install.md'].map(
      (file) => readFile(path.join(root, file), 'utf8')
    )
  )
  // Fixed file-name contract for the installers.
  const patterns = [
    'PeerNotes-${version}-x64.exe',
    'PeerNotes-${version}-x86_64.AppImage',
    'peernotes_${version}_amd64.deb',
    'peernotes-${version}-x86_64.pacman',
    'PeerNotes-${version}-mac-${arch}.zip'
  ]
  const targetPatterns = Object.fromEntries(
    [...builder.matchAll(/^(\w+):\r?\n {2}artifactName: (.+)\r?$/gm)].map((match) => [match[1], match[2]])
  )
  const shell = sh.replaceAll('${VERSION}', '${version}').replaceAll('${MAC_ARCH}', '${arch}')
  for (const [index, target] of ['nsis', 'appImage', 'deb', 'pacman', 'mac'].entries()) {
    const pattern = patterns[index]
    assert.equal(targetPatterns[target], target === 'nsis' ? pattern.replace('x64', '${arch}') : pattern)
    assert.ok(guide.includes(pattern), `guide is missing ${pattern}`)
    if (target === 'nsis') {
      assert.ok(ps1.includes(pattern), `PowerShell is missing ${pattern}`)
    } else {
      assert.ok(shell.includes(pattern), `Bash is missing ${pattern}`)
    }
  }
  assert.match(builder, /target: zip\r?\n {6}arch: \[arm64, x64\]/)
  assert.match(builder, /identity: null/)
  assert.match(builder, /category: public\.app-category\.productivity/)
})

// Regression: without /currentuser the NSIS assisted installer installed for all
// users under Program Files during a real install test (2026-11-22).
test('install.ps1 forces a per-user NSIS install and uninstall', async () => {
  const ps1 = await readFile(path.join(root, 'scripts/install.ps1'), 'utf8')
  const launches = ps1.split('\n').filter((line) => /Start-Process\s+-FilePath\s+\$(setupExe|uninstallExe)/.test(line))
  assert.equal(launches.length, 2)
  for (const line of launches) assert.match(line, /'\/S', '\/currentuser'/)
})
