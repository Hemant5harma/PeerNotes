// Tests for scripts/gen-release-manifest.mjs, covering every scenario of the
// "Release manifest generated from build artifacts" requirement.
//   node --test scripts/test/gen-release-manifest.test.mjs
//
// Builds fixture directories of small fake artifacts (a few bytes each) in
// os.tmpdir() at test time and runs the CLI through child_process. All --out
// files go into the temp directories; nothing is ever written into apps/.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

import { matchArtifact } from '../gen-release-manifest.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const SCRIPT = path.join(ROOT, 'scripts', 'gen-release-manifest.mjs')
const VERSION = '0.1.0'

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'peernotes-release-manifest-'))
}

// Writes `bytes` to dir/relative (creating parent folders) and returns what the
// manifest should say about the file: its base name, exact byte size and the
// SHA-256 of exactly those bytes.
function writeArtifact(dir, relative, bytes) {
  const file = path.join(dir, relative)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, bytes)
  return {
    file: path.basename(relative),
    size: Buffer.from(bytes).length,
    sha256: crypto.createHash('sha256').update(bytes).digest('hex')
  }
}

function runCli(args, cwd = ROOT) {
  return spawnSync(process.execPath, [SCRIPT, ...args], { cwd, encoding: 'utf8' })
}

test('matchArtifact recognises every pattern and rejects unknown file names', () => {
  assert.deepEqual(matchArtifact('PeerNotes-0.1.0-x64.exe'), {
    platform: 'windows',
    kind: 'installer',
    label: 'Windows installer',
    version: '0.1.0',
    order: 0
  })
  assert.deepEqual(matchArtifact('PeerNotes-0.1.0-x86_64.AppImage'), {
    platform: 'linux',
    kind: 'appimage',
    label: 'AppImage',
    version: '0.1.0',
    order: 1
  })
  assert.deepEqual(matchArtifact('peernotes_0.1.0_amd64.deb'), {
    platform: 'linux',
    kind: 'deb',
    label: 'Debian / Ubuntu (.deb)',
    version: '0.1.0',
    order: 2
  })
  assert.deepEqual(matchArtifact('peernotes-0.1.0-x86_64.pacman'), {
    platform: 'linux',
    kind: 'pacman',
    label: 'Arch (.pacman)',
    version: '0.1.0',
    order: 3
  })
  assert.deepEqual(matchArtifact('PeerNotes-0.1.0.apk'), {
    platform: 'android',
    kind: 'apk',
    label: 'Android APK',
    version: '0.1.0',
    order: 4
  })
  assert.deepEqual(matchArtifact('peernotes-server-0.1.0.tar.gz'), {
    platform: 'server',
    kind: 'server',
    label: 'Server (tar.gz)',
    version: '0.1.0',
    order: 5
  })
  // Whatever version the name carries is captured; the caller compares it.
  assert.equal(matchArtifact('PeerNotes-0.2.0-x64.exe').version, '0.2.0')
  // Blockmaps, update feeds and unpacked build folder contents must not match.
  assert.equal(matchArtifact('PeerNotes-0.1.0-x64.exe.blockmap'), null)
  assert.equal(matchArtifact('latest.yml'), null)
  assert.equal(matchArtifact('PeerNotes.exe'), null)
  assert.equal(matchArtifact('PeerNotes-0.1.0.apk.sig'), null)
})

test('CLI turns artifacts into a manifest and reports unknown files as skipped', (t) => {
  const dir = makeTempDir()
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const outDir = makeTempDir()
  t.after(() => fs.rmSync(outDir, { recursive: true, force: true }))

  const exe = writeArtifact(dir, 'PeerNotes-0.1.0-x64.exe', 'fake windows installer')
  const appimage = writeArtifact(dir, path.join('linux', 'PeerNotes-0.1.0-x86_64.AppImage'), 'fake appimage')
  const deb = writeArtifact(dir, path.join('linux', 'peernotes_0.1.0_amd64.deb'), 'fake deb')
  const pacman = writeArtifact(dir, path.join('linux', 'peernotes-0.1.0-x86_64.pacman'), 'fake pacman')
  const apk = writeArtifact(dir, 'PeerNotes-0.1.0.apk', 'fake apk')
  writeArtifact(dir, 'latest.yml', 'electron-builder update feed')
  writeArtifact(dir, 'PeerNotes-0.1.0-x64.exe.blockmap', 'delta update data')

  const baseUrl = 'https://dl.example.test/peernotes/v{version}'
  const out = path.join(outDir, 'nested', 'out', 'releases.json') // parent dirs must be created
  const run = runCli(['--dir', dir, '--version', VERSION, '--base-url', baseUrl, '--out', out])
  assert.equal(run.status, 0, `CLI failed:\nstdout:\n${run.stdout}\nstderr:\n${run.stderr}`)

  // Unknown files are named on stdout and left out; the run still succeeds.
  assert.ok(run.stdout.includes('skipped: latest.yml'), `stdout must list latest.yml as skipped:\n${run.stdout}`)
  assert.ok(
    run.stdout.includes('skipped: PeerNotes-0.1.0-x64.exe.blockmap'),
    `stdout must list the blockmap as skipped:\n${run.stdout}`
  )

  const text = fs.readFileSync(out, 'utf8')
  const manifest = JSON.parse(text)
  assert.equal(manifest.version, VERSION)
  assert.match(manifest.generated, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
  assert.equal(manifest.baseUrl, 'https://dl.example.test/peernotes/v0.1.0')

  // One entry per artifact, ordered windows, then linux (AppImage, deb,
  // pacman), then android — the pattern table order.
  assert.deepEqual(
    manifest.artifacts.map((a) => [a.platform, a.kind, a.label, a.file]),
    [
      ['windows', 'installer', 'Windows installer', 'PeerNotes-0.1.0-x64.exe'],
      ['linux', 'appimage', 'AppImage', 'PeerNotes-0.1.0-x86_64.AppImage'],
      ['linux', 'deb', 'Debian / Ubuntu (.deb)', 'peernotes_0.1.0_amd64.deb'],
      ['linux', 'pacman', 'Arch (.pacman)', 'peernotes-0.1.0-x86_64.pacman'],
      ['android', 'apk', 'Android APK', 'PeerNotes-0.1.0.apk']
    ]
  )

  // Exact byte size, SHA-256 of the bytes written, URL from --base-url.
  const expected = new Map([exe, appimage, deb, pacman, apk].map((a) => [a.file, a]))
  for (const entry of manifest.artifacts) {
    const artifact = expected.get(entry.file)
    assert.ok(artifact, `unexpected manifest entry: ${entry.file}`)
    assert.equal(entry.size, artifact.size, `${entry.file}: size`)
    assert.equal(entry.sha256, artifact.sha256, `${entry.file}: sha256`)
    assert.equal(
      entry.url,
      `https://dl.example.test/peernotes/v0.1.0/${encodeURIComponent(entry.file)}`,
      `${entry.file}: url`
    )
  }

  // Pretty JSON (two-space indent) with a trailing newline and documented key order.
  assert.ok(text.endsWith('\n'), 'manifest must end with a newline')
  assert.equal(text, JSON.stringify(manifest, null, 2) + '\n')

  // Skipped files are absent from the manifest.
  assert.ok(!text.includes('latest.yml'), 'latest.yml must not appear in the manifest')
  assert.ok(!text.includes('.blockmap'), 'the blockmap must not appear in the manifest')
})

test('CLI derives the base URL from the repository URL when --base-url is absent', (t) => {
  const dir = makeTempDir()
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))

  writeArtifact(dir, 'PeerNotes-0.1.0-x64.exe', 'fake windows installer')

  // Mirror the script's fallback: the root package.json repository URL with
  // `git+` and `.git` stripped.
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
  const repository = typeof pkg.repository === 'string' ? pkg.repository : pkg.repository.url
  const template = `${repository.replace(/^git\+/, '').replace(/\.git$/, '')}/releases/download/v{version}`
  const expected = template.replaceAll('{version}', VERSION)

  const out = path.join(dir, 'out', 'releases.json')
  const run = runCli(['--dir', dir, '--version', VERSION, '--out', out])
  assert.equal(run.status, 0, `CLI failed:\nstdout:\n${run.stdout}\nstderr:\n${run.stderr}`)
  const manifest = JSON.parse(fs.readFileSync(out, 'utf8'))
  assert.equal(manifest.baseUrl, expected)
  assert.equal(manifest.artifacts[0].url, `${expected}/PeerNotes-0.1.0-x64.exe`)
})

// The website moved to its own repository, so without --out the manifest goes to
// releases.json in the current directory, never into a folder of this repository.
test('CLI writes releases.json in the current directory when --out is absent', (t) => {
  const dir = makeTempDir()
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const artifacts = path.join(dir, 'artifacts')
  writeArtifact(artifacts, 'PeerNotes-0.1.0-x64.exe', 'fake windows installer')

  const run = runCli(['--dir', artifacts, '--version', VERSION], dir)
  assert.equal(
    run.status,
    0,
    `CLI failed:
stdout:
${run.stdout}
stderr:
${run.stderr}`
  )
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'releases.json'), 'utf8'))
  assert.equal(manifest.artifacts.length, 1)
  assert.ok(!fs.existsSync(path.join(ROOT, 'apps', 'website')), 'nothing may be written into apps/website')
})

test('CLI refuses mismatched versions, names the files and writes nothing', (t) => {
  const dir = makeTempDir()
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))

  writeArtifact(dir, 'PeerNotes-0.1.0-x64.exe', 'fake windows installer')
  writeArtifact(dir, 'PeerNotes-0.2.0.apk', 'other-version apk')

  const out = path.join(dir, 'nested', 'out', 'releases.json')
  const run = runCli(['--dir', dir, '--version', VERSION, '--out', out])
  assert.equal(run.status, 1, `CLI must fail on a version mismatch:\nstdout:\n${run.stdout}\nstderr:\n${run.stderr}`)
  assert.ok(run.stderr.includes('PeerNotes-0.2.0.apk'), `error must name the file:\n${run.stderr}`)
  assert.ok(run.stderr.includes('0.2.0'), `error must name the file's version:\n${run.stderr}`)
  assert.equal(fs.existsSync(out), false, 'no manifest may be written on a version mismatch')
})

test('CLI exits 1 on a directory with no recognized artifacts', (t) => {
  const dir = makeTempDir() // exists and is empty
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))

  const out = path.join(dir, 'out', 'releases.json')
  const run = runCli(['--dir', dir, '--version', VERSION, '--out', out])
  assert.equal(run.status, 1, 'an empty artifact dir must exit 1')
  assert.ok(run.stderr.trim().length > 0, 'a clear error message is required')
  assert.match(run.stderr, /artifact/i)
  assert.equal(fs.existsSync(out), false, 'no manifest may be written')
})
