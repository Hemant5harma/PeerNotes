// fix-mcp-ask-before-write: settings defaults, the approval broker, and the
// real desktop MCP server (main/mcp.js) gating writes on the person's answer.
// Needs main/mcp-lib.cjs: the test script runs scripts/build-mcp.mjs first.
import assert from 'node:assert/strict'
import test from 'node:test'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { cleanWriteMode, cleanAlwaysAllow, createApprovalBroker } = require('../main/mcp-approval.js')

const SPACE = 'a'.repeat(64)

function brokerHarness({ canAsk = true, timeoutMs = 1000, always = [] } = {}) {
  const state = { always: [...always], asked: [], ended: [], saved: 0 }
  const broker = createApprovalBroker({
    timeoutMs,
    getAlwaysAllow: () => state.always,
    rememberAlways: (tool) => {
      state.always = cleanAlwaysAllow([...state.always, tool])
      state.saved++
    },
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

test('a missing or unknown AI changes value means ask', () => {
  assert.equal(cleanWriteMode(undefined), 'ask')
  assert.equal(cleanWriteMode('nonsense'), 'ask')
  assert.equal(cleanWriteMode('ask'), 'ask')
  assert.equal(cleanWriteMode('all'), 'all')
})

test('always-allowed list drops bad entries and duplicates', () => {
  assert.deepEqual(cleanAlwaysAllow(undefined), [])
  assert.deepEqual(cleanAlwaysAllow(['create_note', 'create_note', 'Bad-Name', 7, '', 'x'.repeat(65), 'update_note']), [
    'create_note',
    'update_note'
  ])
  assert.equal(
    cleanAlwaysAllow(
      Array.from({ length: 150 }, (_, i) => 't_' + String.fromCharCode(97 + (i % 26)) + '_' + 'a'.repeat(i % 50))
    ).length <= 100,
    true
  )
})

test('allow once runs the call and asks again next time', async () => {
  const { broker, state } = brokerHarness()
  const first = broker.approve({ tool: 'update_note', spaceId: SPACE })
  const req = await asked(state, 1)
  assert.equal(req.tool, 'update_note')
  assert.equal(req.spaceId, SPACE)
  assert.equal(broker.respond(req.requestId, 'once'), true)
  assert.equal(await first, true)
  assert.deepEqual(state.always, [])
  const second = broker.approve({ tool: 'update_note', spaceId: SPACE })
  const req2 = await asked(state, 2)
  broker.respond(req2.requestId, 'deny')
  assert.equal(await second, false)
})

test('always allow runs the call, saves the tool and stops asking for it', async () => {
  const { broker, state } = brokerHarness()
  const first = broker.approve({ tool: 'create_note', spaceId: SPACE })
  const req = await asked(state, 1)
  broker.respond(req.requestId, 'always')
  assert.equal(await first, true)
  assert.deepEqual(state.always, ['create_note'])
  assert.equal(state.saved, 1)
  assert.equal(await broker.approve({ tool: 'create_note', spaceId: SPACE }), true)
  assert.equal(state.asked.length, 1, 'no second prompt for an always-allowed tool')
})

test('reset empties the list so the tool asks again', async () => {
  const { broker, state } = brokerHarness({ always: ['create_note'] })
  assert.equal(await broker.approve({ tool: 'create_note' }), true)
  state.always = [] // what app.mcpResetAlwaysAllow does
  const p = broker.approve({ tool: 'create_note' })
  const req = await asked(state, 1)
  broker.respond(req.requestId, 'deny')
  assert.equal(await p, false)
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
    getAlwaysAllow: () => [],
    rememberAlways: () => {},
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

// --- The real desktop MCP server, driven over HTTP ---

function stubDispatcher() {
  const calls = []
  return {
    calls,
    async handle(method, params) {
      calls.push({ method, params })
      if (method === 'spaces.list') return { ok: true, result: [{ spaceId: SPACE, name: 'Work' }] }
      if (method === 'notes.createText') return { ok: true, result: { noteId: 'n-' + calls.length } }
      if (method === 'folders.list') return { ok: true, result: [] }
      return { ok: true, result: {} }
    }
  }
}

async function waitRunning(server) {
  for (let i = 0; i < 400 && !server.state.running && server.state.error === null; i++)
    await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(server.state.error, null)
  assert.equal(server.state.running, true)
}

async function connect(server) {
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
  const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js')
  const client = new Client({ name: 'desktop-approval-test', version: '0.0.0' })
  await client.connect(
    new StreamableHTTPClientTransport(new URL(server.url), {
      requestInit: { headers: { Authorization: 'Bearer ' + server.token } }
    })
  )
  return client
}

const createCalls = (d) => d.calls.filter((c) => c.method === 'notes.createText').length

test('desktop server: Ask waits for the approver, Allow everything does not, no restart needed', async () => {
  const { startMcpServer } = require('../main/mcp.js')
  const settings = { mcpWriteMode: 'ask' }
  const spaces = { [SPACE]: 'write' }
  const answers = []
  const d = stubDispatcher()
  const server = startMcpServer(d, {
    port: 19876 + Math.floor(Math.random() * 1000),
    enabled: true,
    token: 't'.repeat(64),
    spaces,
    askBeforeWrite: () => settings.mcpWriteMode !== 'all',
    approveWrite: async (req) => {
      answers.push(req)
      return answers.length !== 2
    }
  })
  try {
    await waitRunning(server)
    const client = await connect(server)
    const args = { spaceId: SPACE, name: 'From AI', body: 'x' }

    const allowed = await client.callTool({ name: 'create_note', arguments: args })
    assert.ok(!allowed.isError, 'approved write runs')
    assert.equal(answers.length, 1)
    assert.equal(answers[0].tool, 'create_note')
    assert.equal(answers[0].spaceId, SPACE)
    assert.equal(createCalls(d), 1)

    const denied = await client.callTool({ name: 'create_note', arguments: args })
    assert.ok(denied.isError, 'refused write fails')
    assert.equal(createCalls(d), 1, 'refused write is not dispatched')

    // Read-only space: ACCESS_DENIED, approver not asked.
    spaces[SPACE] = 'read'
    const ro = await client.callTool({ name: 'create_note', arguments: args })
    assert.ok(ro.isError)
    assert.match(ro.content[0].text, /No write permission/)
    assert.equal(answers.length, 2)
    spaces[SPACE] = 'write'

    // Allow everything, without a restart.
    settings.mcpWriteMode = 'all'
    const free = await client.callTool({ name: 'create_note', arguments: args })
    assert.ok(!free.isError, 'Allow everything writes unasked')
    assert.equal(answers.length, 2, 'approver not asked in Allow everything')
    assert.equal(createCalls(d), 2)
    await client.close()
  } finally {
    server.close()
  }
})

test('desktop server: an always-allowed tool still respects a read-only space', async () => {
  const { startMcpServer } = require('../main/mcp.js')
  const spaces = { [SPACE]: 'read' }
  const { broker, state } = brokerHarness({ always: ['create_note'] })
  const d = stubDispatcher()
  const server = startMcpServer(d, {
    port: 20900 + Math.floor(Math.random() * 1000),
    enabled: true,
    token: 'u'.repeat(64),
    spaces,
    askBeforeWrite: () => true,
    approveWrite: broker.approve
  })
  try {
    await waitRunning(server)
    const client = await connect(server)
    const res = await client.callTool({ name: 'create_note', arguments: { spaceId: SPACE, name: 'N', body: '' } })
    assert.ok(res.isError)
    assert.match(res.content[0].text, /No write permission/)
    assert.equal(state.asked.length, 0)
    assert.equal(createCalls(d), 0)
    await client.close()
  } finally {
    server.close()
  }
})
