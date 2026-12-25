// Use the shipped stdio helpers against the real authenticated desktop server.
// Needs main/mcp-lib.cjs: the test script runs scripts/build-mcp.mjs first.
import assert from 'node:assert/strict'
import test from 'node:test'
import { execFileSync } from 'node:child_process'
import { createServer } from 'node:http'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

const require = createRequire(import.meta.url)
const { createApprovalBroker } = require('../main/mcp-approval.js')

const SPACE = 'a'.repeat(64)

function brokerHarness({ canAsk = true, timeoutMs = 1000 } = {}) {
  const state = { asked: [], ended: [] }
  const broker = createApprovalBroker({
    timeoutMs,
    canAsk: () => canAsk,
    ask: (req) => {
      state.asked.push(req)
    },
    ended: (id) => {
      state.ended.push(id)
    }
  })
  return { broker, state }
}

// Wait until the broker has emitted n requests.
async function asked(state, n) {
  for (let i = 0; i < 200 && state.asked.length < n; i++) await new Promise((resolve) => setTimeout(resolve, 5))
  assert.equal(state.asked.length, n, 'expected ' + n + ' approval request(s)')
  return state.asked[n - 1]
}

test('allow once runs the call and asks again next time', async () => {
  const { broker, state } = brokerHarness()
  const first = broker.approve({ tool: 'update_note', spaceId: SPACE })
  const req = await asked(state, 1)
  assert.equal(req.tool, 'update_note')
  assert.equal(req.spaceId, SPACE)
  assert.equal(broker.respond(req.requestId, 'once'), true)
  assert.equal(await first, true)
  const second = broker.approve({ tool: 'update_note', spaceId: SPACE })
  const req2 = await asked(state, 2)
  broker.respond(req2.requestId, 'deny')
  assert.equal(await second, false)
})

test('blanket approval is refused', async () => {
  const { broker, state } = brokerHarness()
  const result = broker.approve({ tool: 'create_note' })
  const req = await asked(state, 1)
  assert.equal(broker.respond(req.requestId, 'always'), false)
  broker.denyAll()
  assert.equal(await result, false)
})

test('deny refuses the call; a second answer is ignored', async () => {
  const { broker, state } = brokerHarness()
  const p = broker.approve({ tool: 'delete_note', spaceId: SPACE })
  const req = await asked(state, 1)
  assert.equal(broker.respond(req.requestId, 'deny'), true)
  assert.equal(await p, false)
  assert.equal(broker.respond(req.requestId, 'once'), false)
  assert.equal(broker.respond('unknown', 'once'), false)
})

test('no answer in time fails with APPROVAL_TIMEOUT and ends the prompt', async () => {
  const { broker, state } = brokerHarness({ timeoutMs: 30 })
  const p = broker.approve({ tool: 'create_note', spaceId: SPACE })
  await assert.rejects(p, (err) => err.code === 'APPROVAL_TIMEOUT')
  assert.equal(state.ended.length, 1)
  assert.equal(broker.respond(state.asked[0].requestId, 'once'), false, 'late answer is ignored')
})

test('no window to ask in denies at once', async () => {
  const { broker, state } = brokerHarness({ canAsk: false })
  assert.equal(await broker.approve({ tool: 'create_note', spaceId: SPACE }), false)
  assert.equal(state.asked.length, 0)
})

test('a prompt that cannot be shown is denied', async () => {
  const ended = []
  const broker = createApprovalBroker({
    canAsk: () => true,
    ask: async () => {
      throw new Error('window gone')
    },
    ended: (id) => ended.push(id)
  })
  assert.equal(await broker.approve({ tool: 'create_note' }), false)
  assert.equal(ended.length, 1)
})

test('turning MCP off denies every open request', async () => {
  const { broker, state } = brokerHarness()
  const a = broker.approve({ tool: 'create_note' })
  const b = broker.approve({ tool: 'update_note' })
  await asked(state, 2)
  broker.denyAll()
  assert.equal(await a, false)
  assert.equal(await b, false)
  assert.equal(state.ended.length, 2)
  assert.equal(broker.pendingCount(), 0)
})

test('disconnecting one client only dismisses its own approvals', async () => {
  const { broker, state } = brokerHarness()
  const gpt = broker.approve({ client: 'ChatGPT', tool: 'create_note' })
  const claude = broker.approve({ client: 'Claude', tool: 'create_note' })
  const req = await asked(state, 2)
  broker.denyAll('ChatGPT')
  assert.equal(await gpt, false)
  assert.equal(broker.pendingCount(), 1)
  broker.respond(req.requestId, 'once')
  assert.equal(await claude, true)
})

const { createClients, cleanClients } = require('../main/mcp-clients.js')
const { startMcpServer } = require('../main/mcp.js')
const { SpacesCore, createDispatcher } = require('@peernotes/core')
const { unzipSync } = createRequire(new URL('../../../packages/core/package.json', import.meta.url))('fflate')

test('keys are independent, redacted, revocable and require secure storage to persist', () => {
  const storage = {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => 'test',
    encryptString: (token) => Buffer.from(token),
    decryptString: (data) => data.toString()
  }
  const settings = { mcpClients: cleanClients({ mcpToken: 'obsolete' }) }
  const c = createClients(settings, storage)
  assert.deepEqual(c.connections(), [])
  for (const client of ['ChatGPT', 'Claude', 'MCP']) assert.ok(c.configure({ client, action: 'connect' }))
  assert.equal(new Set(c.connections().map((entry) => entry.token)).size, 3)
  const generic = { client: 'MCP', action: 'handwriting', enabled: true }
  assert.equal(c.info().MCP.allowHandwriting, false)
  assert.deepEqual(c.info().MCP.spaces, {})
  assert.ok(!JSON.stringify(c.info()).includes(c.token('MCP')))
  assert.ok(!c.configure({ ...generic, client: 'Codex' }))
  assert.deepEqual(cleanClients({ Codex: { key: 'retired', allowHandwriting: true } }), {})
  assert.ok(!c.configure({ ...generic, enabled: 'true' }))
  assert.ok(c.configure(generic))
  assert.equal(c.info().MCP.allowHandwriting, true)
  for (const { permissions } of c.connections()) {
    assert.equal(permissions.allowHandwriting === true, permissions.client === 'MCP')
  }
  const damaged = structuredClone(settings.mcpClients)
  damaged.MCP.allowHandwriting = 'true'
  damaged.ChatGPT.allowHandwriting = true
  assert.equal(cleanClients(damaged).MCP.allowHandwriting, false)
  assert.equal(cleanClients(damaged).ChatGPT.allowHandwriting, true)
  const token = c.token('Claude')
  assert.notEqual(c.token('ChatGPT'), token)
  assert.ok(!JSON.stringify(c.info()).includes(token))
  assert.ok(c.configure({ client: 'Claude', action: 'grant', spaceId: SPACE, level: 'write' }))
  assert.deepEqual(c.info().ChatGPT.spaces, {})
  assert.ok(!c.configure({ client: 'Claude', action: 'grant', spaceId: SPACE, level: 'invalid' }))
  const afterRestart = createClients({ mcpClients: cleanClients(settings.mcpClients) }, storage)
  assert.equal(afterRestart.token('Claude'), token)
  assert.equal(afterRestart.info().Claude.spaces[SPACE], 'write')
  assert.equal(afterRestart.token('MCP'), c.token('MCP'))
  assert.equal(afterRestart.info().MCP.allowHandwriting, true)
  afterRestart.configure({ client: 'MCP', action: 'disconnect' })
  assert.equal(afterRestart.token('MCP'), undefined)
  assert.ok(!afterRestart.configure(generic))
  afterRestart.configure({ client: 'MCP', action: 'connect' })
  assert.notEqual(afterRestart.token('MCP'), c.token('MCP'))
  assert.equal(afterRestart.info().MCP.allowHandwriting, false)
  afterRestart.reset()
  assert.deepEqual(afterRestart.connections(), [])
  const temporary = { mcpClients: {} }
  const ephemeral = createClients(temporary, {})
  ephemeral.configure({ client: 'Claude', action: 'connect' })
  assert.equal(ephemeral.info().Claude.temporary, true)
  assert.deepEqual(cleanClients(temporary.mcpClients), {})
})

async function archive(name) {
  return unzipSync(await readFile(new URL('../main/assistants/' + name, import.meta.url)))
}
test('missing MCP key and unrecognised modes cannot use another assistant credential', () => {
  const helper = fileURLToPath(new URL('../main/assistants/peernotes-mcp.cjs', import.meta.url))
  for (const mode of ['mcp', 'codex', 'typo']) {
    const response = execFileSync(process.execPath, [helper, mode], {
      env: {
        PEERNOTES_CHATGPT_TOKEN: 'a'.repeat(64),
        PEERNOTES_CLAUDE_TOKEN: 'b'.repeat(64),
        PEERNOTES_CODEX_TOKEN: 'c'.repeat(64),
        PEERNOTES_MCP_PORT: '-1'
      },
      input: '{"jsonrpc":"2.0","method":"tools/list","id":1}\n',
      encoding: 'utf8'
    })
    assert.match(JSON.parse(response).error.message, /connection key/)
  }
})
test('the shared helper rejects oversized handwriting responses', { timeout: 10000 }, async (t) => {
  const server = createServer((request, response) => {
    request.resume()
    response.end(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { data: 'x'.repeat(4 * 1024 * 1024) } }))
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const helper = fileURLToPath(new URL('../main/assistants/peernotes-mcp.cjs', import.meta.url))
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [helper, 'mcp'],
    env: { PEERNOTES_MCP_TOKEN: 'a'.repeat(64), PEERNOTES_MCP_PORT: String(server.address().port) }
  })
  t.after(() => transport.close())
  const reply = new Promise((resolve, reject) => {
    transport.onmessage = resolve
    transport.onerror = reject
  })
  await transport.start()
  await transport.send({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'read_handwriting_page' } })
  assert.match((await reply).error.message, /too large/)
})
test('packaged helpers enforce privacy, separate grants, handwriting opt-in, fresh approvals and disconnect', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'pn-assistants-'))
  const core = new SpacesCore({ storageDir: join(dir, 'db'), bootstrap: [] })
  const clients = createClients({ mcpClients: {} }, {})
  const { broker, state } = brokerHarness({ timeoutMs: 15000 })
  const connections = []
  const saved = []
  let host
  try {
    await core.open()
    await core.ensurePersonalSpace()
    // Finish the initial account-name write before measuring access. If the
    // debounce fires mid-request, the changing Personal view correctly denies it.
    await core.account.reconcile()
    const { spaceId } = (await core.listSpaces())[0]
    const { folderId } = (await core.foldersList({ spaceId }))[0]
    const { noteId } = await core.noteCreateText({ spaceId, folderId, name: 'Plan', text: 'alpha' })
    const rpc = createDispatcher(() => core)
    host = startMcpServer(rpc, {
      enabled: true,
      port: 0,
      connections: clients.connections,
      connected: clients.connected,
      onSaved: (client) => saved.push(client),
      approveWrite: broker.approve
    })
    for (let i = 0; i < 200 && !host.state.running; i++) await new Promise((resolve) => setTimeout(resolve, 10))
    assert.ok(host.state.running, host.state.error)
    const old = await fetch(host.url, { method: 'POST', headers: { authorization: 'Bearer old-shared-key' } })
    assert.equal(old.status, 401)
    const chat = await archive('peernotes-chatgpt.zip')
    const claude = await archive('peernotes-claude.mcpb')
    const skill = await archive('peernotes-skill.zip')
    assert.deepEqual(chat['skills/peernotes/SKILL.md'], skill['peernotes/SKILL.md'])
    const manifest = JSON.parse(Buffer.from(claude['manifest.json']))
    const plugin = JSON.parse(Buffer.from(chat['mcp.json'])).mcpServers.peernotes
    assert.equal(plugin.type, 'stdio')
    assert.ok(manifest.user_config.token.sensitive)
    assert.equal(manifest.server.mcp_config.env.PEERNOTES_CLAUDE_TOKEN, '${user_config.token}')
    const setup = async (name, files, server, variable) => {
      clients.configure({ client: name, action: 'connect' })
      const entry = server.args[0].split('/').at(-1)
      const file = join(dir, name + '.cjs')
      assert.equal(server.command, 'node')
      await writeFile(file, files[entry])
      const client = new Client({ name, version: '1.0.0' })
      connections.push(client)
      await client.connect(
        new StdioClientTransport({
          command: process.execPath,
          args: [file, ...server.args.slice(1)],
          env: { [variable]: clients.token(name), PEERNOTES_MCP_PORT: new URL(host.url).port }
        })
      )
      assert.ok(clients.info()[name].seen)
      assert.equal((await client.listTools()).tools.length, 9)
      const call = (tool, args = {}) => client.callTool({ name: tool, arguments: { spaceId, ...args } })
      call.hasPageTool = async () => (await client.listTools()).tools.some((t) => t.name === 'read_handwriting_page')
      return call
    }
    const gpt = await setup('ChatGPT', chat, plugin, 'PEERNOTES_CHATGPT_TOKEN')
    const anthropic = await setup('Claude', claude, manifest.server.mcp_config, 'PEERNOTES_CLAUDE_TOKEN')
    const helper = 'peernotes-mcp.cjs'
    const generic = await setup(
      'MCP',
      { [helper]: await readFile(new URL('../main/assistants/' + helper, import.meta.url)) },
      { command: 'node', args: [helper, 'mcp'] },
      'PEERNOTES_MCP_TOKEN'
    )
    const read = async (call) => await call('read_note', { noteId })
    assert.ok((await read(gpt)).isError)
    assert.ok((await read(generic)).isError)
    const { noteId: inkId } = await core.inkCreate({ spaceId, folderId, name: 'Sketch' })
    await core.noteUpdate(
      { spaceId, noteId: inkId },
      JSON.stringify({
        kind: 'draw',
        id: 'ink-stroke',
        page: 'first',
        color: 1,
        width: 6,
        marker: false,
        points: [40, 40, 20, 440, 360, 60]
      })
    )
    await core.commitNote(core.spaces.get(spaceId), inkId)
    const page = { noteId: inkId, pageNumber: 1 }
    const permission = { client: 'MCP', action: 'handwriting' }
    assert.ok(clients.configure({ ...permission, enabled: true }))
    assert.ok(await generic.hasPageTool())
    assert.ok(!(await gpt.hasPageTool()))
    assert.ok(!(await anthropic.hasPageTool()))
    for (const [name, tool] of [
      ['Claude', anthropic],
      ['ChatGPT', gpt]
    ]) {
      assert.ok(clients.configure({ ...permission, client: name, enabled: true }))
      assert.ok(await tool.hasPageTool())
      assert.ok((await tool('read_handwriting_page', page)).isError)
      assert.ok(clients.configure({ client: name, action: 'grant', spaceId, folderId, level: 'read' }))
      assert.equal((await tool('read_handwriting_page', page)).content[1].mimeType, 'image/png')
      assert.ok(clients.configure({ ...permission, client: name, enabled: false }))
      assert.ok((await tool('read_handwriting_page', page)).isError)
      assert.ok(clients.configure({ client: name, action: 'grant', spaceId, folderId, level: 'inherit' }))
    }
    assert.ok((await generic('read_handwriting_page', page)).isError, 'handwriting needs a folder or space grant')
    clients.configure({ client: 'MCP', action: 'grant', spaceId, folderId, level: 'read' })
    assert.match(JSON.stringify(await read(generic)), /alpha/)
    assert.ok((await generic('append_to_note', { noteId, text: 'no' })).isError)
    assert.doesNotMatch(JSON.stringify(await generic('read_note', { noteId: inkId })), /ink-stroke|points/)
    const image = await generic('read_handwriting_page', page)
    assert.deepEqual(
      image.content.map((i) => i.type),
      ['text', 'image']
    )
    assert.equal(image.content[1].mimeType, 'image/png')
    assert.match(image.content[1].data, /^iVBORw0KGgo/)
    assert.doesNotMatch(JSON.stringify(image), /ink-stroke|points/)
    assert.ok(host.activityList().some((a) => a.client === 'MCP' && a.tool === 'read_handwriting_page' && a.ok))
    assert.doesNotMatch(JSON.stringify(host.activityList()), /ink-stroke|Sketch|iVBORw0KGgo/)
    assert.ok(clients.configure({ ...permission, enabled: false }))
    assert.ok(!(await generic.hasPageTool()))
    assert.ok(clients.configure({ ...permission, enabled: true }))
    assert.ok((await rpc.handle('privacy.set', { spaceId, kind: 'note', id: inkId, private: true })).ok)
    assert.ok((await generic('read_handwriting_page', page)).isError)
    clients.configure({ client: 'MCP', action: 'disconnect' })
    await assert.rejects(generic('list_spaces'), /connection key/)
    clients.configure({ client: 'ChatGPT', action: 'grant', spaceId, level: 'write' })
    assert.match(JSON.stringify(await read(gpt)), /alpha/)
    assert.ok((await read(anthropic)).isError)
    clients.configure({ client: 'Claude', action: 'grant', spaceId, folderId, level: 'read' })
    assert.match(JSON.stringify(await read(anthropic)), /alpha/)
    assert.ok((await anthropic('append_to_note', { noteId, text: 'denied' })).isError)
    assert.equal(state.asked.length, 0)
    const append = gpt('append_to_note', { noteId, text: 'beta' })
    const first = await asked(state, 1)
    assert.equal(first.client, 'ChatGPT')
    assert.equal(first.previous, 'alpha')
    assert.equal(first.text, 'alpha\nbeta')
    broker.respond(first.requestId, 'once')
    assert.deepEqual(saved, [])
    assert.ok(!(await append).isError)
    assert.deepEqual(saved, ['ChatGPT'])
    const stale = gpt('update_note', { noteId, body: 'stale' })
    const second = await asked(state, 2)
    assert.ok((await rpc.handle('privacy.set', { spaceId, kind: 'note', id: noteId, private: true })).ok)
    broker.respond(second.requestId, 'once')
    assert.ok((await stale).isError)
    assert.deepEqual(saved, ['ChatGPT'])
    assert.equal((await core.noteGet({ spaceId, noteId })).body, 'alpha\nbeta')
    for (const client of [gpt, anthropic]) {
      assert.ok((await read(client)).isError)
      assert.equal((await client('search_notes', { query: 'alpha' })).content[0].text, '[]')
      assert.doesNotMatch(JSON.stringify(await client('get_tree')), /Plan/)
    }
    assert.doesNotMatch(JSON.stringify(host.activityList()), /alpha|beta|Plan|stale/)
    clients.configure({ client: 'ChatGPT', action: 'disconnect' })
    await assert.rejects(gpt('list_spaces'), /connection key/)
    assert.ok(!(await anthropic('list_spaces')).isError)
    host.close()
    await assert.rejects(anthropic('list_spaces'), /Open PeerNotes|connection key/)
  } finally {
    broker.denyAll()
    await Promise.allSettled(connections.map((c) => c.close()))
    if (host?.state.running) host.close()
    await core.close()
    await rm(dir, { recursive: true, force: true })
  }
})
