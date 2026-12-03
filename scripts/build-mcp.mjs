// Bundles packages/mcp (TypeScript, ESM) into one CommonJS file the Electron
// main process can require():  apps/desktop/main/mcp-lib.cjs  (generated, git-ignored).
//   node scripts/build-mcp.mjs
// Uses rolldown, which is already installed in apps/desktop (vite's bundler).
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(path.join(root, 'apps', 'desktop', 'package.json'))
const { rolldown } = require('rolldown')

const bundle = await rolldown({
  input: path.join(root, 'packages', 'mcp', 'src', 'index.ts'),
  platform: 'node',
  logLevel: 'warn'
})
await bundle.write({
  file: path.join(root, 'apps', 'desktop', 'main', 'mcp-lib.cjs'),
  format: 'cjs'
})
await bundle.close()
console.log('built apps/desktop/main/mcp-lib.cjs')
