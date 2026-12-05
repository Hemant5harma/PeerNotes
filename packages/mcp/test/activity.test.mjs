import { register } from 'node:module'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

register(new URL('./ts-extension-loader.mjs', import.meta.url).toString())

const { ActivityLog, FileActivityLog } = await import('../src/activity.ts')
const { createMcpServer } = await import('../src/server.ts')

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
      if (method === 'create_note') {
        return { ok: true, result: { noteId: 'new-1', name: params.name } }
      }
      if (method === 'read_note') {
        return { ok: true, result: { noteId: params.noteId, body: 'hello world' } }
      }
      return { ok: true, result: null }
    }
  }
}

async function run() {
  const tempDir = await mkdtemp(join(tmpdir(), 'mcp-activity-'))
  const logPath = join(tempDir, 'activity.jsonl')

  const dispatcher = mockDispatcher()
  const activity = new FileActivityLog(logPath)

  // Write a note whose body contains secret text.
  const { connect } = createMcpServer({
    dispatcher,
    permissions: {
      spaces: { Personal: 'write' },
      customizeAppearance: false,
      manageTemplatesSmartFolders: false,
      askBeforeEachWrite: false
    },
    activity
  })

  const { client } = await connect()
  await client.callTool({
    name: 'create_note',
    arguments: { spaceId: 'Personal', name: 'Secret', body: 'secret text in note body' }
  })
  await client.close()

  assert(
    dispatcher.calls.some((c) => c.method === 'create_note'),
    'create_note should be dispatched'
  )

  const logText = await readFile(logPath, 'utf8')
  assert(!logText.includes('secret text'), 'log must not contain note body text')
  assert(!logText.includes('secret text in note body'), 'log must not contain note body text')

  const lines = logText.trim().split('\n').filter(Boolean)
  assert(lines.length >= 1, 'log should contain at least one line')
  const entry = JSON.parse(lines[lines.length - 1])
  assert(entry.tool === 'create_note', `last log entry should be create_note, got ${entry.tool}`)
  assert(entry.space, 'log entry should contain a space hash prefix')
  assert(entry.arguments === undefined, 'log entry must not include arguments')

  // A denied call (write on a read-only space) is logged with ok=false + errorCode, never its arguments.
  const deniedPath = join(tempDir, 'denied.jsonl')
  const denied = createMcpServer({
    dispatcher: mockDispatcher(),
    permissions: {
      spaces: { Personal: 'read' },
      customizeAppearance: false,
      manageTemplatesSmartFolders: false,
      askBeforeEachWrite: false
    },
    activity: new FileActivityLog(deniedPath)
  })
  const deniedConn = await denied.connect()
  await deniedConn.client
    .callTool({ name: 'create_note', arguments: { spaceId: 'Personal', name: 'N', body: 'hidden payload' } })
    .catch(() => {})
  await deniedConn.client.close()
  const deniedText = await readFile(deniedPath, 'utf8')
  const deniedEntry = JSON.parse(deniedText.trim().split('\n').pop())
  assert(deniedEntry.tool === 'create_note', 'denied call should be logged')
  assert(
    deniedEntry.ok === undefined && typeof deniedEntry.errorCode === 'string',
    'denied call should log an errorCode'
  )
  assert(
    !deniedText.includes('hidden payload') && !deniedText.includes('Denied'),
    'denied entry must not include arguments or description'
  )

  // Rotation test: lower the threshold and write enough lines to rotate.
  const rotatedLogPath = join(tempDir, 'rotated.jsonl')
  const rotatedActivity = new FileActivityLog(rotatedLogPath, { rotateAtBytes: 256, keep: 3 })
  for (let i = 0; i < 20; i++) {
    rotatedActivity.log({ tool: 'create_note', spaceId: 'Personal', ok: true, duration: 1 })
  }
  assert(existsSync(`${rotatedLogPath}.1`), 'rotated log should create a .1 backup file')

  // The in-memory log is bounded: past 1000 entries the oldest are dropped.
  const memory = new ActivityLog()
  for (let i = 0; i < 1005; i++) memory.log({ tool: `t${i}` })
  const kept = memory.list()
  assert(kept.length === 1000, `in-memory activity log keeps 1000 entries (got ${kept.length})`)
  assert(kept[0].tool === 't5' && kept[999].tool === 't1004', 'the oldest entries are the ones dropped')

  await rm(tempDir, { recursive: true, force: true })

  console.log('PASS')
}

run().catch((err) => {
  console.error(err)
  process.exit(1)
})
