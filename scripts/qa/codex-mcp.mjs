// Local acceptance test for a built desktop bundle. Provide a Codex executable
// with PEERNOTES_TEST_CODEX if it is not on PATH. No model turn or sign-in.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdtemp, writeFile, rm, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

// Optionally exercise the packaged app's own dependencies, host and helper.
const desktop = process.env.PEERNOTES_TEST_DESKTOP
  ? resolve(process.env.PEERNOTES_TEST_DESKTOP)
  : fileURLToPath(new URL('../../apps/desktop/', import.meta.url))
const require = createRequire(join(desktop, 'package.json'))
const { SpacesCore, createDispatcher } = require('@peernotes/core')
const { createClients } = require('./main/mcp-clients.js')
const { startMcpServer } = require('./main/mcp.js')
const helper = join(desktop, 'main', 'assistants', 'peernotes-mcp.cjs')
const root = await mkdtemp(join(tmpdir(), 'peernotes-codex-'))
const home = join(root, 'codex')
const workspace = join(root, 'empty')
const core = new SpacesCore({ storageDir: join(root, 'fixture'), bootstrap: [] })
const clients = createClients({ mcpClients: {} }, {})
const grant = (opts) => assert.ok(clients.configure({ client: 'MCP', ...opts }))
let server, child, stopped
const pending = new Map()
let seq = 0
function rpc(method, params) {
  const id = ++seq
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('Timed out waiting for ' + method)), 30000)
    pending.set(id, (reply) => {
      clearTimeout(timer)
      if (reply.error) reject(Error(method + ' failed (' + reply.error.code + ')'))
      else resolve(reply.result)
    })
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
  })
}
try {
  await mkdir(home)
  await mkdir(workspace)
  await core.open()
  await core.ensurePersonalSpace()
  await core.account.reconcile() // Finish the initial display-name write before checking grants.
  const { spaceId } = (await core.listSpaces())[0]
  const { folderId } = (await core.foldersList({ spaceId }))[0]
  const { noteId } = await core.inkCreate({ spaceId, folderId, name: 'Test lesson' })
  const dispatcher = createDispatcher(() => core)
  // Single pen strokes spelling 42. The raw IDs must never reach the client.
  const line = [
    [
      [185, 185],
      [136, 266],
      [216, 266]
    ],
    [
      [196, 222],
      [196, 308]
    ],
    [
      [245, 219],
      [251, 197],
      [268, 187],
      [288, 185],
      [306, 196],
      [311, 217],
      [302, 237],
      [245, 304],
      [315, 304]
    ]
  ]
    .map((points, i) =>
      JSON.stringify({
        kind: 'draw',
        id: 'secretStroke' + i,
        page: 'first',
        width: 8,
        color: 1,
        marker: false,
        points: points.flatMap(([x, y]) => [4 * x, 4 * y, 50])
      })
    )
    .join('\n')
  assert.ok((await dispatcher.handle('notes.inkAppend', { spaceId, noteId, line })).ok)
  await core.noteGet({ spaceId, noteId, commitPending: true })
  grant({ action: 'connect' })
  grant({ action: 'handwriting', enabled: true })
  server = startMcpServer(dispatcher, {
    enabled: true,
    port: 0,
    connections: clients.connections,
    connected: clients.connected
  })
  for (let i = 0; i < 200 && !server.state.running; i++) await delay(20)
  assert.ok(server.state.running, server.state.error)
  const token = clients.token('MCP')
  await writeFile(
    join(home, 'config.toml'),
    [
      'sandbox_mode = "read-only"',
      '[features]',
      'shell_tool = false',
      'view_image = false',
      '[shell_environment_policy.filters]',
      '"PEERNOTES_MCP_TOKEN" = "exclude"',
      '[mcp_servers.peernotes]',
      'command = ' + JSON.stringify(process.execPath),
      'args = [' + JSON.stringify(helper) + ', "mcp"]',
      'env_vars = ["PEERNOTES_MCP_TOKEN","PEERNOTES_MCP_PORT"]',
      'enabled_tools = ["list_spaces","get_tree","search_notes","read_note","read_handwriting_page"]',
      '[analytics]',
      'enabled = false'
    ].join('\n')
  )
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => /^(path|systemroot|windir|temp|tmp|comspec|pathext|lang)$/i.test(key))
  )
  child = spawn(process.env.PEERNOTES_TEST_CODEX || 'codex', ['app-server', '--stdio'], {
    cwd: workspace,
    windowsHide: true,
    env: {
      ...env,
      CODEX_HOME: home,
      HOME: home,
      USERPROFILE: home,
      APPDATA: home,
      LOCALAPPDATA: home,
      PEERNOTES_MCP_TOKEN: token,
      PEERNOTES_MCP_PORT: new URL(server.url).port
    }
  })
  stopped = new Promise((resolve) => child.once('close', resolve))
  child.on('error', () => console.error('Could not start the test Codex executable.'))
  child.stderr.resume()
  createInterface({ input: child.stdout }).on('line', (line) => {
    const reply = JSON.parse(line)
    if (reply.id !== undefined && !reply.method) {
      pending.get(reply.id)?.(reply)
      pending.delete(reply.id)
    }
  })
  const init = await rpc('initialize', {
    clientInfo: { name: 'peernotes_qa', version: '1.0.0' },
    capabilities: { experimentalApi: true }
  })
  console.log('Codex app-server initialized', init.userAgent?.split(' ')[0])
  child.stdin.write(JSON.stringify({ method: 'initialized' }) + '\n')
  const { thread } = await rpc('thread/start', {
    cwd: workspace,
    ephemeral: true,
    approvalPolicy: 'never'
  })
  const status = await rpc('mcpServerStatus/list', { threadId: thread.id, serverName: 'peernotes' })
  const tools = Object.keys(status.data.find((s) => s.name === 'peernotes')?.tools || {})
  console.log('Advertised tools', tools.join(', '))
  assert.deepEqual(tools.sort(), ['get_tree', 'list_spaces', 'read_handwriting_page', 'read_note', 'search_notes'])
  const call = (tool, args) =>
    rpc('mcpServer/tool/call', {
      threadId: thread.id,
      server: 'peernotes',
      tool,
      arguments: { spaceId, noteId, ...args }
    })
  const read = () => call('read_handwriting_page', { pageNumber: 1 })
  const denied = async () => {
    const result = await read()
    assert.ok(result.isError && !result.content.some((c) => c.type === 'image'))
    assert.doesNotMatch(JSON.stringify(result), /Test lesson|secretStroke/)
  }
  await denied()
  grant({ action: 'grant', spaceId, folderId, level: 'read' })
  const text = await call('read_note', {})
  assert.match(JSON.stringify(text), /Handwritten note/)
  const page = await read()
  assert.ok(!page.isError)
  assert.ok(!JSON.stringify([text, page]).includes(token))
  assert.doesNotMatch(JSON.stringify([text, page]), /secretStroke|peernotes:ink/)
  const images = page.content.filter((c) => c.type === 'image')
  assert.equal(images.length, 1)
  assert.equal(images[0].mimeType, 'image/png')
  const png = Buffer.from(images[0].data, 'base64')
  assert.equal(png.subarray(1, 4).toString(), 'PNG')
  console.log('Received one PNG', png.readUInt32BE(16), png.readUInt32BE(20), png.length, 'bytes')
  if (process.env.PEERNOTES_QA_PNG) await writeFile(process.env.PEERNOTES_QA_PNG, png, { flag: 'wx' })
  grant({ action: 'handwriting', enabled: false })
  await denied()
  grant({ action: 'handwriting', enabled: true })
  assert.ok((await dispatcher.handle('privacy.set', { spaceId, id: noteId, kind: 'note', private: true })).ok)
  await denied()
  assert.ok((await call('read_note', {})).isError)
  assert.ok(!JSON.stringify(server.activityList()).includes(token))
  assert.doesNotMatch(JSON.stringify(server.activityList()), /secretStroke|Test lesson|iVBOR/)
  grant({ action: 'disconnect' })
  await assert.rejects(read, /mcpServer\/tool\/call failed/)
} finally {
  clients.reset()
  server?.close()
  if (child && stopped) {
    child.stdin.end()
    const timer = setTimeout(() => child.kill(), 5000)
    await stopped
    clearTimeout(timer)
  }
  await core.close()
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })
}
console.log('PASS Codex via local MCP, no grant, read-only folder, opt-out, private note, redaction and disconnect')
