// Local MCP server for the Electron main process.
//
// The HTTP host and the tool adapter both come from packages/mcp, bundled to
// main/mcp-lib.cjs by `npm run build:mcp` (scripts/build-mcp.mjs):
// startMcpHttp is the ONE host (loopback bind, bearer token, Origin
// rejection, /mcp only) and createCoreToolDispatcher is the ONE
// tool-name -> core-RPC adapter. The library is TypeScript/ESM and main is
// plain CommonJS, so a build step is the smallest change; the generated file
// is git-ignored and ships in the installer through electron-builder's
// `main/**`.
//
// This wrapper only adds what the desktop Settings UI needs on top of the
// shared host: the in-memory activity list (mcpInfo), a running/error state
// (startMcpHttp rejects when listen fails, e.g. EADDRINUSE), and the
// space-list refresh that feeds the synchronous getServerState. The token is
// never logged.

const crypto = require('crypto')
const { startMcpHttp, createCoreToolDispatcher, ActivityLog } = require('./mcp-lib.cjs')

const MAX_ACTIVITY = 500

// spaces: { [spaceId]: 'read' | 'write' }. The caller keeps the SAME object,
// so a change takes effect on the next request without a restart.
// askBeforeWrite: getter, read on every request (Settings → AI access → AI
// changes). approveWrite: asked before each write while it returns true; see
// mcp-approval.js. Without an approver a gated write fails APPROVAL_REQUIRED.
function startMcpServer(
  dispatcher,
  { port = 9876, enabled = false, token = null, spaces = {}, askBeforeWrite = () => true, approveWrite } = {}
) {
  if (!enabled || dispatcher === null) return null

  const bearer = token || crypto.randomBytes(32).toString('hex')
  const tools = createCoreToolDispatcher(dispatcher)
  const activity = new ActivityLog()
  const state = { error: null, running: false }
  let spaceList = []
  let handle = null
  let closing = false

  // list_spaces only shows spaces the person has opened up to AI; the list
  // is refreshed from the core before each request because getServerState
  // must stay synchronous.
  async function refreshSpaces() {
    const res = await dispatcher.handle('spaces.list', {})
    if (res.ok) spaceList = res.result.map((s) => ({ spaceId: s.spaceId, name: s.name }))
  }

  // Keep the in-memory log bounded, dropping the OLDEST entries (undo()
  // would drop the newest). Same per-request trim the old host did.
  function trimActivity() {
    const list = activity._entries
    if (Array.isArray(list) && list.length > MAX_ACTIVITY) list.splice(0, list.length - MAX_ACTIVITY)
  }

  startMcpHttp({
    dispatcher: tools,
    host: '127.0.0.1',
    port,
    allowedHosts: [],
    rateLimitPerMinute: 120,
    getToken: () => bearer,
    getPermissions: () => ({
      spaces,
      customizeAppearance: false,
      manageTemplatesSmartFolders: false,
      askBeforeEachWrite: askBeforeWrite() !== false
    }),
    approveWrite,
    getServerState: () => ({
      spaces: spaceList.filter((s) => spaces[s.spaceId] === 'read' || spaces[s.spaceId] === 'write')
    }),
    activity,
    onRequest: async () => {
      await refreshSpaces()
      trimActivity()
    }
  })
    .then((h) => {
      handle = h
      if (closing) {
        h.close().catch(() => {})
        return
      }
      state.running = true
    })
    .catch((err) => {
      // Surfaces in the Settings UI only (mcpInfo().error); never logged.
      state.error =
        err && err.code === 'EADDRINUSE'
          ? 'Port ' + port + ' is already in use'
          : 'The AI access server could not start'
    })

  return {
    state,
    url: 'http://127.0.0.1:' + port + '/mcp',
    token: bearer,
    // newest first
    activityList(limit = 30) {
      trimActivity()
      return activity.list().slice(-limit).reverse()
    },
    close() {
      closing = true
      state.running = false
      if (handle !== null) handle.close().catch(() => {})
    }
  }
}

module.exports = { startMcpServer }
