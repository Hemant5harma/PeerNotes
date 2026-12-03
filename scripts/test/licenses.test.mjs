// Unit tests for scripts/licenses.mjs (registered in scripts/test-all.js as
// the `test:licenses` suite).
//
//   node --test scripts/test/licenses.test.mjs
//
// Covers every behaviour of the licence tooling: SPDX
// expression evaluation (OR/AND/WITH, copyleft blocked, dual licence accepted,
// dev-only ignored, missing licence blocked), the production-dependency walk
// (nested node_modules resolution, optional vs required, @peernotes/* skipped),
// deterministic notice generation, owned package.json metadata, the placeholder
// domain, stray non-Apache licence files, home-directory path detection, and
// the root LICENSE hash. One cross-check test compares the walked package set
// for packages/shared against `npm ls --all --omit=dev --json`.
//
// Fake package trees are built in a throwaway temp directory and removed when
// the tests finish. Fixture strings that must not appear literally in this file
// (home-directory paths, the placeholder domain) are assembled from parts so
// that the repository scans the script itself powers never flag this test.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import {
  APACHE2_SHA256,
  checkManifestMetadata,
  checkOwnedMetadata,
  checkRootLicenceFiles,
  collectAllPackages,
  collectOwnedRoots,
  dependencyLicenceProblems,
  diffNotices,
  evaluateLicense,
  exceptionMatches,
  findHomePaths,
  findPlaceholderDomain,
  isMetadataFile,
  generateNotices,
  isApacheLicenceText,
  isLicenceFileName,
  renderNotices,
  resolvePackageDir,
  strayLicenceProblems,
  walkProduction
} from '../licenses.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO = path.resolve(HERE, '..', '..')

const ALLOWED = [
  'MIT',
  'Apache-2.0',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'ISC',
  '0BSD',
  'CC0-1.0',
  'OFL-1.1',
  'Unlicense',
  'Python-2.0',
  'BlueOak-1.0.0',
  'CC-BY-4.0'
]
const EMPTY_ALLOW_LIST = { allowed: ALLOWED, exceptions: [], vendored: [] }

// Assembled from parts: this test file must not itself contain the placeholder
// domain or a matchable home-directory path.
const PLACEHOLDER_DOMAIN = ['peernotes', 'invalid'].join('.')
const WIN_HOME = ['C:', 'Users', 'alice', 'x'].join('\\')
const GITBASH_HOME = ['', 'c', 'Users', 'bob', 'x'].join('/')
const MAC_HOME = ['', 'Users', 'bob', 'x'].join('/')
const POSIX_HOME = ['', 'home', 'bob', 'x'].join('/')

// ---------------------------------------------------------------------------
// tiny fake-package-tree helpers
// ---------------------------------------------------------------------------

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'peernotes-licenses-'))
}

function writeJson(dir, fields) {
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify(fields, null, 2))
}

function writeText(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text)
}

function nm(root, name) {
  return path.join(root, 'node_modules', name)
}

// A root whose production tree is: a@1.0.0 (deps: c@1.0.0 nested), c@2.0.0
// (hoisted), and a dev-only b@1.0.0 with a GPL licence.
function buildFakeRoot(dir) {
  writeJson(dir, {
    name: 'fake-root',
    version: '1.0.0',
    license: 'Apache-2.0',
    dependencies: { a: '1.0.0', c: '2.0.0' },
    devDependencies: { b: '1.0.0' }
  })
  writeJson(nm(dir, 'a'), {
    name: 'a',
    version: '1.0.0',
    license: 'MIT',
    dependencies: { c: '1.0.0' }
  })
  writeText(path.join(nm(dir, 'a'), 'LICENSE'), 'MIT license text for a\n')
  writeJson(path.join(nm(dir, 'a'), 'node_modules', 'c'), {
    name: 'c',
    version: '1.0.0',
    license: 'Apache-2.0'
  })
  writeJson(nm(dir, 'c'), { name: 'c', version: '2.0.0', license: 'MIT' })
  writeJson(nm(dir, 'b'), { name: 'b', version: '1.0.0', license: 'GPL-3.0' })
  writeText(path.join(nm(dir, 'b'), 'LICENSE'), 'GNU GENERAL PUBLIC LICENSE\n')
  return dir
}

// ---------------------------------------------------------------------------
// SPDX expression evaluation
// ---------------------------------------------------------------------------

test('SPDX OR accepts a dual licence when one branch is allowed', () => {
  const verdict = evaluateLicense('(BSD-3-Clause OR GPL-2.0)', ALLOWED)
  assert.equal(verdict.ok, true)
  assert.equal(verdict.reason, 'BSD-3-Clause')
  assert.equal(evaluateLicense('GPL-2.0 OR MIT', ALLOWED).ok, true)
  assert.equal(evaluateLicense('(MIT OR CC0-1.0) OR Apache-2.0', ALLOWED).ok, true)
})

test('SPDX AND passes only when every branch is allowed', () => {
  assert.equal(evaluateLicense('MIT AND Apache-2.0', ALLOWED).ok, true)
  const blocked = evaluateLicense('MIT AND GPL-3.0', ALLOWED)
  assert.equal(blocked.ok, false)
  assert.match(blocked.reason, /GPL-3\.0/)
  assert.equal(evaluateLicense('(MIT AND BSD-2-Clause) AND (ISC OR GPL-2.0)', ALLOWED).ok, true)
})

test('SPDX WITH treats X WITH Y as X', () => {
  const verdict = evaluateLicense('Apache-2.0 WITH LLVM-exception', ALLOWED)
  assert.equal(verdict.ok, true)
  const blocked = evaluateLicense('GPL-2.0 WITH Classpath-exception-2.0', ALLOWED)
  assert.equal(blocked.ok, false)
})

test('copyleft licences are blocked, including with a trailing plus', () => {
  for (const id of ['GPL-3.0', 'AGPL-3.0', 'LGPL-2.1', 'SSPL-1.0', 'GPL-2.0+']) {
    const verdict = evaluateLicense(id, ALLOWED)
    assert.equal(verdict.ok, false, `${id} must be blocked`)
    assert.match(verdict.reason, /not on the allow-list/)
  }
  assert.equal(evaluateLicense('MIT+', ALLOWED).ok, true)
})

test('licence ids are case-insensitive', () => {
  assert.equal(evaluateLicense('mit', ALLOWED).ok, true)
  assert.equal(evaluateLicense('apache-2.0', ALLOWED).ok, true)
})

test('missing, UNLICENSED and custom licences are blocked', () => {
  assert.equal(evaluateLicense('', ALLOWED).ok, false)
  assert.equal(evaluateLicense(undefined, ALLOWED).ok, false)
  const unlicensed = evaluateLicense('UNLICENSED', ALLOWED)
  assert.equal(unlicensed.ok, false)
  const see = evaluateLicense('SEE LICENSE IN LICENSE', ALLOWED)
  assert.equal(see.ok, false)
  assert.match(see.reason, /SEE LICENSE IN/)
  // The Unlicence is a real licence and is allowed; only UNLICENSED is not.
  assert.equal(evaluateLicense('Unlicense', ALLOWED).ok, true)
  // Adjacent words without operators do not parse.
  assert.equal(evaluateLicense('MIT License', ALLOWED).ok, false)
})

// ---------------------------------------------------------------------------
// allow-list exceptions
// ---------------------------------------------------------------------------

test('exceptions match by package, version range and declared licence', () => {
  const pakoException = {
    package: 'pako',
    versionRange: '1.0.11',
    license: '(MIT AND Zlib)',
    reason: 'dual permissive licence'
  }
  const khromaException = {
    package: 'khroma',
    versionRange: '2.1.0',
    license: '',
    reason: 'no licence field, MIT licence file'
  }
  const pako = { name: 'pako', version: '1.0.11', license: '(MIT AND Zlib)' }
  assert.equal(exceptionMatches(pako, [pakoException]), true)
  assert.equal(exceptionMatches({ ...pako, version: '1.1.0' }, [pakoException]), false)
  assert.equal(exceptionMatches({ ...pako, version: '1.1.0' }, [{ ...pakoException, versionRange: '*' }]), true)
  assert.equal(exceptionMatches({ ...pako, license: 'MIT' }, [pakoException]), false)
  // A package with no declared licence matches the empty-string exception.
  assert.equal(exceptionMatches({ name: 'khroma', version: '2.1.0', license: '' }, [khromaException]), true)
  assert.equal(exceptionMatches({ name: 'khroma', version: '2.1.0', license: 'MIT' }, [khromaException]), false)
})

test('dependency licence problems list unallow-listed packages', () => {
  const deps = [
    { name: 'fine', version: '1.0.0', license: 'MIT' },
    { name: 'dual', version: '2.0.0', license: '(BSD-3-Clause OR GPL-2.0)' },
    { name: 'viral', version: '3.0.0', license: 'GPL-3.0' },
    { name: 'custom', version: '4.0.0', license: 'SEE LICENSE IN LICENSE' },
    { name: 'excepted', version: '5.0.0', license: 'PSF-2.0' }
  ]
  const allowList = {
    allowed: ALLOWED,
    exceptions: [{ package: 'excepted', versionRange: '*', license: 'PSF-2.0', reason: 'same as Python-2.0' }],
    vendored: []
  }
  const problems = dependencyLicenceProblems(deps, allowList)
  assert.deepEqual(problems.map((p) => `${p.name}@${p.version}`).sort(), ['custom@4.0.0', 'viral@3.0.0'])
})

// ---------------------------------------------------------------------------
// production dependency walk
// ---------------------------------------------------------------------------

test('the walk resolves nested node_modules and ignores dev-only dependencies', () => {
  const dir = buildFakeRoot(makeTempDir())
  try {
    const { packages, errors } = walkProduction(dir)
    assert.equal(errors.length, 0)
    const keys = [...packages.keys()].sort()
    // c@1.0.0 comes from a/node_modules (nested), c@2.0.0 from the root
    // node_modules; dev-only b is absent.
    assert.deepEqual(keys, ['a@1.0.0', 'c@1.0.0', 'c@2.0.0'])
    assert.equal(packages.get('b@1.0.0'), undefined)
    // ...and had it been walked, its licence would have failed the policy:
    assert.equal(evaluateLicense('GPL-3.0', ALLOWED).ok, false)
    // The walked set passes the allow-list cleanly (dev-only scenario).
    assert.deepEqual(dependencyLicenceProblems([...packages.values()], EMPTY_ALLOW_LIST), [])
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('missing optional dependencies are skipped, missing required ones are errors', () => {
  const dir = makeTempDir()
  try {
    writeJson(dir, {
      name: 'fake-opt',
      version: '1.0.0',
      license: 'Apache-2.0',
      dependencies: { needed: '1.0.0' },
      optionalDependencies: { missing: '1.0.0', '@peernotes/core': 'file:../core' }
    })
    writeJson(nm(dir, 'needed'), { name: 'needed', version: '1.0.0', license: 'MIT' })
    const { packages, errors } = walkProduction(dir)
    assert.deepEqual([...packages.keys()], ['needed@1.0.0'])
    assert.equal(errors.length, 0) // missing optional skipped silently

    const dir2 = makeTempDir()
    try {
      writeJson(dir2, {
        name: 'fake-req',
        version: '1.0.0',
        license: 'Apache-2.0',
        dependencies: { gone: '1.0.0' }
      })
      const { packages, errors: errs } = walkProduction(dir2)
      assert.equal(packages.size, 0)
      assert.equal(errs.length, 1)
      assert.equal(errs[0].name, 'gone')
    } finally {
      fs.rmSync(dir2, { recursive: true, force: true })
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('unresolvable internal @peernotes packages are skipped by the walk', () => {
  const dir = makeTempDir()
  try {
    writeJson(dir, {
      name: 'fake-server',
      version: '1.0.0',
      license: 'Apache-2.0',
      dependencies: { '@peernotes/core': 'file:../core', '@peernotes/mcp': 'file:../mcp', sodium: '1.0.0' }
    })
    writeJson(nm(dir, 'sodium'), { name: 'sodium', version: '1.0.0', license: 'MIT' })
    const { packages } = walkProduction(dir)
    assert.deepEqual([...packages.keys()], ['sodium@1.0.0'])
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('an app that lists only an internal package still gets that package dependencies', () => {
  const dir = makeTempDir()
  try {
    writeJson(dir, {
      name: 'fake-app',
      version: '1.0.0',
      license: 'Apache-2.0',
      dependencies: { '@peernotes/core': '*' }
    })
    // The workspace link: node_modules/@peernotes/core is a directory holding the owned manifest.
    writeJson(nm(dir, '@peernotes/core'), {
      name: '@peernotes/core',
      version: '1.0.0',
      license: 'Apache-2.0',
      dependencies: { sodium: '1.0.0', '@peernotes/mcp': '*' }
    })
    writeJson(nm(dir, '@peernotes/mcp'), {
      name: '@peernotes/mcp',
      version: '1.0.0',
      license: 'Apache-2.0',
      dependencies: { zod: '1.0.0' }
    })
    writeJson(nm(dir, 'sodium'), { name: 'sodium', version: '1.0.0', license: 'MIT' })
    writeJson(nm(dir, 'zod'), { name: 'zod', version: '1.0.0', license: 'MIT' })
    const { packages, errors } = walkProduction(dir)
    assert.deepEqual([...packages.keys()].sort(), ['sodium@1.0.0', 'zod@1.0.0'])
    assert.equal(errors.length, 0)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
// notice generation
// ---------------------------------------------------------------------------

test('notice generation is deterministic (fake tree, rendered twice)', () => {
  const dir = buildFakeRoot(makeTempDir())
  try {
    const withUsedBy = (result) => [...result.packages.values()].map((p) => ({ ...p, usedBy: ['root'] }))
    const first = walkProduction(dir)
    const second = walkProduction(dir)
    const rendered1 = renderNotices(withUsedBy(first), EMPTY_ALLOW_LIST, dir)
    const rendered2 = renderNotices(withUsedBy(second), EMPTY_ALLOW_LIST, dir)
    assert.equal(rendered1, rendered2)
    assert.match(rendered1, /^# Third-party licence notices\n/)
    assert.ok(rendered1.endsWith('\n'), 'must end with a newline')
    assert.ok(!rendered1.endsWith('\n\n'), 'must end with exactly one newline')
    assert.ok(!rendered1.includes('\r'), 'must use LF line endings only')
    assert.match(rendered1, /### a@1\.0\.0/)
    assert.match(rendered1, /- Used by: root/)
    assert.match(rendered1, /```text\nMIT license text for a\n```/)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('notice generation over the real repository is deterministic', () => {
  const first = generateNotices(REPO)
  const second = generateNotices(REPO)
  assert.equal(first.content, second.content)
  assert.ok(first.packages.size > 100, `expected a real dependency tree, got ${first.packages.size}`)
  assert.deepEqual(first.errors, [])
})

test('an out-of-date or missing THIRD_PARTY_LICENSES.md is reported', () => {
  const generated = '# Third-party licence notices\nsame\n'
  assert.equal(diffNotices(generated, generated), null)
  assert.equal(diffNotices(generated, generated.replace('\r\n', '\n')), null)
  const stale = diffNotices(generated, '# Third-party licence notices\nold\n')
  assert.equal(stale.category, 'notices')
  assert.match(stale.message, /out of date, run `npm run licenses`/)
  const missing = diffNotices(generated, null)
  assert.match(missing.message, /missing, run `npm run licenses`/)
})

// ---------------------------------------------------------------------------
// owned package.json metadata
// ---------------------------------------------------------------------------

const GOOD_MANIFEST = {
  name: '@peernotes/x',
  version: '1.0.0',
  license: 'Apache-2.0',
  author: 'The PeerNotes Authors',
  repository: { type: 'git', url: 'git+https://github.com/Hemant5harma/PeerNotes.git' },
  bugs: { url: 'https://github.com/Hemant5harma/PeerNotes/issues' },
  homepage: 'https://github.com/Hemant5harma/PeerNotes#readme'
}

test('owned package.json metadata policy', () => {
  assert.deepEqual(checkManifestMetadata(GOOD_MANIFEST, JSON.stringify(GOOD_MANIFEST)), [])

  const noLicense = { ...GOOD_MANIFEST }
  delete noLicense.license
  assert.match(
    checkManifestMetadata(noLicense, JSON.stringify(noLicense)).join('\n'),
    /"license" must be "Apache-2\.0" \(found no field\)/
  )

  const wrongLicense = { ...GOOD_MANIFEST, license: 'MIT' }
  assert.match(
    checkManifestMetadata(wrongLicense, JSON.stringify(wrongLicense)).join('\n'),
    /"license" must be "Apache-2\.0" \(found "MIT"\)/
  )

  const wrongAuthor = { ...GOOD_MANIFEST, author: 'Someone Else' }
  assert.match(
    checkManifestMetadata(wrongAuthor, JSON.stringify(wrongAuthor)).join('\n'),
    /"author" must be "The PeerNotes Authors"/
  )

  for (const field of ['repository', 'bugs', 'homepage']) {
    const broken = { ...GOOD_MANIFEST }
    delete broken[field]
    const problems = checkManifestMetadata(broken, JSON.stringify(broken))
    assert.match(
      problems.join('\n'),
      new RegExp(
        `"${field === 'repository' ? 'repository.url' : field === 'bugs' ? 'bugs.url' : 'homepage'}" is missing`
      )
    )
  }

  // Placeholder domain in an owned manifest is rejected.
  const text = JSON.stringify(GOOD_MANIFEST).replace('PeerNotes#readme', PLACEHOLDER_DOMAIN)
  const problems = checkManifestMetadata({ ...GOOD_MANIFEST }, text)
  assert.match(problems.join('\n'), new RegExp(`placeholder domain "${PLACEHOLDER_DOMAIN}"`))
})

test('the real owned package.json files pass the metadata policy', () => {
  assert.equal(collectOwnedRoots(REPO).length, 8)
  assert.deepEqual(checkOwnedMetadata(REPO), [])
})

// ---------------------------------------------------------------------------
// placeholder domain scan
// ---------------------------------------------------------------------------

test('placeholder domain detection reports file line numbers', () => {
  const text = [
    'intro',
    `contact at ${PLACEHOLDER_DOMAIN} today`,
    'nothing here',
    `also ${PLACEHOLDER_DOMAIN} twice`
  ].join('\n')
  const hits = findPlaceholderDomain(text)
  assert.deepEqual(hits, [
    { line: 2, match: PLACEHOLDER_DOMAIN },
    { line: 4, match: PLACEHOLDER_DOMAIN }
  ])
  assert.deepEqual(findPlaceholderDomain('clean file\nno placeholders'), [])
})

// ---------------------------------------------------------------------------
// home-directory path scan
// ---------------------------------------------------------------------------

test('home-directory paths are detected with concrete user names', () => {
  const text = [
    'start of line: ' + WIN_HOME,
    'quoted ' + JSON.stringify(POSIX_HOME),
    'p=' + GITBASH_HOME,
    '(' + MAC_HOME + ')',
    'backtick `' + WIN_HOME + '`'
  ].join('\n')
  const hits = findHomePaths(text)
  assert.deepEqual(
    hits.map((h) => h.line),
    [1, 2, 3, 4, 5]
  )
  assert.equal(hits[0].match, ['C:', 'Users', 'alice'].join('\\') + '\\')
  assert.equal(hits[1].match, ['', 'home', 'bob', ''].join('/'))
  assert.equal(hits[2].match, ['', 'c', 'Users', 'bob', ''].join('/'))
  assert.equal(hits[3].match, ['', 'Users', 'bob', ''].join('/'))
})

test('placeholders and URLs are not home-directory paths', () => {
  const winPlaceholder = ['C:', 'Users', '<user>', 'x'].join('\\')
  const posixPlaceholder = ['', 'home', '<name>', 'x'].join('/')
  const text = [
    winPlaceholder,
    posixPlaceholder,
    'https://example.com/Users/x',
    'docs at https://example.com/home/x',
    'drive relative: Users/alice'
  ].join('\n')
  assert.deepEqual(findHomePaths(text), [])
})

// ---------------------------------------------------------------------------
// stray licence files
// ---------------------------------------------------------------------------

test('licence file names are recognised', () => {
  for (const name of ['LICENSE', 'license', 'licence', 'LICENSE.txt', 'license.md', 'COPYING', 'COPYING.LESSER']) {
    assert.equal(isLicenceFileName(name), true, name)
  }
  for (const name of [
    'README.md',
    'NOTICE',
    'licenses.mjs',
    'licenses.allow.json',
    'licenses.test.mjs',
    'THIRD_PARTY_LICENSES.md'
  ]) {
    assert.equal(isLicenceFileName(name), false, name)
  }
})

test('stray non-Apache licence files are flagged, the root licence and licenses/ are not', () => {
  const apache = fs.readFileSync(path.join(REPO, 'LICENSE'), 'utf8')
  const mit = 'The MIT License (MIT)\n\nCopyright (c) 2026 Someone\n'
  const files = {
    LICENSE: apache,
    'licenses/OFL-1.1.txt': 'SIL OPEN FONT LICENSE Version 1.1\n',
    'apps/mobile/LICENSE': mit,
    'docs/LICENSE.md': mit,
    'apps/x/license.txt': apache, // Apache text outside the root still passes
    'README.md': 'not a licence',
    'deleted-in-worktree': null
  }
  const problems = strayLicenceProblems(Object.keys(files), (p) => files[p])
  assert.deepEqual(problems.map((p) => p.message.split(':')[0]).sort(), ['apps/mobile/LICENSE', 'docs/LICENSE.md'])
  assert.equal(problems[0].category, 'stray-licence')
})

// ---------------------------------------------------------------------------
// root licence, notice and trademark files
// ---------------------------------------------------------------------------

test('the root LICENSE hash matches the canonical Apache-2.0 text', () => {
  const hash = crypto
    .createHash('sha256')
    .update(fs.readFileSync(path.join(REPO, 'LICENSE')))
    .digest('hex')
  assert.equal(hash, APACHE2_SHA256)
  assert.equal(isApacheLicenceText(fs.readFileSync(path.join(REPO, 'LICENSE'), 'utf8')), true)
  assert.equal(isApacheLicenceText('The MIT License (MIT)\n'), false)
})

test('checkRootLicenceFiles passes on the repository and fails on a bad tree', () => {
  assert.deepEqual(checkRootLicenceFiles(REPO), [])

  const bad = makeTempDir()
  try {
    fs.writeFileSync(path.join(bad, 'LICENSE'), 'not the Apache licence\n')
    fs.writeFileSync(path.join(bad, 'NOTICE'), 'PeerNotes\n')
    fs.writeFileSync(path.join(bad, 'TRADEMARKS.md'), 'trademarks\n')
    const problems = checkRootLicenceFiles(bad)
    assert.equal(problems.length, 1)
    assert.match(problems[0].message, /LICENSE is missing or not the canonical Apache-2\.0/)
  } finally {
    fs.rmSync(bad, { recursive: true, force: true })
  }

  const noNotice = makeTempDir()
  try {
    fs.copyFileSync(path.join(REPO, 'LICENSE'), path.join(noNotice, 'LICENSE'))
    fs.copyFileSync(path.join(REPO, 'TRADEMARKS.md'), path.join(noNotice, 'TRADEMARKS.md'))
    const problems = checkRootLicenceFiles(noNotice)
    assert.equal(problems.length, 1)
    assert.match(problems[0].message, /NOTICE is missing/)
  } finally {
    fs.rmSync(noNotice, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
// cross-check against npm ls
// ---------------------------------------------------------------------------

test('walk matches npm ls --all --omit=dev for packages/shared', { timeout: 120000 }, () => {
  const rootDir = path.join(REPO, 'packages', 'shared')
  const walked = new Set(
    [...walkProduction(rootDir, REPO).packages.values()]
      .map((p) => p.name)
      .filter((name) => !name.startsWith('@peernotes/'))
  )

  const args =
    process.platform === 'win32'
      ? ['/d', '/s', '/c', 'npm ls --all --omit=dev --json']
      : ['ls', '--all', '--omit=dev', '--json']
  const npm = spawnSync(process.platform === 'win32' ? 'cmd.exe' : 'npm', args, {
    cwd: rootDir,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024
  })
  const start = npm.stdout.indexOf('{')
  assert.ok(start !== -1, `npm ls produced no JSON (status ${npm.status}):\n${npm.stdout}\n${npm.stderr}`)
  // npm ls may exit non-zero and still print a usable tree; parse regardless.
  const tree = JSON.parse(npm.stdout.slice(start))
  const listed = new Set()
  const collect = (deps) => {
    for (const [name, info] of Object.entries(deps || {})) {
      // npm ls lists installed packages that nothing depends on as top-level
      // "extraneous" entries (e.g. sharp's optional @img/sharp-wasm32 that npm
      // installs on Windows). They are not part of this tree.
      if (info && info.extraneous) continue
      if (!name.startsWith('@peernotes/')) listed.add(name)
      collect(info && info.dependencies)
    }
  }
  collect(tree.dependencies)
  assert.deepEqual([...walked].sort(), [...listed].sort())
})

// ---------------------------------------------------------------------------
// usedBy bookkeeping
// ---------------------------------------------------------------------------

test('collectAllPackages records which owned roots use each package', () => {
  const roots = collectOwnedRoots(REPO).map((r) => r.rel)
  assert.deepEqual(roots, [
    'root',
    'packages/core',
    'packages/editor',
    'packages/mcp',
    'packages/server',
    'packages/shared',
    'apps/desktop',
    'apps/mobile'
  ])
  const { packages } = collectAllPackages(REPO)
  const zod = [...packages.values()].find((p) => p.name === 'zod' && p.version === '4.6.7')
  assert.ok(zod, 'zod@4.6.7 must be in the merged tree')
  assert.deepEqual([...zod.usedBy].sort(), [
    'apps/desktop',
    'apps/mobile',
    'packages/mcp',
    'packages/server',
    'packages/shared'
  ])
})

// A workspace repository: packages/one and apps/two, with `shared` and `hoisted-dep`
// hoisted to <repo>/node_modules and a different `shared` nested in apps/two.
function buildFakeWorkspaceRepo(repo) {
  writeJson(repo, { name: 'fake-repo', private: true, workspaces: ['packages/*', 'apps/*'] })
  writeJson(path.join(repo, 'packages', 'one'), {
    name: 'one',
    version: '1.0.0',
    license: 'Apache-2.0',
    dependencies: { shared: '1.0.0', 'hoisted-dep': '1.0.0' },
    devDependencies: { 'dev-only': '1.0.0' }
  })
  writeJson(path.join(repo, 'apps', 'two'), {
    name: 'two',
    version: '1.0.0',
    license: 'Apache-2.0',
    dependencies: { shared: '2.0.0', 'hoisted-dep': '1.0.0' }
  })
  writeJson(nm(repo, 'shared'), { name: 'shared', version: '1.0.0', license: 'MIT', dependencies: { leaf: '1.0.0' } })
  writeJson(nm(repo, 'leaf'), { name: 'leaf', version: '1.0.0', license: 'MIT' })
  writeJson(nm(repo, 'hoisted-dep'), { name: 'hoisted-dep', version: '1.0.0', license: 'ISC' })
  writeJson(nm(repo, 'dev-only'), { name: 'dev-only', version: '1.0.0', license: 'GPL-3.0' })
  writeJson(nm(path.join(repo, 'apps', 'two'), 'shared'), { name: 'shared', version: '2.0.0', license: 'MIT' })
  return repo
}

test('a workspace resolves its own node_modules first, then the hoisted root', () => {
  const repo = buildFakeWorkspaceRepo(makeTempDir())
  try {
    const one = path.join(repo, 'packages', 'one')
    const two = path.join(repo, 'apps', 'two')
    assert.equal(resolvePackageDir(one, 'shared', repo), nm(repo, 'shared'))
    assert.equal(resolvePackageDir(two, 'shared', repo), nm(two, 'shared'))
    assert.equal(resolvePackageDir(two, 'hoisted-dep', repo), nm(repo, 'hoisted-dep'))
    // Never climbs above the stop directory.
    assert.equal(resolvePackageDir(one, 'shared', one), null)
  } finally {
    fs.rmSync(repo, { recursive: true, force: true })
  }
})

test('collectAllPackages walks hoisted workspaces and attributes usedBy per workspace', () => {
  const repo = buildFakeWorkspaceRepo(makeTempDir())
  try {
    const { packages, errors } = collectAllPackages(repo)
    assert.deepEqual(errors, [])
    assert.deepEqual([...packages.keys()].sort(), ['hoisted-dep@1.0.0', 'leaf@1.0.0', 'shared@1.0.0', 'shared@2.0.0'])
    assert.deepEqual(packages.get('hoisted-dep@1.0.0').usedBy, ['packages/one', 'apps/two'])
    assert.deepEqual(packages.get('shared@1.0.0').usedBy, ['packages/one'])
    assert.deepEqual(packages.get('leaf@1.0.0').usedBy, ['packages/one'])
    assert.deepEqual(packages.get('shared@2.0.0').usedBy, ['apps/two'])
    assert.equal(packages.get('dev-only@1.0.0'), undefined)
  } finally {
    fs.rmSync(repo, { recursive: true, force: true })
  }
})

test('placeholder scan covers metadata/config files only, not prose docs', () => {
  for (const p of [
    'package.json',
    'apps/desktop/package.json',
    'apps/mobile/app.json',
    'apps/desktop/electron-builder.yml',
    '.github/workflows/ci.yaml'
  ]) {
    assert.equal(isMetadataFile(p), true, p)
  }
  for (const p of [
    'README.md',
    'docs/guide/example.md',
    'docs/plans/x/design.md',
    'apps/desktop/src/App.tsx',
    'package.json.bak'
  ]) {
    assert.equal(isMetadataFile(p), false, p)
  }
})
