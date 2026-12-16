// React Native client for the Bare worklet backend.
//
// The sync engine runs inside a Bare worklet started from the prebuilt bundle
// (bundle/app.bundle.mjs, produced by `npm run bundle:backend`). The RN side
// and the worklet exchange NDJSON-framed JSON-RPC messages over
// BareKit IPC:
//   request  { t: 'req', id, method, params }\n
//   response { t: 'res', id, ok, result | error }\n
//   event    { t: 'evt', name, data }\n

import bundle from '../bundle/app.bundle.mjs'
import { Worklet } from 'react-native-bare-kit'
import { createDecoder, encode, type IpcMessage } from './ndjson'

export class ApiError extends Error {
  readonly code: string
  /** Extra data from the core, e.g. INVALID_PHRASE carries { reason, wordIndex }. */
  readonly details?: Record<string, unknown>

  constructor(code: string, message: string, details?: Record<string, unknown>) {
    super(message)
    this.name = 'ApiError'
    this.code = code
    if (details !== undefined) this.details = details
  }
}

export type CallOptions = { timeoutMs?: number }

type PendingRequest = {
  resolve: (result: unknown) => void
  reject: (err: ApiError) => void
  timer: ReturnType<typeof setTimeout>
}

const DEFAULT_TIMEOUT_MS = 15000

export class Backend {
  worklet: Worklet | null = null
  unhealthy = false

  private seq = 0
  private pending = new Map<number, PendingRequest>()
  private listeners = new Map<string, Set<(data?: unknown) => void>>()
  private anyListeners = new Set<(name: string, data?: unknown) => void>()
  private storageDir: string | null = null
  private restarting = false
  private startPromise: Promise<void> | null = null

  start(storageDir: string): Promise<void> {
    // Android can recreate the activity (Back, then reopen) while the JS
    // runtime and this singleton survive, so Starting mounts again. Reuse the
    // worklet that is already running instead of failing.
    if (this.worklet !== null && this.startPromise !== null && !this.unhealthy) {
      if (storageDir !== this.storageDir) return Promise.reject(new ApiError('INTERNAL', 'Backend already started'))
      return this.startPromise
    }
    const p = this.boot(storageDir)
    this.startPromise = p
    p.catch(() => {
      if (this.startPromise === p) this.startPromise = null
    })
    return p
  }

  private async boot(storageDir: string): Promise<void> {
    if (this.worklet !== null) {
      const stale = this.worklet
      this.worklet = null
      try {
        stale.terminate()
      } catch {
        // A stale worklet may still hold the storage lock.
      }
    }

    this.storageDir = storageDir
    this.unhealthy = false

    const worklet = new Worklet()
    this.worklet = worklet

    const decode = createDecoder((msg: IpcMessage) => {
      this.onMessage(msg)
    })

    worklet.IPC.on('data', (data: unknown) => {
      decode(data as Uint8Array)
    })
    worklet.IPC.on('close', () => {
      this.onLost('Backend connection closed')
    })
    worklet.IPC.on('error', () => {
      this.onLost('Backend connection error')
    })

    // `bundle` is the bare-pack wrapper module's default export: the bundled
    // backend as a string. BareKit writes it to <filename> and boots Bare with it.
    worklet.start('/app.bundle', bundle)

    // Must be the first RPC call: opens the core at `storageDir`.
    await this.call('app.init', { storageDir })
  }

  call<T = unknown>(method: string, params: object = {}, opts: CallOptions = {}): Promise<T> {
    const worklet = this.worklet
    if (worklet === null) {
      return Promise.reject(new ApiError('INTERNAL', 'Backend not started'))
    }

    const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS
    const id = ++this.seq

    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        this.unhealthy = true
        this.emit('backend-unhealthy', undefined)
        reject(new ApiError('INTERNAL', 'Backend did not respond'))
      }, timeoutMs)

      this.pending.set(id, {
        resolve: resolve as (result: unknown) => void,
        reject,
        timer
      })

      worklet.IPC.write(encode({ t: 'req', id, method, params }))
    })
  }

  /** Kill the worklet and boot a fresh one at the same storage directory. */
  async restart(): Promise<void> {
    if (this.storageDir === null) throw new ApiError('INTERNAL', 'Backend was never started')

    this.restarting = true
    try {
      this.rejectAllPending('Backend restarted')

      const worklet = this.worklet
      if (worklet !== null) {
        this.worklet = null
        try {
          worklet.terminate()
        } catch {
          // The old worklet may still hold the storage lock.
        }
      }

      await this.start(this.storageDir)
    } finally {
      this.restarting = false
    }
  }

  /** Named backend event listener. Returns an unsubscribe function. */
  on(name: string, cb: (data?: unknown) => void): () => void {
    let set = this.listeners.get(name)
    if (set === undefined) {
      set = new Set()
      this.listeners.set(name, set)
    }
    set.add(cb)
    return () => {
      set.delete(cb)
    }
  }

  /** Listener for every backend event. Returns an unsubscribe function. */
  onEvent(cb: (name: string, data?: unknown) => void): () => void {
    this.anyListeners.add(cb)
    return () => {
      this.anyListeners.delete(cb)
    }
  }

  private onMessage(msg: IpcMessage): void {
    if (msg === null || typeof msg !== 'object') return

    if (msg.t === 'res' && Number.isInteger(msg.id)) {
      const id = msg.id as number
      const pending = this.pending.get(id)
      if (pending === undefined) return

      clearTimeout(pending.timer)
      this.pending.delete(id)

      if (msg.ok === true) {
        pending.resolve(msg.result)
      } else {
        const error = (msg.error ?? {}) as { code?: string; message?: string; details?: Record<string, unknown> }
        pending.reject(new ApiError(error.code ?? 'INTERNAL', error.message ?? 'Unknown error', error.details))
      }
      return
    }

    if (msg.t === 'evt') {
      this.emit(msg.name as string, msg.data)
    }
  }

  private onLost(message: string): void {
    if (this.restarting || this.unhealthy) return
    this.unhealthy = true
    this.rejectAllPending(message)
    this.emit('backend-unhealthy', undefined)
  }

  private rejectAllPending(message: string): void {
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer)
      this.pending.delete(id)
      pending.reject(new ApiError('INTERNAL', message))
    }
  }

  private emit(name: string, data?: unknown): void {
    const set = this.listeners.get(name)
    if (set !== undefined) {
      for (const cb of set) {
        try {
          cb(data)
        } catch {
          // Other named listeners still receive the event.
        }
      }
    }
    for (const cb of this.anyListeners) {
      try {
        cb(name, data)
      } catch {
        // Other global listeners still receive the event.
      }
    }
  }
}

export const backend = new Backend()
