// Developer Certificate of Origin check (see CONTRIBUTING.md): every non-merge commit
// in a range must carry a `Signed-off-by: Name <email>` trailer.
// Usage: node scripts/check-dco.mjs <base> <head>   (checks `git log base..head`)
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const SIGNOFF_RE = /^Signed-off-by:[ \t]+\S.*<[^<>\s]+@[^<>\s]+>[ \t]*$/im
// Default subjects git and GitHub give merge commits.
const MERGE_RE = /^Merge (?:pull request|branch|remote-tracking branch|tag|commit) /

// Pure: given commit messages (full text, subject first), returns the ones that lack a
// sign-off as { index, subject }. Merge commits are ignored.
export function findUnsigned(messages) {
  const bad = []
  messages.forEach((raw, index) => {
    const message = String(raw).trim()
    if (message === '') return
    const subject = message.split(/\r?\n/)[0]
    if (MERGE_RE.test(subject)) return
    if (!SIGNOFF_RE.test(message)) bad.push({ index, subject })
  })
  return bad
}

// Splits the output of `git log --format=%B%x00`.
export function splitLog(output) {
  return output
    .split('\0')
    .map((m) => m.trim())
    .filter(Boolean)
}

function main() {
  const [base, head] = process.argv.slice(2)
  if (!base || !head) {
    console.error('Usage: node scripts/check-dco.mjs <base> <head>')
    process.exit(2)
  }
  // --no-merges: merge commits are exempt. execFileSync: no shell, so refs are never interpreted.
  const out = execFileSync('git', ['log', '--no-merges', '--format=%B%x00', `${base}..${head}`], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024
  })
  const messages = splitLog(out)
  const bad = findUnsigned(messages)
  if (bad.length) {
    console.error(`${bad.length} of ${messages.length} commit(s) lack a "Signed-off-by: Name <email>" trailer:`)
    for (const b of bad) console.error(`  - ${b.subject}`)
    console.error('')
    console.error('Sign off with `git commit --amend -s --no-edit`, or for a whole branch')
    console.error('`git rebase --signoff <base>`, then force-push. See CONTRIBUTING.md.')
    process.exit(1)
  }
  console.log(`DCO OK: ${messages.length} commit(s) signed off`)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()
