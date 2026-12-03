// Local-only NDJSON control socket.
//
// Reuses packages/core/lib/ndjson.js framing: one JSON object per line,
// newline terminated. The server is local-only by construction: on Unix it
// binds to a unix-domain socket created with mode 0600; on Windows it binds to
// a named pipe under \\.\pipe\peernotes-server-*.

import net from 'node:net'
import fs from 'node:fs'
import crypto from 'node:crypto'
import { createRequire } from 'node:module'

const nodeRequire = createRequire(import.meta.url)
const { createDecoder, encode } = nodeRequire('@peernotes/core/lib/ndjson.js') as {
  createDecoder: (onMessage: (msg: unknown) => void) => (chunk: Uint8Array) => void
  encode: (msg: unknown) => Uint8Array
}

const IS_WINDOWS = process.platform === 'win32'
const PIPE_PREFIX = '\\\\.\\pipe\\'
const PIPE_PREFIX_ALT = '\\\\?\\pipe\\'

interface ControlRequest {
  id?: string | number | null
  method?: string
  params?: Record<string, unknown>
}

interface ControlResponse {
  id: string | number | null
  ok: boolean
  result?: unknown
  error?: string
}

export interface ControlHandlers {
  /** Return the runtime status object printed by `status`. */
  status(): object | Promise<object>
  /** Instruct the runtime to reload the MCP token from disk. */
  tokenReload?(): void | Promise<void>
  /** Return the effective per-space MCP permissions. */
  mcpEffective?(): object | Promise<object>
  /** Log this server out of its account and erase its data (`peernotes-server logout`). */
  logout?(params: { force?: boolean }): object | Promise<object>
}

/** Errors originating from the control client carry a machine-readable code. */
export class ControlError extends Error {
  code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = 'ControlError'
    this.code = code
  }
}

function isPipeName(p: string): boolean {
  return p.startsWith(PIPE_PREFIX) || p.startsWith(PIPE_PREFIX_ALT)
}

/**
 * Convert a requested socket path into the path actually passed to the net
 * module. On Unix this is the path as-is. On Windows a plain filesystem path
 * is mapped to a deterministic named-pipe name so the server and client stay in
 * sync without every caller needing to know the pipe naming convention.
 */
export function toListenPath(socketPath: string): string {
  if (!IS_WINDOWS || isPipeName(socketPath)) return socketPath
  const hash = crypto.createHash('sha256').update(socketPath).digest('hex').slice(0, 16)
  return `${PIPE_PREFIX}peernotes-server-${hash}`
}

/** A control line longer than this is dropped together with its connection. */
export const MAX_LINE_BYTES = 64 * 1024

async function handleMessage(msg: ControlRequest, handlers: ControlHandlers): Promise<ControlResponse> {
  if (typeof msg !== 'object' || msg === null || Array.isArray(msg)) {
    return { id: null, ok: false, error: 'request must be a JSON object' }
  }
  const id = msg.id ?? null
  const method = msg.method

  if (typeof method !== 'string') {
    return { id, ok: false, error: 'missing or invalid method' }
  }

  try {
    switch (method) {
      case 'status': {
        return { id, ok: true, result: await handlers.status() }
      }
      case 'token.reload': {
        if (handlers.tokenReload) {
          await handlers.tokenReload()
          return { id, ok: true, result: null }
        }
        return { id, ok: false, error: `unknown method "${method}"` }
      }
      case 'mcp.effective': {
        if (handlers.mcpEffective) {
          return { id, ok: true, result: await handlers.mcpEffective() }
        }
        return { id, ok: false, error: `unknown method "${method}"` }
      }
      case 'logout': {
        if (handlers.logout) {
          const params = msg.params && typeof msg.params === 'object' && !Array.isArray(msg.params) ? msg.params : {}
          return { id, ok: true, result: await handlers.logout({ force: params.force === true }) }
        }
        return { id, ok: false, error: `unknown method "${method}"` }
      }
      default:
        return { id, ok: false, error: `unknown method "${method}"` }
    }
  } catch (err) {
    return { id, ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

export async function startControlServer(
  handlers: ControlHandlers,
  socketPath: string
): Promise<{ close(): Promise<void> }> {
  const listenPath = toListenPath(socketPath)
  const sockets = new Set<net.Socket>()

  const server = net.createServer((socket) => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))

    const onMessage = (raw: unknown) => {
      const msg = raw as ControlRequest
      handleMessage(msg, handlers).then(
        (response) => {
          socket.write(encode(response), (err) => {
            if (err) socket.destroy()
          })
        },
        (err) => {
          const id = msg && (typeof msg.id === 'string' || typeof msg.id === 'number') ? msg.id : null
          socket.write(encode({ id, ok: false, error: err instanceof Error ? err.message : String(err) }), () =>
            socket.destroy()
          )
        }
      )
    }

    // Newline-framed JSON with a per-line byte cap (the shared decoder has none).
    let pending: Buffer = Buffer.alloc(0)
    socket.on('data', (chunk: Buffer) => {
      pending = pending.length === 0 ? chunk : Buffer.concat([pending, chunk])
      let nl: number
      while ((nl = pending.indexOf(10)) !== -1) {
        const line = pending.subarray(0, nl)
        pending = pending.subarray(nl + 1)
        if (line.length > MAX_LINE_BYTES) {
          socket.destroy()
          return
        }
        const text = line.toString('utf8').trim()
        if (text === '') continue
        let parsed: unknown
        try {
          parsed = JSON.parse(text)
        } catch {
          continue
        }
        onMessage(parsed)
      }
      if (pending.length > MAX_LINE_BYTES) {
        pending = Buffer.alloc(0)
        socket.destroy()
      }
    })
    socket.on('error', () => socket.destroy())
  })

  return new Promise((resolve, reject) => {
    function onError(err: Error) {
      server.removeListener('error', onError)
      reject(err)
    }
    server.on('error', onError)

    if (!IS_WINDOWS && !isPipeName(listenPath)) {
      try {
        fs.rmSync(listenPath, { force: true })
      } catch {
        // best effort removal of stale socket file
      }
    }

    server.listen(listenPath, () => {
      server.removeListener('error', onError)

      if (!IS_WINDOWS && !isPipeName(listenPath)) {
        try {
          fs.chmodSync(listenPath, 0o600)
        } catch {
          // permissions best effort
        }
      }

      resolve({
        close: () =>
          new Promise<void>((res) => {
            for (const socket of sockets) socket.destroy()
            sockets.clear()
            server.close(() => {
              if (!IS_WINDOWS && !isPipeName(listenPath)) {
                try {
                  fs.rmSync(listenPath, { force: true })
                } catch {
                  // ignore
                }
              }
              res()
            })
          })
      })
    })
  })
}

export async function request(
  socketPath: string,
  method: string,
  timeoutMs = 30000,
  params?: Record<string, unknown>
): Promise<unknown> {
  const listenPath = toListenPath(socketPath)
  const id = crypto.randomBytes(4).toString('hex')

  return new Promise((resolve, reject) => {
    let settled = false
    const decoder = createDecoder((raw) => {
      if (settled) return
      settled = true
      const msg = raw as ControlResponse
      socket.end()
      if (msg.ok === true) {
        resolve(msg.result)
      } else {
        reject(new ControlError('CONTROL_ERROR', msg.error ?? 'control request failed'))
      }
    })

    const socket = net.createConnection(listenPath, () => {
      socket.write(encode(params ? { id, method, params } : { id, method }))
    })
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      socket.destroy()
      reject(new ControlError('TIMEOUT', 'control request timed out'))
    }, timeoutMs)
    socket.once('close', () => clearTimeout(timer))

    socket.on('data', (chunk) => decoder(chunk))

    socket.on('error', (err: NodeJS.ErrnoException) => {
      if (settled) return
      settled = true
      if (err.code === 'ENOENT' || err.code === 'ECONNREFUSED' || err.code === 'EACCES') {
        reject(new ControlError('NOT_RUNNING', 'not running'))
      } else {
        reject(err)
      }
    })

    socket.on('end', () => {
      if (!settled) {
        settled = true
        reject(new ControlError('NOT_RUNNING', 'not running'))
      }
    })

    socket.on('close', (hadError: boolean) => {
      if (!settled && !hadError) {
        settled = true
        reject(new ControlError('NOT_RUNNING', 'not running'))
      }
    })
  })
}
