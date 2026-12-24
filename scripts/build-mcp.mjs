// Bundles the TypeScript entry points used in Electron main into CommonJS.
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { readFile, writeFile, mkdir } from 'node:fs/promises'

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

// Build local packages from one dependency-free helper and one skill. Keys
// are provisioned by the user in the host, never written into the archive.
const { zipSync, strToU8 } = createRequire(path.join(root, 'packages/core/package.json'))('fflate')
const { version } = require('./package.json')
const dir = path.join(root, 'apps/desktop/main/assistants')
await mkdir(dir, { recursive: true })
const entry = 'peernotes-mcp.cjs'
const helper = await readFile(path.join(root, 'packages/mcp', entry))
const skill = await readFile(path.join(root, 'packages/mcp/skills/peernotes/SKILL.md'))
const json = (value) => strToU8(JSON.stringify(value, null, 2) + '\n')
const common = {
  name: 'peernotes',
  version,
  description: 'Search and save notes in the spaces and folders allowed by PeerNotes Desktop.',
  author: { name: 'PeerNotes' }
}
const chatgpt = {
  'plugin.json': json({ $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json', ...common }),
  'mcp.json': json({
    $schema: 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json',
    mcpServers: {
      peernotes: { type: 'stdio', command: 'node', args: ['${PLUGIN_ROOT}/' + entry], cwd: '${PLUGIN_ROOT}' }
    }
  }),
  [entry]: helper,
  'skills/peernotes/SKILL.md': skill
}
const claude = {
  'manifest.json': json({
    manifest_version: '0.3',
    ...common,
    display_name: 'PeerNotes',
    server: {
      type: 'node',
      entry_point: entry,
      mcp_config: {
        command: 'node',
        args: ['${__dirname}/' + entry, 'claude'],
        env: { PEERNOTES_CLAUDE_TOKEN: '${user_config.token}' }
      }
    },
    user_config: {
      token: {
        type: 'string',
        title: 'PeerNotes connection key',
        description: 'Copy the Claude key from Settings → AI access in PeerNotes.',
        required: true,
        sensitive: true
      }
    }
  }),
  [entry]: helper
}
await Promise.all([
  writeFile(path.join(dir, entry), helper),
  writeFile(path.join(dir, 'peernotes-chatgpt.zip'), zipSync(chatgpt)),
  writeFile(path.join(dir, 'peernotes-claude.mcpb'), zipSync(claude)),
  writeFile(path.join(dir, 'peernotes-skill.zip'), zipSync({ 'peernotes/SKILL.md': skill }))
])
