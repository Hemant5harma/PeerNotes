// Link checker: every relative Markdown link or image in a tracked *.md file must
// point at an existing file or directory. External links (http, https, mailto) and
// pure #anchors are ignored; a #fragment is stripped (anchors are not validated).
// Usage: node scripts/check-links.mjs   (exits 1 and lists file:line -> target when broken)
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
// [text](target) and ![alt](target); the target may be wrapped in <>, and may have a title.
const LINK_RE = /!?\[[^\]]*\]\(\s*(<[^>]*>|[^)\s]+)(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/g
const EXTERNAL_RE = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i

// Pure: returns the relative targets (fragment and query stripped) of every link in
// `text`, with 1-based line numbers. Fenced code blocks and inline code are ignored.
export function extractLinks(text) {
  const found = []
  let fence = null
  text.split(/\r?\n/).forEach((rawLine, i) => {
    const fenceMatch = /^\s*(```+|~~~+)/.exec(rawLine)
    if (fenceMatch) {
      if (!fence) fence = fenceMatch[1][0]
      else if (fenceMatch[1][0] === fence) fence = null
      return
    }
    if (fence) return
    const line = rawLine.replace(/`[^`]*`/g, '')
    for (const m of line.matchAll(LINK_RE)) {
      let target = m[1]
      if (target.startsWith('<') && target.endsWith('>')) target = target.slice(1, -1)
      if (!target || target.startsWith('#') || EXTERNAL_RE.test(target)) continue
      target = target.split('#')[0].split('?')[0]
      if (target) found.push({ line: i + 1, target })
    }
  })
  return found
}

// Pure over a file map { 'docs/a.md': 'text' } and an `exists(relPath)` predicate.
// Returns [{ file, line, target }] for links whose target does not exist.
export function findBrokenLinks(files, exists) {
  const broken = []
  for (const [file, text] of Object.entries(files)) {
    for (const { line, target } of extractLinks(text)) {
      let decoded = target
      try {
        decoded = decodeURIComponent(target)
      } catch {
        /* keep as written */
      }
      const resolved = decoded.startsWith('/')
        ? decoded.slice(1)
        : path.posix.normalize(path.posix.join(path.posix.dirname(file), decoded))
      if (!exists(resolved)) broken.push({ file, line, target })
    }
  }
  return broken
}

function main() {
  const tracked = execFileSync('git', ['ls-files', '-z', '--', '*.md'], { cwd: ROOT, encoding: 'utf8' })
    .split('\0')
    .filter(Boolean)
  const files = {}
  for (const f of tracked) {
    const full = path.join(ROOT, f)
    if (fs.existsSync(full)) files[f] = fs.readFileSync(full, 'utf8')
  }
  const broken = findBrokenLinks(files, (rel) => fs.existsSync(path.join(ROOT, rel)))
  if (broken.length) {
    console.error('Broken links:')
    for (const b of broken) console.error('  ' + b.file + ':' + b.line + ' -> ' + b.target)
    process.exit(1)
  }
  console.log('Checked relative links in ' + Object.keys(files).length + ' Markdown files: none broken')
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()
