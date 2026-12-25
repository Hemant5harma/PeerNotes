#!/usr/bin/env node
'use strict'

// Stateless stdio to loopback transport. No database access, shell, redirects,
// or network fallback. Credentials never appear in arguments or tool results.
const http = require('node:http')
const { createInterface } = require('node:readline')
// The original ChatGPT package invokes the helper without a client argument.
// An unknown mode or a missing key must never fall back to another client.
const mode = process.argv[2]
const token =
  mode === 'mcp'
    ? process.env.PEERNOTES_MCP_TOKEN
    : mode === 'claude'
      ? process.env.PEERNOTES_CLAUDE_TOKEN
      : mode === undefined
        ? process.env.PEERNOTES_CHATGPT_TOKEN
        : undefined
const port = Number(process.env.PEERNOTES_MCP_PORT || 9876)
const pending = new Map()
const unavailable = 'Open PeerNotes and check Settings > AI access on this computer.'
const unauthorized = 'Check the connection key in the assistant settings and reconnect in PeerNotes.'
const send = (message) => process.stdout.write(JSON.stringify(message) + '\n')

function dispatch(line) {
  if (!line.trim()) return
  let message
  try {
    message = JSON.parse(line)
  } catch {
    send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Invalid JSON' } })
    return
  }
  if (!message || typeof message.method !== 'string') return
  if (message.method === 'notifications/cancelled') {
    const id = message.params?.requestId
    pending.get(id)?.destroy()
    pending.delete(id)
    return
  }
  const id = message.id
  const expectsReply = typeof id === 'string' || typeof id === 'number'
  const fail = (reason) => {
    if (expectsReply) send({ jsonrpc: '2.0', id, error: { code: -32000, message: reason } })
  }
  if (!token || !/^[a-f0-9]{64}$/.test(token)) return fail(unauthorized)
  if (!Number.isInteger(port) || port < 1 || port > 65535) return fail(unavailable)
  function finish(data, reason = unavailable) {
    if (!expectsReply || pending.get(id) !== request) return
    pending.delete(id)
    if (data?.jsonrpc === '2.0' && data.id === id) send(data)
    else fail(reason)
  }
  const request = http.request(
    {
      hostname: '127.0.0.1',
      port,
      path: '/mcp',
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        'Content-Length': Buffer.byteLength(line),
        Authorization: 'Bearer ' + token
      }
    },
    (response) => {
      if (response.statusCode !== 200 || !expectsReply) {
        response.resume()
        finish(null, response.statusCode === 401 ? unauthorized : unavailable)
        return
      }
      let body = ''
      let size = 0
      response.setEncoding('utf8')
      response.on('data', (chunk) => {
        size += Buffer.byteLength(chunk)
        if (message.params?.name === 'read_handwriting_page' && size > 4 * 1024 * 1024) {
          finish(null, 'PeerNotes response is too large. Try a smaller request.')
          response.destroy()
          return
        }
        body += chunk
      })
      response.on('error', () => finish())
      response.on('end', () => {
        try {
          // The local stateless server sends a single result as JSON or SSE.
          if (response.headers['content-type']?.startsWith('text/event-stream')) {
            for (const line of body.split(/\r?\n/)) {
              if (!line.startsWith('data:')) continue
              const result = JSON.parse(line.slice(5))
              if (result.id === id) return finish(result)
            }
            finish()
          } else finish(JSON.parse(body))
        } catch {
          finish()
        }
      })
    }
  )
  if (expectsReply) pending.set(id, request)
  request.on('error', () => finish())
  request.setTimeout(55000, () => request.destroy())
  request.end(line)
}
const input = createInterface({ input: process.stdin, crlfDelay: Infinity })
input.on('line', dispatch)
input.on('close', () => {
  for (const request of pending.values()) request.destroy()
  pending.clear()
})
