// Generates THIRD_PARTY_LICENSES.md from the installed production dependencies
// of every package and app owned by this repository, and enforces the
// dependency licence policy.
//
//   node scripts/licenses.mjs           regenerate THIRD_PARTY_LICENSES.md
//   node scripts/licenses.mjs --check   exit 1 when the notices, dependency
//                                       licences, owned package metadata or the
//                                       tracked file tree violate the policy
//
// Uses Node built-ins only (fs, path, child_process, url, crypto), needs no
// network, and produces deterministic output: no timestamps, stable code-unit
// sorting, LF line endings and a trailing newline, so `--check` is a pure diff
// and an unchanged dependency tree produces no diff.
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url))

// The repository root (parent of scripts/). Overridable for tests.
export const REPO_ROOT = path.resolve(SCRIPT_DIR, '..')

// sha256 of the canonical Apache-2.0 text from apache.org/licenses/LICENSE-2.0.txt.
export const APACHE2_SHA256 = 'cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30'

// Built piece by piece so this script does not contain the literal placeholder
// domain that its own repo scan looks for.
const PLACEHOLDER_DOMAIN = ['peernotes', 'invalid'].join('.')

// File names that carry a package's licence / notice text.
const LICENCE_FILE_RE = /^(licen[cs]e|copying)(\..*)?$/i
const NOTICE_FILE_RE = /^notice(\..*)?$/i

// npm's naming convention for prebuilt platform binaries, e.g. the per-OS
// optionalDependencies of lightningcss or @expo/modules-macros. Only one
// variant per OS is ever installed, so listing them would make the generated
// notices differ between Windows and Linux; the parent package that declares
// them (same project, same licence) is always listed, so no project is lost.
const PLATFORM_BINARY_RE =
  /-(aix|android|darwin|freebsd|linux|openbsd|sunos|win32)-(arm|arm64|ia32|loong64|mips|mips64el|ppc64|riscv64|s390x|x64)(-(gnu|musl|msvc))?$/

// Binary extensions that the repo text scans skip.
const BINARY_EXT_RE = /\.(png|jpe?g|jks|ico|apk|gif|webp|woff2?|ttf|otf)$/i

// ---------------------------------------------------------------------------
// small helpers
// ---------------------------------------------------------------------------

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

function readFileOrNull(root, relPath) {
  try {
    return fs.readFileSync(path.join(root, relPath), 'utf8')
  } catch {
    return null // not checked out, deleted from the worktree, unreadable, ...
  }
}

function codeUnitSort(a, b) {
  return a < b ? -1 : a > b ? 1 : 0
}

// All generated text uses LF line endings only, including licence texts that
// packages ship with CRLF, so the output is byte-identical on every platform.
function toLf(text) {
  return text.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
}

// ---------------------------------------------------------------------------
// allow-list
// ---------------------------------------------------------------------------

export function readAllowList(repoRoot) {
  try {
    return readJson(path.join(repoRoot, 'scripts', 'licenses.allow.json'))
  } catch {
    return null
  }
}

export function validateAllowList(allowList, repoRoot) {
  const problems = []
  if (!allowList || typeof allowList !== 'object') {
    return [{ category: 'allow-list', message: 'scripts/licenses.allow.json is missing or not a JSON object' }]
  }
  if (!Array.isArray(allowList.allowed) || allowList.allowed.some((id) => typeof id !== 'string')) {
    problems.push({ category: 'allow-list', message: '"allowed" must be an array of SPDX licence ids' })
  }
  if (!Array.isArray(allowList.exceptions)) {
    problems.push({ category: 'allow-list', message: '"exceptions" must be an array' })
  } else {
    for (const e of allowList.exceptions) {
      if (!e || typeof e !== 'object') {
        problems.push({ category: 'allow-list', message: 'every exception must be an object' })
        continue
      }
      const label = `"${e.package || '?'}"`
      if (typeof e.package !== 'string' || !e.package)
        problems.push({ category: 'allow-list', message: `exception ${label}: "package" must be a non-empty string` })
      if (e.versionRange !== '*' && (typeof e.versionRange !== 'string' || !e.versionRange))
        problems.push({
          category: 'allow-list',
          message: `exception for "${e.package}": "versionRange" must be "*" or an exact version`
        })
      if (typeof e.license !== 'string')
        problems.push({
          category: 'allow-list',
          message: `exception for "${e.package}": "license" must be a string (the declared licence, or "" when the package declares none)`
        })
      if (typeof e.reason !== 'string' || !e.reason.trim())
        problems.push({
          category: 'allow-list',
          message: `exception for "${e.package}": "reason" must be a non-empty string`
        })
    }
  }
  if (!Array.isArray(allowList.vendored)) {
    problems.push({ category: 'allow-list', message: '"vendored" must be an array' })
  } else if (repoRoot) {
    for (const v of allowList.vendored) {
      if (!v || typeof v !== 'object') {
        problems.push({ category: 'allow-list', message: 'every vendored entry must be an object' })
        continue
      }
      for (const field of ['path', 'name', 'license', 'copyright', 'licenseFile']) {
        if (typeof v[field] !== 'string' || !v[field])
          problems.push({
            category: 'allow-list',
            message: `vendored entry "${v.name || v.path || '?'}": "${field}" must be a non-empty string`
          })
      }
      if (typeof v.path === 'string' && v.path && !fs.existsSync(path.join(repoRoot, v.path)))
        problems.push({
          category: 'allow-list',
          message: `vendored entry "${v.name}": asset "${v.path}" does not exist`
        })
      if (typeof v.licenseFile === 'string' && v.licenseFile && !fs.existsSync(path.join(repoRoot, v.licenseFile)))
        problems.push({
          category: 'allow-list',
          message: `vendored entry "${v.name}": licence file "${v.licenseFile}" does not exist`
        })
    }
  }
  return problems
}

// ---------------------------------------------------------------------------
// SPDX expression evaluation
// ---------------------------------------------------------------------------

// Tokenises an SPDX expression: identifiers, parentheses and the AND/OR/WITH
// operators (case-insensitive). Everything that is not one of those becomes a
// licence-id token.
function tokenizeSpdx(expr) {
  const tokens = []
  let i = 0
  while (i < expr.length) {
    const ch = expr[i]
    if (/\s/.test(ch)) {
      i++
      continue
    }
    if (ch === '(') {
      tokens.push({ type: 'lparen' })
      i++
      continue
    }
    if (ch === ')') {
      tokens.push({ type: 'rparen' })
      i++
      continue
    }
    let j = i
    while (j < expr.length && !/[\s()]/.test(expr[j])) j++
    const word = expr.slice(i, j)
    const upper = word.toUpperCase()
    if (upper === 'AND') tokens.push({ type: 'and' })
    else if (upper === 'OR') tokens.push({ type: 'or' })
    else if (upper === 'WITH') tokens.push({ type: 'with' })
    else tokens.push({ type: 'id', value: word })
    i = j
  }
  return tokens
}

// Recursive-descent parse: or := and (OR and)* ; and := with (AND with)* ;
// with := primary (WITH id)* ; primary := '(' or ')' | id. Returns null when
// the expression is not a well-formed SPDX expression.
function parseSpdx(tokens) {
  let pos = 0
  const peek = () => tokens[pos]

  function parsePrimary() {
    const t = peek()
    if (!t) return null
    if (t.type === 'lparen') {
      pos++
      const inner = parseOr()
      if (!inner || !peek() || peek().type !== 'rparen') return null
      pos++
      return inner
    }
    if (t.type === 'id') {
      pos++
      return { type: 'id', value: t.value }
    }
    return null
  }

  function parseWith() {
    let node = parsePrimary()
    if (!node) return null
    while (peek() && peek().type === 'with') {
      pos++
      // `X WITH Y` is evaluated as X: the exception clause adds no rights.
      const exception = parsePrimary()
      if (!exception) return null
    }
    return node
  }

  function parseAnd() {
    let node = parseWith()
    if (!node) return null
    while (peek() && peek().type === 'and') {
      pos++
      const right = parseWith()
      if (!right) return null
      node = { type: 'and', left: node, right }
    }
    return node
  }

  function parseOr() {
    let node = parseAnd()
    if (!node) return null
    while (peek() && peek().type === 'or') {
      pos++
      const right = parseAnd()
      if (!right) return null
      node = { type: 'or', left: node, right }
    }
    return node
  }

  const tree = parseOr()
  if (!tree || pos !== tokens.length) return null
  return tree
}

const COPYLEFT_RE = /^(AGPL|GPL|LGPL|SSPL|GFDL|EUPL|CDDL|CPL|IPL|MPL|EPL|OSL)-/i

function evalId(rawId, allowedUpper) {
  const id = rawId.replace(/\+$/, '')
  if (allowedUpper.has(id.toUpperCase())) return { ok: true, reason: id }
  if (COPYLEFT_RE.test(id)) return { ok: false, reason: `copyleft licence "${id}" is not on the allow-list` }
  return { ok: false, reason: `licence "${id}" is not on the allow-list` }
}

function evalNode(node, allowedUpper) {
  if (node.type === 'id') return evalId(node.value, allowedUpper)
  const left = evalNode(node.left, allowedUpper)
  if (node.type === 'or') {
    if (left.ok) return left
    const right = evalNode(node.right, allowedUpper)
    return right.ok ? right : left
  }
  // AND
  const right = evalNode(node.right, allowedUpper)
  if (left.ok && right.ok) return { ok: true, reason: `${left.reason} AND ${right.reason}` }
  return left.ok ? right : left
}

// Pure SPDX licence-expression evaluation against an allow-list of ids.
//   evaluateLicense('(BSD-3-Clause OR GPL-2.0)', allowed) -> ok (BSD-3-Clause)
//   evaluateLicense('MIT AND GPL-3.0', allowed)           -> not ok
//   evaluateLicense('Apache-2.0 WITH LLVM-exception')      -> ok (WITH is dropped)
// Handles parentheses, case-insensitive ids and trailing '+'. Missing, empty,
// UNLICENSED and 'SEE LICENSE IN …' values are not ok; the caller decides
// whether a named exception covers the package.
export function evaluateLicense(expr, allowed) {
  const allowedUpper = new Set((allowed || []).map((id) => String(id).toUpperCase()))
  const raw = typeof expr === 'string' ? expr.trim() : expr == null ? '' : String(expr).trim()
  if (!raw) return { ok: false, reason: 'missing licence field' }
  if (/^UNLICENSED$/i.test(raw)) return { ok: false, reason: 'declared UNLICENSED' }
  if (/^NONE$/i.test(raw)) return { ok: false, reason: 'declared NONE (no licence)' }
  if (/^SEE LICENSE IN/i.test(raw)) return { ok: false, reason: `custom licence "${raw}"` }
  const tree = parseSpdx(tokenizeSpdx(raw))
  if (!tree) return { ok: false, reason: `unrecognised licence expression "${raw}"` }
  return evalNode(tree, allowedUpper)
}

// ---------------------------------------------------------------------------
// licence metadata normalisation
// ---------------------------------------------------------------------------

// Returns the declared licence of a package.json as a string: modern `license`
// (string or {type}), or the legacy `licenses` array/object joined with " OR ".
// An empty string means "no licence declared".
export function normalizeLicenseField(pkg) {
  const typeOf = (entry) =>
    typeof entry === 'string'
      ? entry
      : entry && typeof entry === 'object' && typeof entry.type === 'string'
        ? entry.type
        : ''
  if (typeof pkg.license === 'string') return pkg.license.trim()
  if (pkg.license && typeof pkg.license === 'object' && typeof pkg.license.type === 'string')
    return pkg.license.type.trim()
  if (typeof pkg.licenses === 'string') return pkg.licenses.trim()
  if (Array.isArray(pkg.licenses)) return pkg.licenses.map(typeOf).filter(Boolean).join(' OR ')
  if (pkg.licenses && typeof pkg.licenses === 'object' && typeof pkg.licenses.type === 'string')
    return pkg.licenses.type.trim()
  return ''
}

function repositoryUrl(pkg) {
  const repo = pkg.repository
  if (!repo) return ''
  if (typeof repo === 'string') return repo
  return typeof repo.url === 'string' ? repo.url : ''
}

// Text of the first file in a package directory matching `re` (sorted for
// determinism), or an empty string.
function firstFileText(pkgDir, entries, re) {
  for (const entry of [...entries].sort(codeUnitSort)) {
    if (!re.test(entry)) continue
    const file = path.join(pkgDir, entry)
    try {
      if (!fs.statSync(file).isFile()) continue
      return fs.readFileSync(file, 'utf8')
    } catch {
      /* keep looking */
    }
  }
  return ''
}

export function readLicenceFiles(pkgDir) {
  let entries
  try {
    entries = fs.readdirSync(pkgDir)
  } catch {
    return { licenseText: '', noticeText: '' }
  }
  return {
    licenseText: toLf(firstFileText(pkgDir, entries, LICENCE_FILE_RE)),
    noticeText: toLf(firstFileText(pkgDir, entries, NOTICE_FILE_RE))
  }
}

// ---------------------------------------------------------------------------
// production dependency walk
// ---------------------------------------------------------------------------

// Resolves `name` the way Node does, starting at `fromDir` and walking up the
// ancestor node_modules directories, but never above `stopDir`. Under npm
// workspaces a workspace resolves through its own node_modules first and then
// the hoisted <repo root>/node_modules, so stopDir is the repository root.
export function resolvePackageDir(fromDir, name, stopDir) {
  let dir = fromDir
  for (;;) {
    const candidate = path.join(dir, 'node_modules', name)
    if (fs.existsSync(path.join(candidate, 'package.json'))) return candidate
    if (path.resolve(dir) === path.resolve(stopDir)) return null // stop at the boundary
    const parent = path.dirname(dir)
    if (parent === dir) return null
    dir = parent
  }
}

// The owned project roots: the repository root itself, every package under
// packages/ and every app under apps/ that has a package.json.
export function collectOwnedRoots(repoRoot) {
  const roots = [{ dir: repoRoot, rel: 'root' }]
  for (const group of ['packages', 'apps']) {
    let entries
    try {
      entries = fs.readdirSync(path.join(repoRoot, group))
    } catch {
      continue
    }
    for (const entry of entries.sort(codeUnitSort)) {
      const dir = path.join(repoRoot, group, entry)
      if (fs.existsSync(path.join(dir, 'package.json'))) roots.push({ dir, rel: `${group}/${entry}` })
    }
  }
  return roots
}

// Walks the production dependency graph (`dependencies` + `optionalDependencies`,
// never devDependencies) of one owned project root. Dedupes by name@version.
// Resolution starts in `rootDir` and may climb to `stopDir` (the repository
// root, where npm hoists workspace dependencies); it defaults to `rootDir`.
// Unresolved optional dependencies are skipped silently; unresolved required
// dependencies are recorded as errors. Internal @peernotes/* packages are not
// listed (their metadata is checked separately as owned packages), but their
// production dependencies are walked as part of the dependent project.
export function walkProduction(rootDir, stopDir = rootDir) {
  const packages = new Map() // "name@version" -> info
  const errors = []
  const walked = new Set()

  let manifest
  try {
    manifest = readJson(path.join(rootDir, 'package.json'))
  } catch {
    return { packages, errors }
  }

  // optionalDependencies entries override same-name entries in dependencies
  // (npm semantics); the resulting list is name-sorted for deterministic order.
  const mergeDeps = (deps, optDeps) => {
    const merged = new Map()
    for (const name of Object.keys(deps || {})) merged.set(name, { name, optional: false })
    for (const name of Object.keys(optDeps || {})) merged.set(name, { name, optional: true })
    return [...merged.values()].sort((a, b) => codeUnitSort(a.name, b.name))
  }

  const visit = (fromDir, depEntries) => {
    for (const { name, optional } of depEntries) {
      if (name.startsWith('@peernotes/')) {
        // Owned workspace package: not listed itself (its metadata is checked as an
        // owned package), but what it ships is shipped by the app that depends on
        // it, so walk its production dependencies as the caller's own.
        const linked = resolvePackageDir(fromDir, name, stopDir)
        if (!linked) continue
        let ownedDir = linked
        try {
          ownedDir = fs.realpathSync(linked)
        } catch {
          // Use the resolved package path if canonicalization fails.
        }
        if (walked.has(ownedDir)) continue
        walked.add(ownedDir)
        let ownedManifest
        try {
          ownedManifest = readJson(path.join(ownedDir, 'package.json'))
        } catch {
          continue
        }
        visit(ownedDir, mergeDeps(ownedManifest.dependencies, ownedManifest.optionalDependencies))
        continue
      }
      // Platform-specific prebuilt binaries are declared as optionalDependencies
      // of their parent package; only one per-OS variant is installed. Skipping
      // them keeps the notices identical on every OS; the parent (same project,
      // same licence) is still listed.
      if (optional && PLATFORM_BINARY_RE.test(name)) continue
      const resolved = resolvePackageDir(fromDir, name, stopDir)
      if (!resolved) {
        if (!optional) errors.push({ name, from: path.relative(rootDir, fromDir) || '.' })
        continue
      }
      let pkg
      try {
        pkg = readJson(path.join(resolved, 'package.json'))
      } catch {
        if (!optional) errors.push({ name, from: path.relative(rootDir, fromDir) || '.' })
        continue
      }
      const key = `${pkg.name || name}@${pkg.version || ''}`
      if (!packages.has(key)) {
        const { licenseText, noticeText } = readLicenceFiles(resolved)
        packages.set(key, {
          name: pkg.name || name,
          version: pkg.version || '',
          license: normalizeLicenseField(pkg),
          repository: repositoryUrl(pkg),
          licenseText,
          noticeText
        })
      }
      if (!walked.has(key)) {
        walked.add(key)
        visit(resolved, mergeDeps(pkg.dependencies, pkg.optionalDependencies))
      }
    }
  }

  visit(rootDir, mergeDeps(manifest.dependencies, manifest.optionalDependencies))
  return { packages, errors }
}

// Walks every owned root and merges the results. Each package records which
// owned roots use it (`usedBy`, deduplicated, in owned-root order).
export function collectAllPackages(repoRoot) {
  const packages = new Map()
  const errors = []
  for (const root of collectOwnedRoots(repoRoot)) {
    const { packages: found, errors: errs } = walkProduction(root.dir, repoRoot)
    for (const err of errs)
      errors.push(`${root.rel}: dependency "${err.name}" (required by ${err.from}) is not installed`)
    for (const [key, info] of found) {
      const existing = packages.get(key)
      if (existing) {
        if (!existing.usedBy.includes(root.rel)) existing.usedBy.push(root.rel)
      } else {
        packages.set(key, { ...info, usedBy: [root.rel] })
      }
    }
  }
  return { packages, errors }
}

// ---------------------------------------------------------------------------
// allow-list enforcement
// ---------------------------------------------------------------------------

// A named exception matches when package and versionRange ("*" or exact) match
// and the exception's `license` equals the package's declared licence string
// ("" matches a package that declares no licence at all).
export function exceptionMatches(dep, exceptions) {
  return (exceptions || []).some(
    (e) =>
      e &&
      typeof e === 'object' &&
      e.package === dep.name &&
      (e.versionRange === '*' || e.versionRange === dep.version) &&
      typeof e.license === 'string' &&
      e.license === dep.license
  )
}

// Packages whose declared licence fails evaluateLicense and is not covered by
// a named exception.
export function dependencyLicenceProblems(packages, allowList) {
  const problems = []
  const allowed = (allowList && allowList.allowed) || []
  const exceptions = (allowList && allowList.exceptions) || []
  for (const dep of packages) {
    const verdict = evaluateLicense(dep.license, allowed)
    if (!verdict.ok && !exceptionMatches(dep, exceptions)) {
      problems.push({
        name: dep.name,
        version: dep.version,
        license: dep.license,
        reason: verdict.reason
      })
    }
  }
  return problems
}

// ---------------------------------------------------------------------------
// notices generation
// ---------------------------------------------------------------------------

function fenceFor(text) {
  return text.includes('```') ? '````' : '```'
}

function renderEntry(dep) {
  const lines = []
  lines.push(`### ${dep.name}@${dep.version}`)
  lines.push('')
  lines.push(`- Licence: ${dep.license || 'UNKNOWN (none declared)'}`)
  lines.push(`- Repository: ${dep.repository || '(not declared)'}`)
  lines.push(`- Used by: ${[...dep.usedBy].sort(codeUnitSort).join(', ')}`)
  lines.push('')
  if (dep.licenseText.trim()) {
    const fence = fenceFor(dep.licenseText)
    lines.push(fence + 'text')
    lines.push(dep.licenseText.trimEnd())
    lines.push(fence)
  } else {
    lines.push('*(the package ships no separate licence file)*')
  }
  if (dep.noticeText.trim()) {
    lines.push('')
    lines.push('Notice text:')
    lines.push('')
    const fence = fenceFor(dep.noticeText)
    lines.push(fence + 'text')
    lines.push(dep.noticeText.trimEnd())
    lines.push(fence)
  }
  lines.push('')
  return lines.join('\n')
}

// Renders the full THIRD_PARTY_LICENSES.md content from collected packages and
// the allow-list (summary table, entries grouped by licence id, vendored assets).
// Deterministic: stable sorting, no dates, LF endings, trailing newline.
export function renderNotices(packages, allowList, repoRoot) {
  const entries = [...packages].sort((a, b) => codeUnitSort(`${a.name}@${a.version}`, `${b.name}@${b.version}`))

  const groups = new Map() // licence id -> entries
  for (const dep of entries) {
    const id = dep.license || 'UNKNOWN'
    if (!groups.has(id)) groups.set(id, [])
    groups.get(id).push(dep)
  }

  const out = []
  out.push('# Third-party licence notices')
  out.push('')
  out.push('This file is generated by `npm run licenses` from the installed production')
  out.push('dependencies of every package and app owned by this repository. Do not edit')
  out.push('it by hand: run `npm run licenses` again after installing or updating')
  out.push('dependencies.')
  out.push('')
  out.push('## Summary')
  out.push('')
  out.push('| Licence | Packages |')
  out.push('| --- | --- |')
  for (const id of [...groups.keys()].sort(codeUnitSort)) {
    out.push(`| ${id} | ${groups.get(id).length} |`)
  }
  out.push('')
  for (const id of [...groups.keys()].sort(codeUnitSort)) {
    out.push(`## ${id}`)
    out.push('')
    for (const dep of groups.get(id)) {
      out.push(renderEntry(dep))
    }
  }

  out.push('## Vendored assets')
  out.push('')
  out.push('Assets bundled with this repository that are not npm packages.')
  out.push('')
  for (const v of (allowList && allowList.vendored) || []) {
    out.push(`### ${v.name} (${v.path})`)
    out.push('')
    out.push(`- Licence: ${v.license}`)
    out.push(`- Copyright: ${v.copyright}`)
    out.push('')
    const text = readFileOrNull(repoRoot, v.licenseFile)
    if (text != null && text.trim()) {
      const licenceText = toLf(text)
      const fence = fenceFor(licenceText)
      out.push(fence + 'text')
      out.push(licenceText.trimEnd())
      out.push(fence)
    } else {
      out.push(`*(licence file "${v.licenseFile}" is missing)*`)
    }
    out.push('')
  }
  // Exactly one trailing newline, LF only.
  return out.join('\n').replace(/\s+$/, '\n')
}

// Walks every owned root and renders THIRD_PARTY_LICENSES.md in memory.
export function generateNotices(repoRoot) {
  const { packages, errors } = collectAllPackages(repoRoot)
  const allowList = readAllowList(repoRoot)
  const content = renderNotices([...packages.values()], allowList || { vendored: [] }, repoRoot)
  return { content, packages, errors, allowList: allowList || { allowed: [], exceptions: [], vendored: [] } }
}

// Compares the regenerated content with the committed file. `committed` is the
// file's text, or null when it does not exist.
export function diffNotices(generated, committed) {
  if (committed == null)
    return { category: 'notices', message: 'THIRD_PARTY_LICENSES.md is missing, run `npm run licenses`' }
  if (generated !== committed.replace(/\r\n/g, '\n'))
    return { category: 'notices', message: 'THIRD_PARTY_LICENSES.md is out of date, run `npm run licenses`' }
  return null
}

// ---------------------------------------------------------------------------
// text scans
// ---------------------------------------------------------------------------

// Finds lines containing the placeholder contact domain. A line is reported
// once, no matter how many times the domain occurs on it.
export function findPlaceholderDomain(text, domain = PLACEHOLDER_DOMAIN) {
  const hits = []
  String(text)
    .split(/\r?\n/)
    .forEach((line, i) => {
      if (line.includes(domain)) hits.push({ line: i + 1, match: domain })
    })
  return hits
}

// A home-directory path is a Windows drive path (optionally forward-slashed),
// a git-bash style path or a POSIX path, followed by a concrete user name and
// a separator. Placeholders such as "<user>" or "<name>" never match. A match
// must start at the beginning of a line or right after whitespace, a quote,
// a backtick, an opening parenthesis or an equals sign, so URLs do not match.
const HOME_PATH_RE = new RegExp(
  [
    '[A-Za-z]:[\\\\/]Users[\\\\/][A-Za-z0-9][A-Za-z0-9.\\-_]*[\\\\/]',
    '/c/Users/[A-Za-z0-9][A-Za-z0-9.\\-_]*/',
    '/(?:home|Users)/[A-Za-z0-9][A-Za-z0-9.\\-_]*/'
  ].join('|'),
  'g'
)

export function findHomePaths(text) {
  const hits = []
  const prefixOk = /[\s"'`(=]/
  String(text)
    .split(/\r?\n/)
    .forEach((line, i) => {
      HOME_PATH_RE.lastIndex = 0
      let m
      while ((m = HOME_PATH_RE.exec(line)) !== null) {
        if (m.index === 0 || prefixOk.test(line[m.index - 1])) {
          hits.push({ line: i + 1, match: m[0] })
        }
      }
    })
  return hits
}

// Basenames that claim to be a package's or project's licence file. Used both
// to collect licence texts and (in the stricter single-word form below) to
// find stray licence files in the repository.
export function isLicenceFileName(basename) {
  return /^(licen[cs]e|copying)(\..*)?$/i.test(basename)
}

function isStrayLicenceName(basename) {
  return /^(licen[cs]e)(\..*)?$/i.test(basename)
}

export function isApacheLicenceText(text) {
  return String(text).includes('Apache License') && String(text).includes('Version 2.0')
}

// Flags licence-named files outside the root LICENSE and the licenses/ folder
// whose text is not the Apache-2.0 licence: no other file may claim to be the
// project's licence. `files` are repo-relative paths; `readFile` maps a path to
// its text, or null when the file cannot be read (e.g. deleted from the index).
export function strayLicenceProblems(files, readFile) {
  const problems = []
  for (const p of files) {
    const base = p.split('/').pop()
    if (!isStrayLicenceName(base)) continue
    if (p === 'LICENSE' || p.startsWith('licenses/')) continue
    if (BINARY_EXT_RE.test(p)) continue
    const text = readFile(p)
    if (text == null) continue
    if (!isApacheLicenceText(text)) {
      problems.push({
        category: 'stray-licence',
        message: `${p}: licence file is not the Apache-2.0 text (only the root LICENSE and files under licenses/ may carry a licence)`
      })
    }
  }
  return problems
}

// ---------------------------------------------------------------------------
// owned package.json metadata
// ---------------------------------------------------------------------------

// Policy for every package.json the project owns. Returns human-readable
// problem strings (no category: the caller prefixes them).
export function checkManifestMetadata(manifest, text) {
  const problems = []
  if (manifest.license !== 'Apache-2.0') {
    problems.push(
      `"license" must be "Apache-2.0" (found ${manifest.license === undefined ? 'no field' : JSON.stringify(manifest.license)})`
    )
  }
  const author =
    typeof manifest.author === 'string'
      ? manifest.author
      : manifest.author && typeof manifest.author === 'object' && typeof manifest.author.name === 'string'
        ? manifest.author.name
        : undefined
  if (author !== 'The PeerNotes Authors') {
    problems.push(
      `"author" must be "The PeerNotes Authors" (found ${author === undefined ? 'no field' : JSON.stringify(author)})`
    )
  }
  if (
    !manifest.repository ||
    typeof manifest.repository !== 'object' ||
    typeof manifest.repository.url !== 'string' ||
    !manifest.repository.url
  ) {
    problems.push('"repository.url" is missing')
  }
  if (
    !manifest.bugs ||
    typeof manifest.bugs !== 'object' ||
    typeof manifest.bugs.url !== 'string' ||
    !manifest.bugs.url
  ) {
    problems.push('"bugs.url" is missing')
  }
  if (typeof manifest.homepage !== 'string' || !manifest.homepage) {
    problems.push('"homepage" is missing')
  }
  if (typeof text === 'string' && text.includes(PLACEHOLDER_DOMAIN)) {
    problems.push(`contains the placeholder domain "${PLACEHOLDER_DOMAIN}"`)
  }
  return problems
}

export function checkOwnedMetadata(repoRoot) {
  const problems = []
  const urls = []
  for (const root of collectOwnedRoots(repoRoot)) {
    const relFile = root.rel === 'root' ? 'package.json' : `${root.rel}/package.json`
    let manifest
    let text
    try {
      text = fs.readFileSync(path.join(root.dir, 'package.json'), 'utf8')
      manifest = JSON.parse(text)
    } catch {
      problems.push({ category: 'metadata', message: `${relFile}: cannot be read or parsed` })
      continue
    }
    for (const msg of checkManifestMetadata(manifest, text)) {
      problems.push({ category: 'metadata', message: `${relFile}: ${msg}` })
    }
    if (manifest.repository && typeof manifest.repository === 'object' && manifest.repository.url)
      urls.push(manifest.repository.url)
  }
  const distinct = [...new Set(urls)]
  if (distinct.length > 1) {
    problems.push({
      category: 'metadata',
      message: `repository.url values differ across owned package.json files: ${distinct.join(', ')}`
    })
  }
  return problems
}

// ---------------------------------------------------------------------------
// root licence/notice files
// ---------------------------------------------------------------------------

export function checkRootLicenceFiles(repoRoot) {
  const problems = []
  let hashOk = false
  try {
    const hash = crypto
      .createHash('sha256')
      .update(fs.readFileSync(path.join(repoRoot, 'LICENSE')))
      .digest('hex')
    hashOk = hash === APACHE2_SHA256
  } catch {
    /* missing or unreadable */
  }
  if (!hashOk) {
    problems.push({
      category: 'root-files',
      message: `LICENSE is missing or not the canonical Apache-2.0 text (sha256 must be ${APACHE2_SHA256})`
    })
  }
  for (const name of ['NOTICE', 'TRADEMARKS.md']) {
    if (!fs.existsSync(path.join(repoRoot, name))) {
      problems.push({ category: 'root-files', message: `${name} is missing at the repository root` })
    }
  }
  return problems
}

// ---------------------------------------------------------------------------
// git tree scans
// ---------------------------------------------------------------------------

function gitLsFiles(repoRoot, args) {
  try {
    const out = execFileSync('git', ['ls-files', ...args], {
      cwd: repoRoot,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024
    })
    return out
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean)
      .map((p) => p.replace(/\\/g, '/'))
  } catch {
    return []
  }
}

function isScanExcluded(p) {
  return p.split('/').includes('node_modules') || p === 'THIRD_PARTY_LICENSES.md' || BINARY_EXT_RE.test(p)
}

// The placeholder domain is only a defect in shipped metadata: package.json
// files and build/packaging configuration. Docs and specs may mention it when
// describing the problem, so they are not scanned for it.
const METADATA_FILE_RE = /(^|\/)(package\.json|app\.json)$|\.ya?ml$/
export function isMetadataFile(p) {
  return METADATA_FILE_RE.test(p)
}

// Scans the git tree for policy violations: the placeholder contact domain in
// metadata/config files, absolute home-directory paths in tracked text files,
// and licence-named files (tracked or new) that are not the Apache-2.0 text.
export function scanRepoFiles(repoRoot) {
  const problems = []
  const tracked = gitLsFiles(repoRoot, ['--cached'])
  const trackedOrNew = gitLsFiles(repoRoot, ['--cached', '--others', '--exclude-standard'])

  for (const p of tracked) {
    if (isScanExcluded(p)) continue
    const text = readFileOrNull(repoRoot, p)
    if (text == null) continue
    for (const hit of isMetadataFile(p) ? findPlaceholderDomain(text) : []) {
      problems.push({
        category: 'placeholder',
        message: `${p}:${hit.line}: contains the placeholder domain "${PLACEHOLDER_DOMAIN}"`
      })
    }
    for (const hit of findHomePaths(text)) {
      problems.push({ category: 'home-path', message: `${p}:${hit.line}: absolute home-directory path "${hit.match}"` })
    }
  }

  problems.push(
    ...strayLicenceProblems(
      trackedOrNew.filter((p) => !p.split('/').includes('node_modules')),
      (p) => readFileOrNull(repoRoot, p)
    )
  )
  return problems
}

// ---------------------------------------------------------------------------
// --check
// ---------------------------------------------------------------------------

// Runs every policy check and returns the problems, each {category, message}.
export function runCheck(repoRoot) {
  const problems = []
  const { content, packages, errors, allowList } = generateNotices(repoRoot)

  // (a) committed notices are up to date
  let committed = null
  try {
    committed = fs.readFileSync(path.join(repoRoot, 'THIRD_PARTY_LICENSES.md'), 'utf8')
  } catch {
    /* missing */
  }
  const diff = diffNotices(content, committed)
  if (diff) problems.push(diff)

  // (b) every production dependency is allow-listed or excepted
  problems.push(...validateAllowList(allowList, repoRoot))
  for (const err of errors) {
    problems.push({
      category: 'licence',
      message: `${err}: required production dependency is not installed (run npm install in that project and regenerate the notices)`
    })
  }
  for (const dep of dependencyLicenceProblems([...packages.values()], allowList)) {
    const declared = dep.license ? ` (declared ${JSON.stringify(dep.license)})` : ''
    problems.push({
      category: 'licence',
      message: `${dep.name}@${dep.version}: ${dep.reason}${declared} — if this is justified, add an exception with a reason to scripts/licenses.allow.json`
    })
  }

  // (c) owned package.json metadata
  problems.push(...checkOwnedMetadata(repoRoot))

  // (d) + (e) tracked-tree scans
  problems.push(...scanRepoFiles(repoRoot))

  // (f) root licence, notice and trademark files
  problems.push(...checkRootLicenceFiles(repoRoot))

  problems.sort((a, b) => {
    const ka = `${a.category}\u0000${a.message}`
    const kb = `${b.category}\u0000${b.message}`
    return codeUnitSort(ka, kb)
  })
  return problems
}

// ---------------------------------------------------------------------------
// main
// ---------------------------------------------------------------------------

function main() {
  const check = process.argv.includes('--check')
  if (check) {
    const problems = runCheck(REPO_ROOT)
    if (problems.length === 0) {
      console.log('licence check passed')
      return
    }
    for (const p of problems) console.log(`[${p.category}] ${p.message}`)
    console.log(`\n${problems.length} licence policy problem(s) found`)
    process.exitCode = 1
    return
  }
  const { content, packages, errors } = generateNotices(REPO_ROOT)
  fs.writeFileSync(path.join(REPO_ROOT, 'THIRD_PARTY_LICENSES.md'), content)
  console.log(`wrote THIRD_PARTY_LICENSES.md: ${packages.size} packages, ${Buffer.byteLength(content)} bytes`)
  for (const err of errors) console.error(`warning: ${err}`)
}

// Only run as a script, not when imported by tests.
const invokedDirectly = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href
if (invokedDirectly) main()
