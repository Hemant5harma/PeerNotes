import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../../', import.meta.url))
const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean)
const read = (file) => readFileSync(path.join(root, file), 'utf8')

test('tracked live text files contain no obsolete repository or maintainer references', () => {
  // Assemble obsolete references so the guard does not match its own source.
  const obsolete = [['github.com', 'peernotes', 'peernotes'].join('/'), ['@peernotes', 'maintainers'].join('/')]
  const excluded = new Set(['package-lock.json', 'THIRD_PARTY_LICENSES.md'])
  const stale = []
  for (const file of tracked) {
    if (file.split('/').includes('node_modules') || excluded.has(file)) continue
    const bytes = readFileSync(path.join(root, file))
    if (bytes.includes(0)) continue // Binary files are outside this text-only check.
    bytes
      .toString('utf8')
      .split(/\r?\n/)
      .forEach((line, i) => {
        if (obsolete.some((reference) => line.includes(reference))) stale.push(`${file}:${i + 1}: ${line.trim()}`)
      })
  }
  assert.equal(stale.length, 0, `Stale references:\n${stale.join('\n')}`)
})

test('the project contact address keeps its lowercase domain', () => {
  // The GitHub owner is written Hemant5harma, but the mail domain is hemant5harma.in.
  const wrong = []
  for (const file of tracked) {
    if (file === 'package-lock.json' || file.split('/').includes('node_modules')) continue
    const bytes = readFileSync(path.join(root, file))
    if (bytes.includes(0)) continue
    bytes
      .toString('utf8')
      .split(/\r?\n/)
      .forEach((line, i) => {
        if (/@Hemant5harma\.in\b/.test(line)) wrong.push(`${file}:${i + 1}`)
      })
  }
  assert.deepEqual(wrong, [], 'Use peernotes@hemant5harma.in')
})

test('latest-download links in the README and docs name published fixed-name assets', () => {
  const allowed = new Set(['install.ps1', 'install.sh', 'SHA256SUMS'])
  const invalid = []
  let links = 0
  for (const file of tracked.filter((file) => file === 'README.md' || /^docs\/.*\.md$/.test(file))) {
    read(file)
      .split(/\r?\n/)
      .forEach((line, i) => {
        for (const match of line.matchAll(/\/releases\/latest\/download\/([^\s`"'()[\]<>?#]+)/g)) {
          links++
          if (!allowed.has(match[1])) invalid.push(`${file}:${i + 1}: ${match[1]}`)
        }
      })
  }
  assert.ok(links > 0, 'Expected documented latest-download links')
  assert.equal(invalid.length, 0, `Unpublished fixed-name assets:\n${invalid.join('\n')}`)
})

test('the publish job collects installers before generating checksums and creating the release', () => {
  const workflow = read('.github/workflows/release.yml')
  const publish = workflow.match(/^ {2}publish:\r?\n[\s\S]*?(?=^ {2}[\w-]+:|(?![\s\S]))/m)?.[0]
  assert.ok(publish, 'Expected a publish job')
  const collect = publish.match(/^ {6}- name: Collect release assets\r?\n[\s\S]*?(?=^ {6}- |(?![\s\S]))/m)?.[0]
  assert.ok(collect, 'Expected the Collect release assets step in the publish job')
  const find = collect.indexOf('find downloaded -type f -exec cp -t artifacts -- {} +')
  const copy = collect.indexOf('cp scripts/install.ps1 scripts/install.sh artifacts/')
  const checksums = collect.indexOf('node scripts/release-checksums.mjs artifacts')
  const release = publish.indexOf('gh release create')
  assert.ok(find >= 0, 'Expected downloaded build outputs to be collected')
  assert.ok(
    copy > find,
    'Collect release assets must copy both installer scripts into artifacts/ after the build outputs'
  )
  assert.ok(checksums > copy, 'Collect release assets must generate SHA256SUMS after copying the installers')
  assert.ok(release > publish.indexOf(collect) + checksums, 'Checksums must be generated before gh release create')
  assert.match(collect, /^\s*test -f artifacts\/SHA256SUMS\s*$/m)
})

test('both installer default repositories match the root package repository', () => {
  const repository = JSON.parse(read('package.json'))
    .repository.url.replace(/^git\+/, '')
    .replace(/\.git$/, '')
  const defaults = [
    ['scripts/install.ps1', /^\s*\$releaseUrl = "(https?:\/\/.+?)\/releases\/download\//m],
    ['scripts/install.sh', /^RELEASE_URL="\$\{PEERNOTES_RELEASE_URL:-(https?:\/\/.+?)\/releases\/download\//m]
  ]
  const mismatches = []
  for (const [file, pattern] of defaults) {
    const actual = read(file).match(pattern)?.[1]
    if (actual !== repository)
      mismatches.push(`${file}: expected ${repository}, got ${actual ?? 'no default repository'}`)
  }
  assert.equal(mismatches.length, 0, mismatches.join('\n'))
})
