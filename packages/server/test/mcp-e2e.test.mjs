import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire, register } from 'node:module'
import { run as initRun } from '../src/commands/init.ts'
import { run as linkRun } from '../src/commands/link.ts'

register(new URL('../../mcp/test/ts-extension-loader.mjs', import.meta.url).toString())

const { startServer } = await import('../src/runtime.ts')

const nodeRequire = createRequire(import.meta.url)
const { SpacesCore, createDispatcher } = nodeRequire('@peernotes/core')
const createTestnet = nodeRequire('hyperdht/testnet')

const silent = () => ({ log() {} })
const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'server-mcp-e2e-test-'))
const keyHex = crypto.randomBytes(32).toString('hex')

function guard(p) {
  p.catch(() => {})
  return p
}

async function waitFor(fn, ms) {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    if (await fn()) return
    await new Promise((r) => setTimeout(r, 150))
  }
  throw new Error('waitFor timed out')
}

function personalOf(core) {
  for (const s of core.spaces.values()) if (s._isPersonal) return s
  return null
}

async function main() {
  const tn = await createTestnet(3)
  const a = new SpacesCore({
    storageDir: fs.mkdtempSync(path.join(tmpBase, 'a-')),
    bootstrap: tn.bootstrap,
    platform: 'windows'
  })
  await a.open()
  await a.ensurePersonalSpace()

  // Init + link the server data dir.
  const dataDir = fs.mkdtempSync(path.join(tmpBase, 'server-'))
  await initRun({ data: dataDir }, { env: { PEERNOTES_SECRET_KEY: keyHex }, logger: silent() })
  const requests = []
  a.on('event', (n, d) => {
    if (n === 'link.request') requests.push(d)
  })
  const lnk = await a.accountLinkCreate()
  const joining = guard(
    linkRun(
      { code: lnk.code, data: dataDir },
      { env: { PEERNOTES_SECRET_KEY: keyHex }, bootstrap: tn.bootstrap, logger: silent() }
    )
  )
  await waitFor(() => requests.length > 0, 60000)
  await a.linkRespond({ linkId: lnk.linkId, requestId: requests.shift().requestId, allow: true })
  await joining

  const personalId = personalOf(a).id
  let sid
  await waitFor(async () => {
    const { devices } = await a.account.devices()
    const serverDev = devices.find((d) => !d.thisDevice)
    if (serverDev) {
      sid = serverDev.deviceId
      return true
    }
    return false
  }, 60000)

  // A writes a note to read back over MCP.
  const folderId = (await a.folderCreate({ spaceId: personalId, name: 'MCP notes' })).folderId
  const { noteId } = await a.noteCreateText({
    spaceId: personalId,
    folderId,
    name: 'MCP note',
    text: 'hello from desktop'
  })

  // Start the server with an ephemeral MCP port.
  const server = await startServer({
    dataDir,
    env: { PEERNOTES_SECRET_KEY: keyHex, PEERNOTES_MCP_PORT: '0' },
    bootstrap: tn.bootstrap,
    logger: silent()
  })
  const status = await server.status()
  const url = status.mcp.url
  const token = fs.readFileSync(path.join(dataDir, 'mcp-token'), 'utf8').trim()
  assert.ok(url, 'MCP url reported')

  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
  const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js')
  async function connect() {
    const transport = new StreamableHTTPClientTransport(url, {
      requestInit: { headers: { Authorization: `Bearer ${token}` } }
    })
    const client = new Client({ name: 'peernotes-mcp-e2e', version: '0.1.0' })
    await client.connect(transport)
    return { client, close: () => client.close() }
  }

  // Default deny: read_note fails before any grant.
  {
    const { client, close } = await connect()
    const r = await client.callTool({ name: 'read_note', arguments: { spaceId: personalId, noteId } })
    assert.equal(r.isError, true, 'read_note denied by default')
    await close()
  }

  // Grant read access.
  await a.settingPut({
    spaceId: personalId,
    key: `device.${sid}.mcp`,
    value: { v: 1, enabled: true, spaces: { [personalId]: 'read' } }
  })
  await waitFor(async () => {
    const { client, close } = await connect()
    const r = await client.callTool({ name: 'read_note', arguments: { spaceId: personalId, noteId } })
    await close()
    return !r.isError
  }, 20000)

  {
    const { client, close } = await connect()
    const read = await client.callTool({ name: 'read_note', arguments: { spaceId: personalId, noteId } })
    assert.ok(!read.isError, 'read_note succeeds with read grant')
    const created = await client.callTool({
      name: 'create_note',
      arguments: { spaceId: personalId, folderId, name: 'nope', body: 'x' }
    })
    assert.equal(created.isError, true, 'create_note denied with read-only grant')
    await close()
  }

  // Grant write access; the new note must appear on the desktop core.
  await a.settingPut({
    spaceId: personalId,
    key: `device.${sid}.mcp`,
    value: { v: 1, enabled: true, spaces: { [personalId]: 'write' } }
  })
  await waitFor(async () => {
    const { client, close } = await connect()
    const created = await client.callTool({
      name: 'create_note',
      arguments: { spaceId: personalId, folderId, name: 'From MCP', body: 'written by MCP' }
    })
    await close()
    return !created.isError
  }, 20000)

  await waitFor(async () => {
    const notes = await a.notesList({ spaceId: personalId })
    return notes.some((n) => n.name === 'From MCP' && !n.deleted)
  }, 20000)

  const d = createDispatcher(() => a)
  assert.ok((await d.handle('privacy.set', { spaceId: personalId, kind: 'note', id: noteId, private: true })).ok)
  await waitFor(async () => {
    const { client, close } = await connect()
    try {
      const result = await client.callTool({ name: 'read_note', arguments: { spaceId: personalId, noteId } })
      return result.isError && result.content[0].text === 'Item unavailable'
    } finally {
      await close()
    }
  }, 20000)
  console.log('mcp-e2e tests passed')
  await server.close()
  await a.close()
  await tn.destroy()
}

await main().catch((err) => {
  console.error(err)
  process.exit(1)
})
