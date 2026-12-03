// Conventional Commits check for pull request titles (see CONTRIBUTING.md).
// Format: type(scope)!: subject  with an optional scope and an optional "!".
// Usage: PR_TITLE="fix(core): ..." node scripts/check-pr-title.mjs
//        node scripts/check-pr-title.mjs "fix(core): ..."
// The title is read from the environment or an argument, never interpolated into a shell.
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const TYPES = ['feat', 'fix', 'docs', 'chore', 'build', 'ci', 'refactor', 'test', 'perf', 'revert']

const TITLE_RE = new RegExp(`^(${TYPES.join('|')})(?:\\(([^()\\s]+)\\))?(!)?: (.*)$`)

// Pure: returns { ok: true } or { ok: false, reason }.
export function checkPrTitle(title) {
  if (typeof title !== 'string' || title.trim() === '') return { ok: false, reason: 'the title is empty' }
  if (title !== title.trim()) return { ok: false, reason: 'the title has leading or trailing whitespace' }
  const m = TITLE_RE.exec(title)
  if (!m) {
    return {
      ok: false,
      reason: `expected "type(scope)!: subject" with type one of ${TYPES.join(', ')}; scope and "!" are optional`
    }
  }
  if (m[4].trim() === '') return { ok: false, reason: 'the subject after ": " is empty' }
  return { ok: true }
}

function main() {
  const title = process.env.PR_TITLE ?? process.argv[2]
  const result = checkPrTitle(title)
  if (!result.ok) {
    console.error(`PR title does not follow Conventional Commits: ${result.reason}`)
    console.error(`  title: ${JSON.stringify(title ?? '')}`)
    console.error('  example: fix(core): ignore duplicate invite claims')
    process.exit(1)
  }
  console.log(`PR title OK: ${title}`)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()
