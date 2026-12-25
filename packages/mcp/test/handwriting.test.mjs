// Run by core-tools.test.mjs against an isolated core and the real HTTP transport.
import assert from 'node:assert/strict'
import { crc32, inflateSync } from 'node:zlib'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { INK_HEADER, PAGE_HEIGHT, PAGE_WIDTH } from '../../shared/src/ink.ts'
import { ActivityLog, createCoreToolDispatcher, readWritingPage, startMcpHttp } from '../src/index.ts'
import { renderPage } from '../src/handwriting.ts'

const tool = 'read_handwriting_page'
const draw = {
  kind: 'draw',
  id: 'neverExposeId',
  page: 'first',
  color: 1,
  width: 5,
  marker: false,
  points: [40, 40, 20, 800, 40, 30],
  author: 'hidden metadata'
}

// Check the actual image, including the absence of embedded text or ancillary chunks.
function decode(data) {
  const bytes = Buffer.from(data, 'base64')
  assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
  let offset = 8
  function chunk(kind) {
    const n = bytes.readUInt32BE(offset)
    assert.equal(bytes.toString('ascii', offset + 4, offset + 8), kind)
    const payload = bytes.subarray(offset + 8, offset + 8 + n)
    assert.equal(crc32(bytes.subarray(offset + 4, offset + 8 + n)), bytes.readUInt32BE(offset + 8 + n))
    offset += 12 + n
    return payload
  }
  const header = chunk('IHDR')
  assert.equal(header.readUInt32BE(0), PAGE_WIDTH)
  assert.equal(header.readUInt32BE(4), PAGE_HEIGHT)
  assert.deepEqual([...header.subarray(8)], [8, 2, 0, 0, 0])
  const pixels = inflateSync(chunk('IDAT'))
  assert.equal(pixels.length, PAGE_HEIGHT * (PAGE_WIDTH * 3 + 1))
  chunk('IEND')
  assert.equal(offset, bytes.length)
  return (x, y) => {
    const row = y * (PAGE_WIDTH * 3 + 1)
    assert.equal(pixels[row], 0)
    return [...pixels.subarray(row + 1 + x * 3, row + 4 + x * 3)]
  }
}

export async function testHandwriting(core, rpc, spaceId, folderId) {
  const text =
    INK_HEADER +
    [
      draw,
      { ...draw, id: 'marker', color: 6, marker: true, points: [40, 80, 0, 800, 80, 10, 40, 80, 0] },
      { kind: 'page', id: 'new', page: 'second', paper: 'grid' },
      { ...draw, id: 'tap', page: 'second', points: [40, 40, 50] }
    ]
      .map((row) => JSON.stringify(row) + '\n')
      .join('')
  const { noteId } = await core.noteCreateText({ spaceId, folderId, name: 'Confidential example', text }, true)
  const args = { spaceId, noteId, pageNumber: 1 }
  const permissions = {
    client: 'MCP',
    spaces: {},
    folders: { [spaceId]: { [folderId]: 'read' } },
    allowHandwriting: false
  }
  const activity = new ActivityLog()
  const dispatcher = createCoreToolDispatcher(rpc)
  const connections = () => [
    { token: 'dedicated', permissions },
    { token: 'other', permissions: { ...permissions, client: 'ChatGPT', allowHandwriting: false } }
  ]
  const desktop = await startMcpHttp({ port: 0, connections, dispatcher, activity })
  const remote = await startMcpHttp({
    port: 0,
    getToken: () => 'server',
    getPermissions: () => permissions,
    dispatcher
  })
  const clients = []
  async function connect(host, token) {
    const client = new Client({ name: 'MCP', version: '1.0.0' })
    clients.push(client)
    await client.connect(
      new StreamableHTTPClientTransport(host.url, { requestInit: { headers: { Authorization: 'Bearer ' + token } } })
    )
    return client
  }
  const listed = async (client) => (await client.listTools()).tools.some((t) => t.name === tool)
  const call = (client, extra = {}) => client.callTool({ name: tool, arguments: { ...args, ...extra } })
  const denied = async (promise) => {
    const result = await promise
    assert.ok(result.isError)
    assert.ok(result.content.every((c) => c.type === 'text'))
    assert.doesNotMatch(JSON.stringify(result), /neverExposeId|hidden metadata|Confidential example|image\/png/)
  }
  try {
    const client = await connect(desktop, 'dedicated')
    assert.equal(await listed(client), false)
    await denied(call(client, { client: 'MCP', allowHandwriting: true }))
    permissions.allowHandwriting = true
    assert.equal(await listed(client), true)
    for (const other of [await connect(desktop, 'other'), await connect(remote, 'server')]) {
      assert.equal(await listed(other), false)
      await denied(call(other))
    }
    const result = await call(client)
    assert.ok(!result.isError)
    assert.equal(result.content.length, 2)
    assert.deepEqual(JSON.parse(result.content[0].text), { pageNumber: 1, pageCount: 2 })
    const image = result.content[1]
    assert.equal((await readWritingPage(rpc, args)).data, image.data)
    assert.equal(image.type, 'image')
    assert.equal(image.mimeType, 'image/png')
    assert.ok(JSON.stringify(result).length < 4 * 1024 * 1024)
    const first = decode(image.data)
    assert.deepEqual(first(100, 10), [32, 88, 176])
    assert.deepEqual(first(100, 20), [247, 228, 172], 'a retraced marker only tints once')
    const second = decode((await call(client, { pageNumber: 2 })).content[1].data)
    assert.deepEqual(second(10, 10), [32, 88, 176])
    assert.deepEqual(second(100, 10), [255, 254, 250], 'no pen from another page')
    assert.deepEqual(second(32, 10), [211, 223, 235], 'grid from second page')
    for (const pageNumber of [0, 1.5, 3]) await denied(call(client, { pageNumber }))
    await denied(call(client, { path: 'do-not-use' }))
    assert.ok(activity.list().some((entry) => entry.tool === tool && entry.client === 'MCP' && entry.ok))
    assert.doesNotMatch(
      JSON.stringify(activity.list()),
      /neverExposeId|hidden metadata|Confidential example|image\/png|iVBOR/
    )
    permissions.allowHandwriting = false
    await denied(call(client))
    permissions.allowHandwriting = true
    permissions.folders[spaceId][folderId] = 'off'
    await denied(call(client))
    permissions.folders[spaceId][folderId] = 'read'
    assert.ok((await rpc.handle('privacy.set', { spaceId, kind: 'note', id: noteId, private: true })).ok)
    await denied(call(client))
    await assert.rejects(readWritingPage(rpc, args))
    assert.ok(activity.list().some((entry) => entry.tool === tool && entry.client === 'MCP' && entry.ok === false))
  } finally {
    await Promise.all(clients.map((client) => client.close()))
    await Promise.all([desktop.close(), remote.close()])
  }
  const zigzag = Array.from({ length: 1500 }, () => [0, 0, 10, 4096, 5792, 20]).flat()
  const snapshot = { paper: 'plain', pageNumber: 1, pageCount: 1, strokes: [{ ...draw, width: 48, points: zigzag }] }
  assert.throws(() => renderPage(snapshot), /Page too complex/)
  // Check both slopes against a direct point-to-segment distance test. A
  // repeated point and an edge tap exercise the zero-length case.
  const lines = [
    [25, 65, 46, 12],
    [115, 13, 64, 25],
    [90, 45, 90, 70],
    [110, 64, 110, 64]
  ]
  const strokes = lines.map(([x, y, u, v]) => ({ ...draw, points: [4 * x, 4 * y, 50, 4 * u, 4 * v, 50] }))
  strokes.push({ ...draw, width: 1, points: [4 * PAGE_WIDTH, 4 * PAGE_HEIGHT, 15] })
  const pixel = decode(renderPage({ ...snapshot, strokes }).data)
  for (let x = 20; x <= 120; x++)
    for (let y = 5; y <= 76; y++) {
      const onLine = lines.some(([a, b, c, d]) => {
        const dx = c - a,
          dy = d - b
        const t = Math.min(1, Math.max(0, ((x - a) * dx + (y - b) * dy) / (dx * dx + dy * dy || 1)))
        return Math.hypot(x - a - dx * t, y - b - dy * t) <= draw.width / 2
      })
      assert.equal(pixel(x, y)[0] === 32, onLine, 'ink at ' + x + ',' + y)
    }
  assert.deepEqual(pixel(PAGE_WIDTH - 1, PAGE_HEIGHT - 1), [32, 88, 176])
  const heavy = createCoreToolDispatcher({ assistant: async () => snapshot })
  const rejected = await heavy.handle(tool, args, { permissions: () => permissions })
  assert.deepEqual(rejected, { ok: false, error: { code: 'NOT_FOUND', message: 'Item unavailable' } })
  const revoked = createCoreToolDispatcher({
    assistant: async () => {
      permissions.allowHandwriting = false
      return { ...snapshot, strokes: [draw] }
    }
  })
  assert.deepEqual(await revoked.handle(tool, args, { permissions: () => permissions }), rejected)
  console.log('PASS MCP-only page PNG, privacy, opt-in, revocation, activity and render limits')
}
