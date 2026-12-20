'use strict'

const fs = require('fs')
const path = require('path')

const WORKSPACE_SPECIFIER = '*'
const RELEASED_APPS = new Set(['desktop', 'mobile', 'server'])
const hasRangePrefix = (v) => typeof v === 'string' && (v.startsWith('^') || v.startsWith('~'))

// Every version of `name` the lockfile resolves, including nested copies.
function lockedVersions(lock, name) {
  const found = new Set()
  for (const [key, entry] of Object.entries((lock && lock.packages) || {})) {
    if (!entry || entry.link) continue
    if (key === 'node_modules/' + name || key.endsWith('/node_modules/' + name)) found.add(entry.version)
  }
  return [...found].sort()
}

// Relative import/require specifiers in app sources that bypass the workspace
// packages: a path into packages/, or a path through a "shared" directory (the
// removed src/shared copies). files: { 'apps/x/src/a.ts': 'source text' }.
const SPECIFIER_RE = /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|\bimport\s+)(['"])(\.{1,2}\/[^'"]*)\1/g
function findCopyImports(files) {
  const found = []
  for (const [file, text] of Object.entries(files)) {
    for (const m of text.matchAll(SPECIFIER_RE)) {
      const spec = m[2]
      if (/(^|\/)packages(\/|$)/.test(spec) || /(^|\/)shared(\/|$)/.test(spec)) found.push(file + ': ' + spec)
    }
  }
  return found
}

// Pure check over already-parsed manifests, so tests can pass fixtures.
//   packages: { core, server, ...others } -> parsed package.json
//   lock: parsed root package-lock.json
//   root: parsed root package.json; the shared packages must equal root.version
//   mobileConfig: parsed apps/mobile/app.json (optional); its version must match the mobile package
// Returns a list of human-readable mismatch lines (empty when everything agrees).
function checkVersions({ packages, lock, root, mobileConfig }) {
  const mismatches = []
  const { core, server } = packages
  const internalNames = new Set(
    Object.values(packages)
      .map((p) => p && p.name)
      .filter(Boolean)
  )

  // 0. Shared packages have the root package's version. Apps are released on their own.
  const rootVersion = root && root.version
  if (!rootVersion) mismatches.push('root package.json has no version')
  for (const [label, pkg] of Object.entries(packages)) {
    if (RELEASED_APPS.has(label)) {
      if (!pkg || !pkg.version) mismatches.push(label + ' package.json has no version')
    } else if (rootVersion && (!pkg || pkg.version !== rootVersion)) {
      mismatches.push(label + ' version: want ' + rootVersion + ' got ' + (pkg && pkg.version))
    }
  }
  if (mobileConfig && mobileConfig.expo.version !== packages.mobile.version) {
    mismatches.push('mobile app.json version: want ' + packages.mobile.version + ' got ' + mobileConfig.expo.version)
  }

  // 1. Internal dependencies are workspace links, never file: paths or pinned versions.
  for (const [label, pkg] of Object.entries(packages)) {
    for (const field of ['dependencies', 'devDependencies', 'optionalDependencies']) {
      for (const [name, spec] of Object.entries((pkg && pkg[field]) || {})) {
        if (internalNames.has(name) && spec !== WORKSPACE_SPECIFIER) {
          mismatches.push(label + ' ' + name + ': want ' + WORKSPACE_SPECIFIER + ' got ' + spec)
        }
      }
    }
  }

  const coreDeps = core.dependencies || {}

  // The server shares core's native sodium-native addon, so it pins the same version.
  const sodiumWant = coreDeps['sodium-native']
  const sodiumGot = (server.dependencies || {})['sodium-native']
  if (sodiumGot !== sodiumWant) mismatches.push('server sodium-native: want ' + sodiumWant + ' got ' + sodiumGot)
  if (hasRangePrefix(sodiumGot)) mismatches.push('server sodium-native has range prefix: ' + sodiumGot)

  // 2. The lockfile resolves each core runtime dependency exactly once, at core's version.
  for (const name of Object.keys(coreDeps)) {
    const versions = lockedVersions(lock, name)
    if (versions.length > 1) {
      mismatches.push('lockfile resolves ' + name + ' more than once: ' + versions.join(', '))
    } else if (versions.length === 1 && versions[0] !== coreDeps[name]) {
      mismatches.push('lockfile ' + name + ': want ' + coreDeps[name] + ' got ' + versions[0])
    } else if (versions.length === 0) {
      mismatches.push('lockfile does not resolve ' + name)
    }
  }

  return mismatches
}

const SOURCE_RE = /\.(?:[cm]?js|[cm]?ts|jsx|tsx)$/

function collectAppSources(root) {
  const files = {}
  const walk = (dir) => {
    if (!fs.existsSync(dir)) return
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name)
      if (ent.isDirectory()) {
        if (ent.name !== 'node_modules' && ent.name !== 'generated') walk(full)
      } else if (SOURCE_RE.test(ent.name)) {
        files[path.relative(root, full).split(path.sep).join('/')] = fs.readFileSync(full, 'utf8')
      }
    }
  }
  for (const app of ['desktop', 'mobile']) {
    for (const sub of ['src', 'main', 'backend']) walk(path.join(root, 'apps', app, sub))
  }
  return files
}

function main() {
  const root = path.join(__dirname, '..')
  const read = (...p) => JSON.parse(fs.readFileSync(path.join(root, ...p), 'utf8'))
  const lockPath = path.join(root, 'package-lock.json')
  const rels = {
    core: ['packages', 'core'],
    shared: ['packages', 'shared'],
    editor: ['packages', 'editor'],
    mcp: ['packages', 'mcp'],
    server: ['packages', 'server'],
    desktop: ['apps', 'desktop'],
    mobile: ['apps', 'mobile']
  }
  const packages = {}
  for (const [label, rel] of Object.entries(rels)) {
    const file = path.join(root, ...rel, 'package.json')
    if (!fs.existsSync(file)) {
      console.error(rel.join('/') + '/package.json must exist')
      process.exit(1)
    }
    packages[label] = read(...rel, 'package.json')
  }
  if (!fs.existsSync(lockPath)) {
    console.error('package-lock.json must exist at the repository root (run `npm install`)')
    process.exit(1)
  }

  const mismatches = checkVersions({
    packages,
    lock: read('package-lock.json'),
    root: read('package.json'),
    mobileConfig: read('apps', 'mobile', 'app.json')
  })
  for (const line of findCopyImports(collectAppSources(root))) {
    mismatches.push('app imports a package or copy by relative path: ' + line)
  }
  if (mismatches.length) {
    console.error('Version mismatches:')
    for (const line of mismatches) console.error('  ' + line)
    process.exit(1)
  }
  console.log(
    'Shared package versions, workspace links, server sodium-native pin, single-version lockfile resolution of core dependencies and no relative package imports in the apps verified'
  )
}

if (require.main === module) main()

module.exports = { checkVersions, lockedVersions, findCopyImports }
