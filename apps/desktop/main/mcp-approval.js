// "Ask before each AI change" for the desktop MCP server (fix-mcp-ask-before-write).
//
// Pure parts, kept out of main.js so they can be tested without Electron:
// cleaning the two device-local settings, and the broker that turns one AI
// write into one approval request, waits for the person's answer and gives
// up after a timeout. main.js supplies the side effects (showing the window,
// sending events, saving settings).

const DEFAULT_TIMEOUT_MS = 45000
const MAX_ALWAYS_ALLOW = 100
const TOOL_NAME = /^[a-z_]{1,64}$/
const CHOICES = ['once', 'always', 'deny']

// 'ask' (the default, also for a missing or unknown value) or 'all'.
function cleanWriteMode(raw) {
  return raw === 'all' ? 'all' : 'ask'
}

// Tool names the person chose "Always allow" for, deduplicated and bounded.
function cleanAlwaysAllow(raw) {
  const out = []
  if (!Array.isArray(raw)) return out
  for (const name of raw) {
    if (typeof name === 'string' && TOOL_NAME.test(name) && !out.includes(name)) out.push(name)
    if (out.length >= MAX_ALWAYS_ALLOW) break
  }
  return out
}

function isChoice(value) {
  return CHOICES.includes(value)
}

// opts:
//   getAlwaysAllow(): string[]       tools that run without asking
//   rememberAlways(tool)             persist an "Always allow" answer
//   canAsk(): boolean                is there a window to ask in?
//   ask({ requestId, tool, spaceId }) show the request (may be async)
//   ended(requestId)                 the request went away without an answer
//   timeoutMs                        default 45 s, under the HTTP host's 60 s
function createApprovalBroker(opts) {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const pending = new Map()
  let nextId = 1

  function approve({ tool, spaceId } = {}) {
    if (typeof tool !== 'string') return Promise.resolve(false)
    if (opts.getAlwaysAllow().includes(tool)) return Promise.resolve(true)
    if (!opts.canAsk()) return Promise.resolve(false)
    const requestId = 'mcp-' + nextId++ + '-' + Date.now().toString(36)
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!pending.delete(requestId)) return
        opts.ended(requestId)
        reject(
          Object.assign(new Error('No answer from the person within ' + Math.round(timeoutMs / 1000) + ' seconds'), {
            code: 'APPROVAL_TIMEOUT'
          })
        )
      }, timeoutMs)
      pending.set(requestId, { tool, resolve, timer })
      Promise.resolve()
        .then(() => opts.ask({ requestId, tool, spaceId }))
        .catch(() => {
          // Could not show the request: deny rather than run unasked.
          const entry = pending.get(requestId)
          if (!entry) return
          clearTimeout(entry.timer)
          pending.delete(requestId)
          opts.ended(requestId)
          resolve(false)
        })
    })
  }

  // Returns false when the request is unknown (already answered or timed out).
  function respond(requestId, choice) {
    const entry = pending.get(requestId)
    if (!entry || !isChoice(choice)) return false
    clearTimeout(entry.timer)
    pending.delete(requestId)
    if (choice === 'always') opts.rememberAlways(entry.tool)
    entry.resolve(choice !== 'deny')
    return true
  }

  // MCP turned off or the window went away: every open request is denied.
  function denyAll() {
    for (const [requestId, entry] of pending) {
      clearTimeout(entry.timer)
      pending.delete(requestId)
      opts.ended(requestId)
      entry.resolve(false)
    }
  }

  return { approve, respond, denyAll, pendingCount: () => pending.size }
}

module.exports = { cleanWriteMode, cleanAlwaysAllow, isChoice, createApprovalBroker, DEFAULT_TIMEOUT_MS }
