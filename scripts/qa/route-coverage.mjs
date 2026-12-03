// Mobile route coverage. Parses the router in
// apps/mobile/App.tsx (`case '<name>':`) and every nav call
// push/replace/reset/navigate('<name>') in App.tsx + src/, and reports any
// name that is not routed.
//
//   node scripts/qa/route-coverage.mjs      (exit 1 on failure)
//
// Scope: files reachable from App.tsx via relative imports. Every mobile
// screen is routed now (Devices, LinkDevice, Join, ScanQr, Members, Invite,
// History, Revision), so all of their nav calls are checked.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const mobile = path.join(root, 'apps', 'mobile')
const appFile = path.join(mobile, 'App.tsx')

function resolveImport(from, spec) {
  const base = path.resolve(path.dirname(from), spec)
  for (const c of [base, base + '.ts', base + '.tsx', path.join(base, 'index.ts'), path.join(base, 'index.tsx')]) {
    if (fs.existsSync(c) && fs.statSync(c).isFile()) return c
  }
  return null
}

export function reachableFiles(entry = appFile) {
  const seen = new Set()
  const queue = [entry]
  while (queue.length) {
    const f = queue.pop()
    if (seen.has(f)) continue
    seen.add(f)
    const text = fs.readFileSync(f, 'utf8')
    for (const m of text.matchAll(/(?:from|import)\s*\(?\s*['"](\.[^'"]+)['"]/g)) {
      const r = resolveImport(f, m[1])
      if (r && /\.tsx?$/.test(r)) queue.push(r)
    }
  }
  return [...seen]
}

export function routedNames(appText) {
  return new Set([...appText.matchAll(/case\s+'([^']+)'\s*:/g)].map((m) => m[1]))
}

// Returns [{ file, line, name }] for nav calls naming an unrouted route.
export function findUnroutedNavNames() {
  const routed = routedNames(fs.readFileSync(appFile, 'utf8'))
  const bad = []
  const re = /(?:\bnav\.|(?<![.\w]))(?:push|replace|reset|navigate)\(\s*['"]([^'"]+)['"]/g
  for (const file of reachableFiles()) {
    const lines = fs.readFileSync(file, 'utf8').split('\n')
    lines.forEach((line, i) => {
      for (const m of line.matchAll(re)) {
        if (!routed.has(m[1])) bad.push({ file, line: i + 1, name: m[1] })
      }
    })
  }
  return { routed, bad }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { routed, bad } = findUnroutedNavNames()
  if (routed.size === 0) {
    console.error('route-coverage: found no routes in App.tsx (parser out of date?)')
    process.exit(1)
  }
  for (const b of bad) console.error(`${b.file}:${b.line}: nav to unrouted name '${b.name}'`)
  if (bad.length) process.exit(1)
  console.log(`route-coverage OK (${routed.size} routes: ${[...routed].join(', ')})`)
}
