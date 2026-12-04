// Builds the server release bundle.
//   npm run pack:server   (or: node scripts/pack-server.mjs)
// Stages packages/{core,shared,mcp,server} (minus tests and caches),
// the root package.json and package-lock.json, the package.json of every other
// workspace (npm needs them all to exist), the root LICENSE and
// install-server.sh, then tars them to
// release/server/peernotes-server-<version>.tar.gz with a `sha256sum -c`
// compatible .sha256 sidecar. The version comes from packages/server/package.json.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const PACKAGES = ['core', 'shared', 'mcp', 'server']
// Workspaces the server does not use: only their package.json is shipped.
const MANIFEST_ONLY = ['packages/editor', 'apps/desktop', 'apps/mobile']
const OUT_DIR = path.join(ROOT, 'release', 'server')

// Directory basenames never shipped, wherever they appear in a package.
const SKIP_DIRS = new Set(['node_modules', 'test', 'tests', 'spike', '.git', '.cache', 'coverage'])
// OS/cache files never shipped.
const SKIP_FILES = new Set(['.DS_Store', 'Thumbs.db'])
const LOG_FILE_RE = /\.(log)$/i

function fail(message) {
  console.error(message)
  process.exit(1)
}

// fs.cpSync filter: false skips a file, or a whole directory subtree.
function shipFile(src) {
  const base = path.basename(src)
  return !(SKIP_DIRS.has(base) || SKIP_FILES.has(base) || LOG_FILE_RE.test(base))
}

function sha256OfFile(file) {
  const hash = crypto.createHash('sha256')
  hash.update(fs.readFileSync(file))
  return hash.digest('hex')
}

function main() {
  const serverPkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'packages', 'server', 'package.json'), 'utf8'))
  const tarName = `peernotes-server-${serverPkg.version}.tar.gz`
  const tarball = path.join(OUT_DIR, tarName)
  const sidecar = `${tarball}.sha256`

  fs.mkdirSync(OUT_DIR, { recursive: true })
  // Start clean for this version; a stale half-written bundle must never survive.
  fs.rmSync(tarball, { force: true })
  fs.rmSync(sidecar, { force: true })

  // Put the staging dir under OUT_DIR so tar can use relative paths on Windows
  // (an absolute "C:\..." path is misread by tar/cygwin as a remote host).
  const staging = fs.mkdtempSync(path.join(OUT_DIR, 'staging-'))
  // mkdtemp creates 0700 and tar records it as the bundle root, so the
  // installer's /opt/peernotes/app became unreadable by the peernotes user.
  fs.chmodSync(staging, 0o755)
  const stagingRel = path.relative(ROOT, staging).replace(/\\/g, '/')
  try {
    for (const name of PACKAGES) {
      const src = path.join(ROOT, 'packages', name)
      if (!fs.existsSync(src)) fail(`missing package: packages/${name}`)
      fs.cpSync(src, path.join(staging, 'packages', name), { recursive: true, filter: shipFile })
    }
    for (const file of ['package.json', 'package-lock.json']) {
      const src = path.join(ROOT, file)
      if (!fs.existsSync(src)) fail(`missing ${file}`)
      fs.copyFileSync(src, path.join(staging, file))
    }
    for (const rel of MANIFEST_ONLY) {
      const src = path.join(ROOT, rel, 'package.json')
      if (!fs.existsSync(src)) fail(`missing ${rel}/package.json`)
      fs.mkdirSync(path.join(staging, rel), { recursive: true })
      fs.copyFileSync(src, path.join(staging, rel, 'package.json'))
    }
    const license = path.join(ROOT, 'LICENSE')
    if (fs.existsSync(license)) fs.copyFileSync(license, path.join(staging, 'LICENSE'))
    const installer = path.join(ROOT, 'scripts', 'install-server.sh')
    if (fs.existsSync(installer)) fs.copyFileSync(installer, path.join(staging, 'install-server.sh'))

    const tarRel = path.relative(ROOT, tarball).replace(/\\/g, '/')
    const tar = spawnSync('tar', ['-czf', tarRel, '-C', stagingRel, '.'], {
      cwd: ROOT,
      stdio: ['ignore', 'ignore', 'inherit']
    })
    if (tar.error) fail(`tar could not be run: ${tar.error.message}`)
    if (tar.status !== 0) fail(`tar exited with status ${tar.status}`)

    // `sha256sum -c` format: hash, two spaces, file name.
    fs.writeFileSync(sidecar, `${sha256OfFile(tarball)}  ${tarName}\n`, 'utf8')
  } finally {
    fs.rmSync(staging, { recursive: true, force: true })
  }

  console.log(path.relative(ROOT, tarball))
  console.log(path.relative(ROOT, sidecar))
}

main()
