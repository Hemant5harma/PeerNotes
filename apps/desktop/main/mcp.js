// All callers of this desktop host require per-client authentication and
// per-write approval. The core authorizes the target again at commit time.
const { startMcpHttp, createCoreToolDispatcher, ActivityLog } = require('./mcp-lib.cjs')

function startMcpServer(
  dispatcher,
  { port = 9876, enabled = false, connections, connected, approveWrite, onSaved } = {}
) {
  if (!enabled || !dispatcher) return null
  const tools = createCoreToolDispatcher(dispatcher)
  const activity = new ActivityLog()
  const state = { error: null, running: false }
  let handle = null
  let closing = false
  startMcpHttp({
    dispatcher: {
      ...tools,
      async handle(tool, params, connection) {
        const result = await tools.handle(tool, params, connection)
        if (result.ok && ['create_note', 'append_to_note', 'update_note'].includes(tool)) {
          const client = connection.permissions()?.client
          if (client) onSaved?.(client)
        }
        return result
      }
    },
    host: '127.0.0.1',
    port,
    allowedHosts: [],
    rateLimitPerMinute: 120,
    connections: () =>
      closing
        ? []
        : connections().map(({ token, permissions }) => ({
            token,
            permissions: { ...permissions, askBeforeEachWrite: true }
          })),
    connected,
    approveWrite,
    activity
  })
    .then((server) => {
      handle = server
      if (closing) {
        server.close().catch(() => {})
        return
      }
      state.running = true
    })
    .catch((err) => {
      state.error =
        err?.code === 'EADDRINUSE' ? 'Port ' + port + ' is already in use' : 'The AI access server could not start'
    })
  return {
    state,
    get url() {
      return handle?.url
    },
    activityList(limit = 30) {
      return activity.list().slice(-limit).reverse()
    },
    close() {
      closing = true
      state.running = false
      if (handle) handle.close().catch(() => {})
    }
  }
}
module.exports = { startMcpServer }
