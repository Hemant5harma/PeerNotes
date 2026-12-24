// Each answer is scoped to one proposal and expires automatically.
const DEFAULT_TIMEOUT_MS = 45000
const CHOICES = ['once', 'deny']

function isChoice(value) {
  return CHOICES.includes(value)
}

// opts:
//   canAsk(): boolean                is there a window to ask in?
//   ask({ requestId, tool, spaceId }) show the request (may be async)
//   ended(requestId)                 the request went away without an answer
//   timeoutMs                        default 45 s, under the HTTP host's 60 s
function createApprovalBroker(opts) {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const pending = new Map()
  let nextId = 1

  function approve({ tool, spaceId, ...proposal } = {}) {
    if (typeof tool !== 'string') return Promise.resolve(false)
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
      pending.set(requestId, { client: proposal.client, resolve, timer })
      Promise.resolve()
        .then(() => pending.has(requestId) && opts.ask({ ...proposal, requestId, tool, spaceId }))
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
    entry.resolve(choice !== 'deny')
    return true
  }

  // MCP turned off or the window went away: every open request is denied.
  function denyAll(client) {
    for (const [requestId, entry] of pending) {
      if (client && entry.client !== client) continue
      clearTimeout(entry.timer)
      pending.delete(requestId)
      opts.ended(requestId)
      entry.resolve(false)
    }
  }

  return { approve, respond, denyAll, pendingCount: () => pending.size }
}

module.exports = { isChoice, createApprovalBroker, DEFAULT_TIMEOUT_MS }
