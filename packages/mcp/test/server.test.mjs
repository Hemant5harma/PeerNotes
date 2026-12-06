import { register } from 'node:module'
import assertEqual from 'node:assert/strict'

// Enable extensionless relative import resolution for TypeScript source files.
register(new URL('./ts-extension-loader.mjs', import.meta.url).toString())

const { createMcpServer } = await import('../src/server.ts')
const { ActivityLog } = await import('../src/activity.ts')
const { settingsSchema } = await import('../../shared/src/settings.ts')

// Keeps the raw log entries (ok / errorCode), which ActivityLog.list() drops.
class RecordingLog extends ActivityLog {
  constructor() {
    super()
    this.raw = []
  }
  log(entry) {
    this.raw.push(entry)
    super.log(entry)
  }
}

function assert(condition, message) {
  if (!condition) {
    throw new Error(`ASSERTION FAILED: ${message}`)
  }
}

function mockDispatcher() {
  const calls = []
  return {
    calls,
    async handle(method, params) {
      calls.push({ method, params })
      if (method === 'list_spaces') {
        return { ok: true, result: [{ spaceId: 'Personal', name: 'Personal' }] }
      }
      if (method === 'read_note') {
        return { ok: true, result: { noteId: params.noteId, body: 'hello world' } }
      }
      if (method === 'create_note') {
        return { ok: true, result: { noteId: 'new-1', name: params.name } }
      }
      if (method === 'create_theme') {
        return { ok: true, result: { themeId: 'theme-1' } }
      }
      if (method === 'list_themes') {
        return { ok: true, result: [{ themeId: 'paper', name: 'Paper' }] }
      }
      return { ok: true, result: null }
    }
  }
}

async function run() {
  const uri = 'peernotes://settings-schema'
  for (const settingsPlatform of ['desktop', 'mobile']) {
    const host = await createMcpServer({ dispatcher: mockDispatcher(), settingsPlatform }).connect()
    try {
      const { contents } = await host.client.readResource({ uri })
      const expected = Object.fromEntries(
        Object.entries(settingsSchema)
          .filter(([, entry]) => entry.platforms.includes(settingsPlatform) && entry.mcp !== 'hidden')
          .map(([key, entry]) => [
            key,
            settingsPlatform === 'mobile' && key === 'appearance.writingFont' ? { ...entry, scope: 'device' } : entry
          ])
      )
      assertEqual.deepEqual(contents, [{ uri, text: JSON.stringify(expected, null, 2), mimeType: 'application/json' }])
    } finally {
      await host.client.close()
    }
  }

  // Read tool works
  const dispatcher = mockDispatcher()
  const { connect } = createMcpServer({
    dispatcher,
    permissions: {
      spaces: { Personal: 'read' },
      customizeAppearance: true,
      manageTemplatesSmartFolders: true,
      askBeforeEachWrite: false
    },
    getServerState: () => ({ spaces: [{ spaceId: 'Personal', name: 'Personal' }] })
  })
  const { client } = await connect()

  const listResult = await client.callTool({ name: 'list_spaces', arguments: {} })
  const listText = listResult.content.find((c) => c.type === 'text')?.text
  assert(listText && listText.includes('Personal'), 'list_spaces should return Personal space')

  const readResult = await client.callTool({
    name: 'read_note',
    arguments: { spaceId: 'Personal', noteId: 'n1' }
  })
  const readText = readResult.content.find((c) => c.type === 'text')?.text
  assert(readText && readText.includes('hello world'), 'read_note should return note body')

  // Write denied when space permission is read
  const writeResult = await client.callTool({
    name: 'create_note',
    arguments: { spaceId: 'Personal', name: 'Draft', body: '' }
  })
  assert(writeResult.isError, 'create_note should be denied when permission is read')
  const writeText = writeResult.content.find((c) => c.type === 'text')?.text
  assert(writeText && writeText.includes('No write permission'), 'denial should mention missing write permission')

  // get_daily_note creates the daily folder/note, so a read-only space must refuse it (A6)
  const dailyResult = await client.callTool({ name: 'get_daily_note', arguments: { spaceId: 'Personal' } })
  assert(dailyResult.isError, 'get_daily_note should be denied when permission is read')
  const dailyText = dailyResult.content.find((c) => c.type === 'text')?.text
  assert(
    dailyText && dailyText.includes('No write permission'),
    'get_daily_note denial should mention missing write permission'
  )

  // Customization denied when customizeAppearance false
  const noCustomize = createMcpServer({
    dispatcher: mockDispatcher(),
    permissions: {
      spaces: {},
      customizeAppearance: false,
      manageTemplatesSmartFolders: false,
      askBeforeEachWrite: false
    }
  })
  const { client: client2 } = await noCustomize.connect()
  const themeResult = await client2.callTool({
    name: 'create_theme',
    arguments: {
      theme: {
        id: 'custom',
        name: 'Custom',
        mode: 'light',
        tokens: { color: { accent: { name: 'Blue', hex: '#0000FF' } } }
      }
    }
  })
  assert(themeResult.isError, 'create_theme should be denied when customizeAppearance is false')
  const themeText = themeResult.content.find((c) => c.type === 'text')?.text
  assert(
    themeText && themeText.includes('Customize appearance permission denied'),
    'denial should mention customize permission'
  )

  // Prompt works
  const promptResult = await client.getPrompt({ name: 'daily_review' })
  assert(promptResult.messages.length === 1, 'daily_review prompt should return one message')
  assert(promptResult.messages[0].role === 'user', 'prompt message should be from user')

  // Customization read works
  const themesResult = await client.callTool({ name: 'list_themes', arguments: {} })
  const themesText = themesResult.content.find((c) => c.type === 'text')?.text
  assert(themesText && themesText.includes('Paper'), 'list_themes should return Paper theme')

  await client.close()
  await client2.close()

  // get_daily_note succeeds when the space has write permission (A6)
  const dailyWriteServer = createMcpServer({
    dispatcher: mockDispatcher(),
    permissions: {
      spaces: { Personal: 'write' },
      customizeAppearance: true,
      manageTemplatesSmartFolders: true,
      askBeforeEachWrite: false
    }
  })
  const { client: clientDaily } = await dailyWriteServer.connect()
  const dailyOk = await clientDaily.callTool({ name: 'get_daily_note', arguments: { spaceId: 'Personal' } })
  assert(!dailyOk.isError, 'get_daily_note should succeed when permission is write')
  await clientDaily.close()

  // Rate-limiting kicks in after 60 writes
  const writeDispatcher = mockDispatcher()
  const writeServer = createMcpServer({
    dispatcher: writeDispatcher,
    permissions: {
      spaces: { Personal: 'write' },
      customizeAppearance: true,
      manageTemplatesSmartFolders: true,
      askBeforeEachWrite: false
    }
  })
  const { client: client3 } = await writeServer.connect()
  for (let i = 0; i < 60; i++) {
    const res = await client3.callTool({
      name: 'create_note',
      arguments: { spaceId: 'Personal', name: `Note ${i}`, body: '' }
    })
    assert(!res.isError, `write ${i + 1} should succeed before rate limit`)
  }
  const overResult = await client3.callTool({
    name: 'create_note',
    arguments: { spaceId: 'Personal', name: 'Over', body: '' }
  })
  assert(overResult.isError, '61st write should be rate limited')
  const overText = overResult.content.find((c) => c.type === 'text')?.text
  assert(overText && overText.includes('Rate limit exceeded'), 'rate limit error should be reported')

  await client3.close()

  // --- Optional per-write approval (askBeforeEachWrite) ---
  function askPerms(spaces = { Personal: 'write' }) {
    return { spaces, customizeAppearance: true, manageTemplatesSmartFolders: true, askBeforeEachWrite: true }
  }
  const textOf = (res) => res.content.find((c) => c.type === 'text')?.text ?? ''

  // No approver: the gate fails with APPROVAL_REQUIRED and nothing is dispatched.
  {
    const d = mockDispatcher()
    const { connect } = createMcpServer({ dispatcher: d, permissions: askPerms() })
    const { client } = await connect()
    const res = await client.callTool({ name: 'create_note', arguments: { spaceId: 'Personal', name: 'X', body: '' } })
    assert(res.isError && textOf(res).includes('Approval required'), 'no approver should fail with APPROVAL_REQUIRED')
    assert(!d.calls.some((c) => c.method === 'create_note'), 'no approver: create_note must not be dispatched')
    await client.close()
  }

  // Approved write runs; the approver is asked once with the tool and space.
  {
    const d = mockDispatcher()
    const asked = []
    const { connect } = createMcpServer({
      dispatcher: d,
      permissions: askPerms(),
      approveWrite: async (req) => {
        asked.push(req)
        return true
      }
    })
    const { client } = await connect()
    const res = await client.callTool({
      name: 'create_note',
      arguments: { spaceId: 'Personal', name: 'Yes', body: '' }
    })
    assert(!res.isError, 'approved create_note should succeed')
    assert(
      d.calls.some((c) => c.method === 'create_note'),
      'approved create_note should be dispatched'
    )
    assert(
      asked.length === 1 && asked[0].tool === 'create_note' && asked[0].spaceId === 'Personal',
      'approver asked once with tool and space'
    )
    await client.close()
  }

  // Refused write: APPROVAL_DENIED, not dispatched, logged as denied.
  {
    const d = mockDispatcher()
    const activity = new RecordingLog()
    const { connect } = createMcpServer({
      dispatcher: d,
      permissions: askPerms(),
      activity,
      approveWrite: async () => false
    })
    const { client } = await connect()
    const res = await client.callTool({
      name: 'update_note',
      arguments: { spaceId: 'Personal', noteId: 'n1', body: 'new' }
    })
    assert(res.isError && textOf(res).includes('declined'), 'refused update_note should fail with APPROVAL_DENIED')
    assert(!d.calls.some((c) => c.method === 'update_note'), 'refused update_note must not be dispatched')
    const denied = activity.raw.find((e) => e.tool === 'update_note')
    assert(
      denied && denied.ok === false && denied.errorCode === 'APPROVAL_DENIED',
      'activity log records the denied call'
    )
    await client.close()
  }

  // An approver that throws its own McpError keeps that code.
  {
    const { McpError } = await import('../src/permissions.ts')
    const activity = new RecordingLog()
    const { connect } = createMcpServer({
      dispatcher: mockDispatcher(),
      permissions: askPerms(),
      activity,
      approveWrite: async () => {
        throw new McpError('APPROVAL_TIMEOUT', 'No answer in time')
      }
    })
    const { client } = await connect()
    const res = await client.callTool({ name: 'create_note', arguments: { spaceId: 'Personal', name: 'T', body: '' } })
    assert(res.isError && textOf(res).includes('No answer in time'), 'approver error should surface')
    assert(
      activity.raw.some((e) => e.errorCode === 'APPROVAL_TIMEOUT'),
      'approver error code is logged'
    )
    await client.close()
  }

  // Permission is checked before asking; reads never ask.
  {
    const d = mockDispatcher()
    let asks = 0
    const { connect } = createMcpServer({
      dispatcher: d,
      permissions: askPerms({ Personal: 'read' }),
      approveWrite: async () => {
        asks++
        return true
      }
    })
    const { client } = await connect()
    const w = await client.callTool({ name: 'create_note', arguments: { spaceId: 'Personal', name: 'R', body: '' } })
    assert(w.isError && textOf(w).includes('No write permission'), 'read-only space should fail with ACCESS_DENIED')
    const r = await client.callTool({ name: 'read_note', arguments: { spaceId: 'Personal', noteId: 'n1' } })
    assert(!r.isError && textOf(r).includes('hello world'), 'read_note should work without asking')
    assert(asks === 0, 'approver must not be asked for a denied write or a read')
    await client.close()
  }

  // Customize and manage writes go through the same gate.
  {
    const d = mockDispatcher()
    const asked = []
    const { connect } = createMcpServer({
      dispatcher: d,
      permissions: askPerms(),
      approveWrite: async (req) => {
        asked.push(req.tool)
        return req.tool === 'create_template'
      }
    })
    const { client } = await connect()
    const theme = await client.callTool({ name: 'apply_theme', arguments: { themeId: 'paper' } })
    assert(theme.isError && textOf(theme).includes('declined'), 'refused customize write should fail')
    assert(!d.calls.some((c) => c.method === 'apply_theme'), 'refused customize write must not be dispatched')
    const tpl = await client.callTool({ name: 'create_template', arguments: { name: 'T', body: '' } })
    assert(!tpl.isError, 'approved manage write should succeed')
    assert(asked.join(',') === 'apply_theme,create_template', `customize and manage writes should ask, got ${asked}`)
    await client.close()
  }

  console.log('PASS')
}

run().catch((err) => {
  console.error(err)
  process.exit(1)
})
