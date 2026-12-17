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
  timer?: ReturnType<typeof setTimeout>
  startTimer: () => void
}

const DEFAULT_TIMEOUT_MS = 15000
const INIT_TIMEOUT_MS = 120000
const PROBE_TIMEOUT_MS = 5000

type NetworkState = { online: boolean; expensive: boolean }

export class Backend {
  worklet: Worklet | null = null
  unhealthy = false
  suspended = false

  private seq = 0
  private pending = new Map<number, PendingRequest>()
  private listeners = new Map<string, Set<(data?: unknown) => void>>()
  private anyListeners = new Set<(name: string, data?: unknown) => void>()
  private storageDir: string | null = null
  private startPromise: Promise<void> | null = null
  private ready = false
  private connectionLost = false
  private probing: Worklet | null = null
  private probeFailed = false
  private messagesReceived = 0
  private networkState: NetworkState | null = null

  start(storageDir: string): Promise<void> {
    // Android can recreate the activity (Back, then reopen) while the JS
    // runtime and this singleton survive, so Starting mounts again. Reuse the
    // worklet that is already running instead of failing.
    if (this.worklet !== null && this.startPromise !== null && !this.connectionLost) {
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
      this.rejectAllPending('Backend restarted')
      try {
        stale.terminate()
      } catch {
        // A stale worklet may still hold the storage lock.
      }
    }

    this.storageDir = storageDir
    this.ready = false
    this.suspended = false
    this.connectionLost = false
    this.probeFailed = false

    const worklet = new Worklet()
    this.worklet = worklet

    const decode = createDecoder((msg: IpcMessage) => {
      if (this.worklet === worklet && !this.connectionLost) this.onMessage(msg)
    })

    worklet.IPC.on('data', (data: unknown) => {
      decode(data as Uint8Array)
    })
    worklet.IPC.on('close', () => {
      if (this.worklet === worklet) this.onLost('Backend connection closed')
    })
    worklet.IPC.on('error', () => {
      if (this.worklet === worklet) this.onLost('Backend connection error')
    })

    // `bundle` is the bare-pack wrapper module's default export: the bundled
    // backend as a string. BareKit writes it to <filename> and boots Bare with it.
    worklet.start('/app.bundle', bundle)

    // Must be the first RPC call: opens the core at `storageDir`.
    await this.call('app.init', { storageDir }, { timeoutMs: INIT_TIMEOUT_MS })
    if (this.worklet !== worklet || this.connectionLost) {
      throw new ApiError('INTERNAL', 'Backend connection closed')
    }
    this.ready = true
    this.setUnhealthy(false)
    this.reportNetworkState()
  }

  call<T = unknown>(method: string, params: object = {}, opts: CallOptions = {}): Promise<T> {
    const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS
    const checkHealth = !this.suspended && timeoutMs >= DEFAULT_TIMEOUT_MS
    return this.request<T>(method, params, timeoutMs, checkHealth ? () => this.probe() : undefined)
  }

  private request<T>(method: string, params: object, timeoutMs: number, onTimeout?: () => void): Promise<T> {
    const worklet = this.worklet
    if (worklet === null) {
      return Promise.reject(new ApiError('INTERNAL', 'Backend not started'))
    }
    if (this.connectionLost) {
      return Promise.reject(new ApiError('INTERNAL', 'Backend connection closed'))
    }

    const id = ++this.seq
    return new Promise<T>((resolve, reject) => {
      const message = encode({ t: 'req', id, method, params })
      const pending: PendingRequest = {
        resolve: resolve as (result: unknown) => void,
        reject,
        startTimer: () => {
          const timer = setTimeout(() => {
            if (pending.timer !== timer || !this.pending.delete(id)) return
            reject(new ApiError('INTERNAL', 'Backend did not respond'))
            onTimeout?.()
          }, timeoutMs)
          pending.timer = timer
        }
      }
      this.pending.set(id, pending)
      if (!this.suspended || method === 'app.suspend' || method === 'app.resume') pending.startTimer()
      try {
        worklet.IPC.write(message)
      } catch {
        if (this.worklet === worklet) this.onLost('Backend connection error')
      }
    })
  }

  private probe(): void {
    const worklet = this.worklet
    if (worklet === null || this.connectionLost || this.suspended || this.unhealthy || this.probing === worklet) return
    const messagesReceived = this.messagesReceived
    this.probing = worklet
    // Android answers this RPC without reading storage, even though backup is unavailable.
    void this.request('backup.status', {}, PROBE_TIMEOUT_MS, () => {
      if (this.worklet === worklet && !this.suspended && messagesReceived === this.messagesReceived) {
        this.probeFailed = true
        this.setUnhealthy(true)
      }
    })
      .catch(() => {})
      .finally(() => {
        if (this.probing === worklet) this.probing = null
      })
  }

  async suspend(): Promise<void> {
    const worklet = this.worklet
    if (worklet === null || this.suspended) return
    this.suspended = true
    // Timers already queued by React Native can run as soon as the app wakes.
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer)
      pending.timer = undefined
    }
    await this.request('app.suspend', {}, 3000).catch(() => {})
    if (this.worklet === worklet) worklet.suspend()
  }

  async resume(): Promise<void> {
    const worklet = this.worklet
    if (worklet === null || !this.suspended) return
    worklet.resume()
    await this.request('app.resume', {}, DEFAULT_TIMEOUT_MS).catch(() => {})
    if (this.worklet !== worklet) return
    this.suspended = false
    for (const pending of this.pending.values()) pending.startTimer()
    this.reportNetworkState()
  }

  networkChanged(state: NetworkState): void {
    if (this.networkState?.online === state.online && this.networkState.expensive === state.expensive) return
    this.networkState = state
    this.reportNetworkState()
  }

  private reportNetworkState(): void {
    const state = this.networkState
    if (!this.ready || this.suspended || state === null) return
    void this.call('app.networkChanged', state).catch(() => {})
  }

  /** Kill the worklet and boot a fresh one at the same storage directory. */
  async restart(): Promise<void> {
    if (this.storageDir === null) throw new ApiError('INTERNAL', 'Backend was never started')
    this.startPromise = null
    await this.start(this.storageDir)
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

    const response = msg.t === 'res' && Number.isInteger(msg.id)
    if (!response && msg.t !== 'evt') return
    this.messagesReceived++
    if (this.probeFailed) {
      this.probeFailed = false
      this.setUnhealthy(false)
    }
    if (response) {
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

    this.emit(msg.name as string, msg.data)
  }

  private onLost(message: string): void {
    if (this.connectionLost) return
    this.connectionLost = true
    this.ready = false
    this.rejectAllPending(message)
    this.setUnhealthy(true)
  }

  private setUnhealthy(unhealthy: boolean): void {
    if (this.unhealthy === unhealthy) return
    this.unhealthy = unhealthy
    this.emit(unhealthy ? 'backend-unhealthy' : 'backend-recovered')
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
