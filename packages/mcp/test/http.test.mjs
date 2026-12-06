import { register } from 'node:module'
import http from 'node:http'
import net from 'node:net'
import { networkInterfaces } from 'node:os'

register(new URL('./ts-extension-loader.mjs', import.meta.url).toString())

const { startMcpHttp } = await import('../src/http.ts')
const { ActivityLog } = await import('../src/activity.ts')
const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js')

function assert(condition, message) {
  if (!condition) {
    throw new Error(`ASSERTION FAILED: ${message}`)
  }
}

function mockDispatcher() {
  return {
    calls: [],
    async handle(method, params) {
      this.calls.push({ method, params })
      if (method === 'list_spaces') {
        return { ok: true, result: [{ spaceId: 'Personal', name: 'Personal' }] }
      }
      if (method === 'read_note') {
        return { ok: true, result: { noteId: params.noteId, body: 'hello world' } }
      }
      if (method === 'create_note') {
        return { ok: true, result: { noteId: 'new-1', name: params.name } }
      }
      return { ok: true, result: null }
    }
  }
}

function request(url, { method = 'GET', path, headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(path ?? '', url)
    const req = http.request(
      {
        hostname: u.hostname,
        port: u.port,
        path: u.pathname + u.search,
        method,
        headers
      },
      (res) => {
        let data = ''
        res.setEncoding('utf8')
        res.on('data', (chunk) => {
          data += chunk
        })
        res.on('end', () => resolve({ status: res.statusCode, body: data }))
      }
    )
    req.on('error', reject)
    if (body !== undefined) req.write(body)
    req.end()
  })
}

async function createClient(url, token) {
  const transport = new StreamableHTTPClientTransport(url, {
    requestInit: {
      headers: { Authorization: `Bearer ${token}` }
    }
  })
  const client = new Client({ name: 'peernotes-mcp-test-client', version: '0.1.0' })
  await client.connect(transport)
  return { client, close: () => client.close() }
}

function findNonLoopbackIp() {
  const ifaces = networkInterfaces()
  for (const list of Object.values(ifaces)) {
    for (const iface of list ?? []) {
      if (iface.family === 'IPv4' && !iface.internal) {
        return iface.address
      }
    }
  }
  return null
}

async function run() {
  // --- Basic loopback server ---
  const dispatcher = mockDispatcher()
  const tokenStore = { token: 'test-token-1234' }
  const perms = {
    spaces: { Personal: 'read' },
    customizeAppearance: false,
    manageTemplatesSmartFolders: false,
    askBeforeEachWrite: false
  }

  const server = await startMcpHttp({
    dispatcher,
    port: 0,
    getToken: () => tokenStore.token,
    getPermissions: () => perms,
    getServerState: () => ({ spaces: [{ spaceId: 'Personal', name: 'Personal' }] })
  })

  // /healthz is public (no auth) and leaks nothing.
  const health = await request(server.url, { method: 'GET', path: '/healthz' })
  assert(health.status === 200, `healthz should be 200, got ${health.status}`)
  assert(health.body === '{"ok":true}', `healthz body should be exact {"ok":true}, got ${health.body}`)

  // Wrong path → 404.
  const notFound = await request(server.url, {
    method: 'GET',
    path: '/other',
    headers: { Authorization: `Bearer ${tokenStore.token}` }
  })
  assert(notFound.status === 404, `unknown path should be 404, got ${notFound.status}`)

  // No token → 401.
  const noAuth = await request(server.url, { method: 'POST', path: '/mcp', headers: {} })
  assert(noAuth.status === 401, `missing token should be 401, got ${noAuth.status}`)

  // Wrong token → 401.
  const badAuth = await request(server.url, {
    method: 'POST',
    path: '/mcp',
    headers: { Authorization: 'Bearer wrong-token' }
  })
  assert(badAuth.status === 401, `wrong token should be 401, got ${badAuth.status}`)

  // Origin header → 403.
  const origin = await request(server.url, {
    method: 'POST',
    path: '/mcp',
    headers: {
      Authorization: `Bearer ${tokenStore.token}`,
      Origin: 'http://evil.example'
    }
  })
  assert(origin.status === 403, `Origin header should be 403, got ${origin.status}`)

  // Payload too large → 413 (Content-Length checked).
  const big = 'x'.repeat(MaxBody())
  const tooBig = await request(server.url, {
    method: 'POST',
    path: '/mcp',
    headers: {
      Authorization: `Bearer ${tokenStore.token}`,
      'Content-Type': 'application/json',
      'Content-Length': String(Buffer.byteLength(big))
    },
    body: big
  })
  assert(tooBig.status === 413, `>4 MB body should be 413, got ${tooBig.status}`)

  // Successful SDK client round-trip.
  const client1 = await createClient(server.url, tokenStore.token)
  const { contents } = await client1.client.readResource({ uri: 'peernotes://settings-schema' })
  assert(contents[0]?.text === '{}', 'headless HTTP host should advertise no settings')
  const listResult = await client1.client.callTool({ name: 'list_spaces', arguments: {} })
  const listText = listResult.content.find((c) => c.type === 'text')?.text
  assert(listText && listText.includes('Personal'), 'list_spaces should return Personal space')

  const readResult = await client1.client.callTool({
    name: 'read_note',
    arguments: { spaceId: 'Personal', noteId: 'n1' }
  })
  const readText = readResult.content.find((c) => c.type === 'text')?.text
  assert(readText && readText.includes('hello world'), 'read_note should return note body')
  await client1.close()

  // Token rotation mid-test.
  tokenStore.token = 'rotated-token-5678'
  const oldToken = await request(server.url, {
    method: 'POST',
    path: '/mcp',
    headers: { Authorization: 'Bearer test-token-1234' }
  })
  assert(oldToken.status === 401, 'old token should be rejected after rotation')

  const client2 = await createClient(server.url, tokenStore.token)
  const listAfterRotate = await client2.client.callTool({ name: 'list_spaces', arguments: {} })
  const textAfterRotate = listAfterRotate.content.find((c) => c.type === 'text')?.text
  assert(textAfterRotate && textAfterRotate.includes('Personal'), 'new token should work after rotation')
  await client2.close()

  // Permission flip mid-test.
  perms.spaces.Personal = 'off'
  const client3 = await createClient(server.url, tokenStore.token)
  const denied = await client3.client.callTool({
    name: 'read_note',
    arguments: { spaceId: 'Personal', noteId: 'n1' }
  })
  assert(denied.isError, 'read_note should be denied after permission flip')
  const deniedText = denied.content.find((c) => c.type === 'text')?.text
  assert(deniedText && deniedText.includes('No read permission'), 'denial should mention missing read permission')
  await client3.close()

  await server.close().catch(() => {})

  // --- Caller-supplied activity log + per-request hook ---
  const shared = new ActivityLog()
  const events = []
  let hooks = 0
  const serverA = await startMcpHttp({
    dispatcher: {
      async handle(method) {
        events.push('dispatch:' + method)
        return { ok: true, result: null }
      }
    },
    port: 0,
    getToken: () => 'hook-token',
    getPermissions: () => ({
      spaces: { Personal: 'read' },
      customizeAppearance: false,
      manageTemplatesSmartFolders: false,
      askBeforeEachWrite: false
    }),
    getServerState: () => ({ spaces: [] }),
    activity: shared,
    onRequest: async () => {
      hooks++
      events.push('hook:' + hooks)
    }
  })

  // Unauthorized requests never reach the hook.
  const unauth = await request(serverA.url, { method: 'POST', path: '/mcp', headers: {} })
  assert(unauth.status === 401, `missing token should be 401, got ${unauth.status}`)
  assert(hooks === 0, 'onRequest must not run for unauthorized requests')

  // The hook is awaited before each handled request dispatches.
  const client5 = await createClient(serverA.url, 'hook-token')
  const read = await client5.client.callTool({
    name: 'read_note',
    arguments: { spaceId: 'Personal', noteId: 'n1' }
  })
  assert(!read.isError, 'read_note should succeed on the activity-test server')
  assert(events[events.length - 1] === 'dispatch:read_note', 'onRequest should run before the tool dispatch')
  assert(String(events[events.length - 2]).startsWith('hook:'), 'the tool call request should have run the hook first')
  assert(hooks >= 2, 'the hook should run for initialize and the tool call')
  await client5.close()

  // Tool calls land in the caller-supplied log (tool name only, no arguments).
  let logged = null
  for (let i = 0; i < 50 && logged === null; i++) {
    logged = shared.list().find((e) => e.tool === 'read_note') ?? null
    if (logged === null) await new Promise((resolve) => setTimeout(resolve, 20))
  }
  assert(logged !== null, 'the caller-supplied activity log should record read_note')

  await serverA.close().catch(() => {})

  // --- Host allow-list vs /healthz (loopback bind, runs on every machine) ---
  const hostWarnings = []
  const serverH = await startMcpHttp({
    dispatcher: mockDispatcher(),
    host: '127.0.0.1',
    port: 0,
    logger: { info() {}, warn: (m) => hostWarnings.push(m), error() {} },
    getToken: () => 'token',
    getPermissions: () => perms,
    getServerState: () => ({ spaces: [] })
  })
  const hUrl = serverH.url
  const hHealth = await request(hUrl, { method: 'GET', path: '/healthz', headers: { Host: 'notes.example.com' } })
  assert(hHealth.status === 200, `healthz with foreign Host should be 200, got ${hHealth.status}`)
  assert(hHealth.body === '{"ok":true}', `healthz body should be {"ok":true}, got ${hHealth.body}`)
  const hMcp = await request(hUrl, {
    method: 'POST',
    path: '/mcp',
    headers: { Authorization: 'Bearer token', Host: 'notes.example.com' }
  })
  assert(hMcp.status === 403, `/mcp with foreign Host should be 403, got ${hMcp.status}`)
  // HTTP/1.0 may omit Host entirely; the log names that case instead of printing nothing.
  const noHost = await new Promise((resolve, reject) => {
    const u = new URL(hUrl)
    const socket = net.connect(Number(u.port), u.hostname, () => socket.end('POST /mcp HTTP/1.0\r\n\r\n'))
    let data = ''
    socket.setEncoding('utf8')
    socket.on('data', (chunk) => (data += chunk))
    socket.on('end', () => resolve(data))
    socket.on('error', reject)
  })
  assert(/^HTTP\/1\.[01] 403/.test(noHost), `/mcp with no Host should be 403, got ${noHost.split('\r\n')[0]}`)
  assert(
    hostWarnings.includes('MCP request rejected: disallowed Host notes.example.com'),
    `foreign Host is logged: ${JSON.stringify(hostWarnings)}`
  )
  assert(
    hostWarnings.includes('MCP request rejected: disallowed Host <missing>'),
    `missing Host is logged as <missing>: ${JSON.stringify(hostWarnings)}`
  )
  await serverH.close().catch(() => {})

  // --- Non-loopback bind + Host allow-list ---
  const publicIp = findNonLoopbackIp()
  if (publicIp) {
    const server2 = await startMcpHttp({
      dispatcher: mockDispatcher(),
      host: publicIp,
      port: 0,
      allowedHosts: [`${publicIp}`],
      getToken: () => 'token',
      getPermissions: () => perms,
      getServerState: () => ({ spaces: [] })
    })

    const allowedHostUrl = `http://${publicIp}:${new URL(server2.url).port}/mcp`

    // Host in allow-list works.
    const client4 = await createClient(allowedHostUrl, 'token')
    const ok = await client4.client.callTool({ name: 'list_spaces', arguments: {} })
    assert(!ok.isError, 'request from allowed Host should succeed')
    await client4.close()

    // Host not in allow-list → 403.
    const badHost = await request(allowedHostUrl, {
      method: 'POST',
      path: '/mcp',
      headers: {
        Authorization: 'Bearer token',
        Host: 'evil.com:12345'
      }
    })
    assert(badHost.status === 403, `disallowed Host should be 403, got ${badHost.status}`)

    // /healthz does not depend on the Host allow-list (Docker HEALTHCHECK).
    const badHostHealth = await request(allowedHostUrl, {
      method: 'GET',
      path: '/healthz',
      headers: { Host: 'evil.com:12345' }
    })
    assert(badHostHealth.status === 200, `healthz with disallowed Host should be 200, got ${badHostHealth.status}`)
    assert(badHostHealth.body === '{"ok":true}', `healthz body should be {"ok":true}, got ${badHostHealth.body}`)

    await server2.close().catch(() => {})
  } else {
    console.warn('SKIP: no non-loopback IPv4 interface available for Host allow-list test')
  }

  // --- Activity: descriptions survive the per-request buffer; denied calls are logged ---
  {
    const recorded = []
    class RecordingLog extends ActivityLog {
      log(entry) {
        recorded.push(entry)
        super.log(entry)
      }
    }
    const rec = new RecordingLog()
    const serverA2 = await startMcpHttp({
      dispatcher: mockDispatcher(),
      port: 0,
      getToken: () => 'act-token',
      getPermissions: () => ({ ...perms, spaces: { Personal: 'read' } }),
      getServerState: () => ({ spaces: [{ spaceId: 'Personal', name: 'Personal' }] }),
      activity: rec
    })
    const c = await createClient(serverA2.url, 'act-token')
    await c.client.callTool({ name: 'read_note', arguments: { spaceId: 'Personal', noteId: 'n1' } })
    const listed = rec.list().find((e) => e.tool === 'read_note')
    assert(listed, 'read_note should be in the shared activity log')
    assert(
      listed.description === 'Read read_note in Personal',
      `description should be carried through, got "${listed.description}"`
    )

    // perms give Personal read only: the write is denied before dispatch.
    let denied
    try {
      denied = await c.client.callTool({
        name: 'create_note',
        arguments: { spaceId: 'Personal', name: 'Secret', body: 'secret body' }
      })
    } catch {
      denied = { isError: true }
    }
    assert(denied.isError, 'write on a read-only space should be denied')
    const deniedEntry = recorded.find((e) => e.tool === 'create_note')
    assert(deniedEntry, 'denied call should still be logged')
    assert(deniedEntry.ok === false, 'denied call should be logged with ok=false')
    assert(
      typeof deniedEntry.errorCode === 'string' && deniedEntry.errorCode.length > 0,
      'denied call should carry an errorCode'
    )
    assert(!JSON.stringify(recorded).includes('secret body'), 'denied entry must not include arguments')
    await c.close()
    await serverA2.close().catch(() => {})
  }

  // --- Wildcard bind with a configured public host reports that host's https URL ---
  {
    const serverW = await startMcpHttp({
      dispatcher: mockDispatcher(),
      host: '0.0.0.0',
      port: 0,
      allowedHosts: ['notes.example.com'],
      getToken: () => 'token',
      getPermissions: () => perms,
      getServerState: () => ({ spaces: [] })
    })
    assert(
      serverW.url === 'https://notes.example.com/mcp',
      `wildcard bind should report the allowed host, got ${serverW.url}`
    )
    await serverW.close().catch(() => {})
  }

  // --- Approval hook reaches the per-request server ---
  {
    const d = mockDispatcher()
    let answer = true
    const asked = []
    const serverQ = await startMcpHttp({
      dispatcher: d,
      port: 0,
      getToken: () => 'token-q',
      getPermissions: () => ({ ...perms, spaces: { Personal: 'write' }, askBeforeEachWrite: true }),
      getServerState: () => ({ spaces: [] }),
      approveWrite: async (req) => {
        asked.push(req.tool)
        return answer
      }
    })
    const { client, close } = await createClient(serverQ.url, 'token-q')
    const ok = await client.callTool({ name: 'create_note', arguments: { spaceId: 'Personal', name: 'Q', body: '' } })
    assert(!ok.isError, 'approved write over HTTP should succeed')
    answer = false
    const no = await client.callTool({ name: 'create_note', arguments: { spaceId: 'Personal', name: 'Q2', body: '' } })
    assert(no.isError, 'refused write over HTTP should fail')
    assert(d.calls.filter((c) => c.method === 'create_note').length === 1, 'only the approved write is dispatched')
    assert(asked.length === 2, 'approver asked for both writes')
    await close()
    await serverQ.close().catch(() => {})
  }

  // --- Empty configured token fails closed ---
  const serverE = await startMcpHttp({
    dispatcher: mockDispatcher(),
    port: 0,
    getToken: () => '',
    getPermissions: () => perms,
    getServerState: () => ({ spaces: [] })
  })
  const emptyNoHeader = await request(serverE.url, { method: 'POST', path: '/mcp', headers: {} })
  assert(
    emptyNoHeader.status === 401,
    `empty token with no Authorization header should be 401, got ${emptyNoHeader.status}`
  )
  const emptyBareBearer = await request(serverE.url, {
    method: 'POST',
    path: '/mcp',
    headers: { Authorization: 'Bearer' }
  })
  assert(
    emptyBareBearer.status === 401,
    `empty token with "Authorization: Bearer" should be 401, got ${emptyBareBearer.status}`
  )
  const emptyBearerSpace = await request(serverE.url, {
    method: 'POST',
    path: '/mcp',
    headers: { Authorization: 'Bearer ' }
  })
  assert(
    emptyBearerSpace.status === 401,
    `empty token with "Authorization: Bearer " should be 401, got ${emptyBearerSpace.status}`
  )
  await serverE.close().catch(() => {})

  console.log('PASS')
}

function MaxBody() {
  return 4 * 1024 * 1024 + 1024
}

run().catch((err) => {
  console.error(err)
  process.exit(1)
})
