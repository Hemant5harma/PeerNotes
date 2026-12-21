// Bundles the TypeScript entry points used in Electron main into CommonJS.
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(path.join(root, 'apps', 'desktop', 'package.json'))
const { rolldown } = require('rolldown')

for (const [input, output] of [
  ['packages/mcp/src/index.ts', 'mcp-lib.cjs'],
  ['packages/shared/src/ai.ts', 'ai-lib.cjs']
]) {
  const bundle = await rolldown({ input: path.join(root, input), platform: 'node', logLevel: 'warn' })
  try {
    await bundle.write({ file: path.join(root, 'apps/desktop/main', output), format: 'cjs' })
  } finally {
    await bundle.close()
  }
  console.log('built apps/desktop/main/' + output)
}
