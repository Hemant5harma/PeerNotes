// Guards for the GitHub Actions workflows. Run: node --test scripts/test/workflows.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../../', import.meta.url))
const dir = path.join(root, '.github/workflows')
const workflows = readdirSync(dir)
  .filter((f) => f.endsWith('.yml'))
  .map((f) => ({ name: f, text: readFileSync(path.join(dir, f), 'utf8').replace(/\r\n/g, '\n') }))
const read = (file) => readFileSync(path.join(root, file), 'utf8')

// Top-level jobs: two-space-indented keys under `jobs:`, with their bodies.
function jobs(text) {
  const body = text.slice(text.indexOf('\njobs:\n') + 7)
  return [...body.matchAll(/^ {2}([\w-]+):\n([\s\S]*?)(?=^ {2}[\w-]+:\n|(?![\s\S]))/gm)].map((m) => ({
    id: m[1],
    body: m[2]
  }))
}

test('every workflow starts read-only and every job has a timeout', () => {
  assert.ok(workflows.length >= 3)
  for (const { name, text } of workflows) {
    assert.match(text, /^permissions:\n {2}contents: read$/m, `${name}: top-level permissions must be contents: read`)
    for (const job of jobs(text)) {
      assert.match(job.body, /^ {4}timeout-minutes: \d+$/m, `${name}: job ${job.id} has no timeout-minutes`)
    }
  }
})

test('every third-party action is pinned to a full commit SHA', () => {
  for (const { name, text } of workflows) {
    for (const [, ref] of text.matchAll(/uses:\s*([^\s#]+)/g)) {
      if (ref.startsWith('./') || ref.startsWith('docker://')) continue
      assert.match(ref, /@[0-9a-f]{40}$/, `${name}: ${ref} is not pinned to a commit SHA`)
    }
  }
})

test('CI runs on pull requests and on pushes to main only, not on tags', () => {
  const ci = workflows.find((w) => w.name === 'ci.yml').text
  assert.match(ci, /^on:\n {2}push:\n {4}branches: \[main\]\n {2}pull_request:\n/m)
})

test('CI runs every repository-script suite that npm test runs', () => {
  const ci = workflows.find((w) => w.name === 'ci.yml').text
  const suites = [...read('scripts/test-all.js').matchAll(/scripts\/test\/[\w-]+\.test\.mjs/g)].map((m) => m[0])
  suites.push('scripts/test/release-manifest.test.mjs', 'scripts/test/workflows.test.mjs')
  const missing = [...new Set(suites)].filter((s) => !ci.includes(s))
  assert.deepEqual(missing, [], `ci.yml does not run: ${missing.join(', ')}`)
})

test('CI runs every npm script suite that npm test runs', () => {
  const ci = workflows.find((w) => w.name === 'ci.yml').text
  const list = read('scripts/test-all.js').match(/const SUITES = \[([\s\S]*?)\n\]/)[1]
  const scripts = [...list.matchAll(/^ {2}'([\w:-]+)',?$/gm)].map((m) => m[1])
  assert.ok(scripts.includes('lint:banned'), 'npm test runs the banned-API check')
  const missing = scripts.filter((s) => !new RegExp(`run: npm run ${s}\\n`).test(ci))
  assert.deepEqual(missing, [], `ci.yml does not run: ${missing.join(', ')}`)
})

test('release builds start only from release tags and only the publish job can write', () => {
  const release = workflows.find((w) => w.name === 'release.yml').text
  const triggers = release.slice(release.indexOf('\non:\n'), release.indexOf('\npermissions:\n'))
  assert.match(triggers, /^ {4}tags: \['v\*', 'desktop-v\*', 'mobile-v\*', 'server-v\*'\]$/m)
  assert.equal(triggers.match(/^ {2}\w+:/gm).length, 1, 'push is the only trigger')
  const writers = jobs(release)
    .filter((j) => /contents: write/.test(j.body))
    .map((j) => j.id)
  assert.deepEqual(writers, ['publish'])
})

test('a tag builds only its own app, and a failed build stops publishing', () => {
  const list = jobs(workflows.find((w) => w.name === 'release.yml').text)
  const builds = { windows: 'desktop', linux: 'desktop', macos: 'desktop', android: 'mobile', server: 'server' }
  for (const [id, app] of Object.entries(builds)) {
    const body = list.find((j) => j.id === `build-${id}`).body
    assert.ok(body.includes(`    if: contains(fromJSON('["all", "${app}"]'), needs.check.outputs.app)\n`), id)
  }
  assert.ok(list.find((j) => j.id === 'publish').body.includes('    if: ${{ !failure() && !cancelled() }}\n'))
})

test('the release write token reaches only the steps that call gh', () => {
  const release = workflows.find((w) => w.name === 'release.yml').text
  const publish = jobs(release).find((j) => j.id === 'publish').body
  const [jobHead, stepText] = publish.split('\n    steps:\n')
  assert.doesNotMatch(jobHead, /GH_TOKEN/, 'no job-level GH_TOKEN')
  const steps = stepText.split(/\n(?= {6}- )/)
  assert.ok(steps.length > 3, 'publish has steps')
  for (const step of steps) {
    const usesGh = /\bgh (?:release|api)\b/.test(step)
    assert.equal(/GH_TOKEN:/.test(step), usesGh, `GH_TOKEN must be set exactly on the steps that call gh:\n${step}`)
  }
  assert.match(steps[0], /actions\/checkout@[0-9a-f]{40}.*\n {8}with:\n {10}persist-credentials: false/)
  assert.doesNotMatch(release, /--trusted-key/, 'releases are checked against the shipped release keys')
})

// `prettier --check .` reads only the root ignore files, so anything a nested .gitignore hides
// (generated code such as apps/mobile/src/generated/) must be listed in .prettierignore as well.
test('.prettierignore covers what nested .gitignore files ignore', () => {
  const ignored = new Set(
    read('.prettierignore')
      .split(/\r?\n/)
      .map((l) => l.trim().replace(/\/$/, ''))
  )
  const formatted = /\.(m?[jt]sx?|cjs|json|md|ya?ml|css|astro)$/
  const missing = []
  for (const file of ['apps/mobile/.gitignore']) {
    const dir = path.dirname(file)
    for (const raw of read(file).split(/\r?\n/)) {
      const line = raw.trim()
      if (!line || line.startsWith('#') || line.includes('*')) continue
      const isDir = line.endsWith('/') || line.startsWith('/') || !line.includes('.') || /^\.[\w-]+\/$/.test(line)
      if (!isDir && !formatted.test(line)) continue // Prettier never picks such files up
      const p = line.replace(/^\//, '').replace(/\/$/, '')
      const full = `${dir}/${p}`
      const covered =
        ignored.has(p) || full.split('/').some((_, i, parts) => ignored.has(parts.slice(0, i + 1).join('/')))
      if (!covered) missing.push(full)
    }
  }
  assert.deepEqual(missing, [], `Add to .prettierignore: ${missing.join(', ')}`)
})

// Regression: setup-android's default packages include 'tools', which the SDK
// repository no longer serves; sdkmanager exited 1 and failed the release.
test('setup-android does not request the removed SDK tools package', () => {
  const release = workflows.find((w) => w.name === 'release.yml').text
  const step = release.match(/- uses: android-actions\/setup-android@.*\n((?: {8}.*\n)*)/)
  assert.ok(step, 'release.yml must set up the Android SDK')
  const packages = step[1].match(/^ {10}packages: (.+)$/m)
  assert.ok(packages, 'setup-android must set packages explicitly (its default includes the removed tools package)')
  assert.ok(!packages[1].split(/\s+/).includes('tools'), 'setup-android must not request the tools package')
})
