import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, renameSync, statSync, unlinkSync, appendFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { McpError } from './permissions.ts'

export interface ActivityEntry {
  id: string
  tool: string
  spaceId?: string
  description: string
  at: string
  ok?: boolean
  client?: string
}

export interface ActivityLogOptions {
  log?: ActivityEntry[]
}

export interface LogEntry {
  tool: string
  spaceId?: string
  description?: string
  client?: string
  ok?: boolean
  errorCode?: string
  duration?: number
}

const MAX_ENTRIES = 1000

export class ActivityLog {
  private _entries: ActivityEntry[]
  private _nextId = 1

  constructor(options: ActivityLogOptions = {}) {
    this._entries = options.log ? [...options.log] : []
  }

  log(entry: LogEntry): void {
    this._entries.push({
      id: String(this._nextId++),
      ...(entry.client && { client: entry.client, ok: entry.ok }),
      tool: entry.tool,
      spaceId: entry.spaceId,
      description: entry.description ?? '',
      at: new Date().toISOString()
    })
    // Bounded for long-running hosts: drop the oldest entries.
    if (this._entries.length > MAX_ENTRIES) this._entries.splice(0, this._entries.length - MAX_ENTRIES)
  }

  undo(stack?: ActivityEntry[]): ActivityEntry | undefined {
    const entry = this._entries.pop()
    if (entry && stack) {
      stack.push(entry)
    }
    return entry
  }

  list(): ActivityEntry[] {
    return [...this._entries]
  }

  runInContext<T>(fn: () => Promise<T>): Promise<T> {
    return fn()
  }

  finish(_outcome?: { ok?: boolean; errorCode?: string }): void {
    void _outcome // The in-memory log does not store outcomes.
  }

  flush(): Promise<void> {
    return Promise.resolve()
  }
}

export interface FileActivityLogOptions {
  rotateAtBytes?: number
  keep?: number
}

function spaceShortHash(spaceId: string | undefined): string | undefined {
  if (!spaceId) return undefined
  return createHash('sha256').update(spaceId).digest('hex').slice(0, 8)
}

export class FileActivityLog extends ActivityLog {
  private readonly _path: string
  private readonly _rotateAtBytes: number
  private readonly _keep: number

  constructor(path: string, options: FileActivityLogOptions = {}) {
    super()
    this._path = path
    this._rotateAtBytes = options.rotateAtBytes ?? 5 * 1024 * 1024
    this._keep = options.keep ?? 3
    mkdirSync(dirname(this._path), { recursive: true })
  }

  override log(entry: LogEntry): void {
    const line = this._toLine({
      time: new Date().toISOString(),
      tool: entry.tool,
      spaceId: entry.spaceId,
      ok: entry.ok ?? true,
      errorCode: entry.errorCode,
      duration: entry.duration
    })
    this._append(line)
  }

  override flush(): Promise<void> {
    // Writes are synchronous; nothing to flush.
    return Promise.resolve()
  }

  private _toLine(fields: {
    time: string
    tool: string
    spaceId?: string
    ok?: boolean
    errorCode?: string
    duration?: number
  }): string {
    const line: Record<string, unknown> = {
      time: fields.time,
      tool: fields.tool
    }
    const spaceHash = spaceShortHash(fields.spaceId)
    if (spaceHash) {
      line.space = spaceHash
    }
    if (fields.errorCode) {
      line.errorCode = fields.errorCode
    } else {
      line.ok = fields.ok ?? true
    }
    if (typeof fields.duration === 'number') {
      line.duration = fields.duration
    }
    return JSON.stringify(line) + '\n'
  }

  private _append(line: string): void {
    const bytes = Buffer.byteLength(line)
    if (existsSync(this._path)) {
      try {
        const stat = statSync(this._path)
        if (stat.size + bytes > this._rotateAtBytes) {
          this._rotate()
        }
      } catch {
        // If stat fails, attempt the write anyway.
      }
    }
    appendFileSync(this._path, line, { encoding: 'utf8', mode: 0o600 })
  }

  private _rotate(): void {
    // Keep current + .1 + .2 (three files total). If keep changes, this code
    // must change; we inline the simple fixed scheme.
    if (this._keep !== 3) {
      throw new Error('Only keep=3 is implemented')
    }
    const current = this._path
    const one = `${current}.1`
    const two = `${current}.2`
    try {
      if (existsSync(two)) {
        unlinkSync(two)
      }
    } catch {
      // Ignore rotation cleanup errors; the write matters more.
    }
    try {
      if (existsSync(one)) {
        renameSync(one, two)
      }
    } catch {
      // Continue: if rename fails we still overwrite current below.
    }
    try {
      if (existsSync(current)) {
        renameSync(current, one)
      }
    } catch {
      // If rotation fails, the next append may exceed the size cap; that is
      // acceptable rather than crashing the request.
    }
  }
}

export interface RateLimiterOptions {
  maxPerMinute: number
}

export class RateLimiter {
  private readonly _max: number
  private readonly _windowMs = 60_000
  private _timestamps: number[] = []

  constructor(options: RateLimiterOptions) {
    this._max = options.maxPerMinute
  }

  check(): void {
    const now = Date.now()
    const cutoff = now - this._windowMs
    this._timestamps = this._timestamps.filter((t) => t > cutoff)
    this._timestamps.push(now)
    if (this._timestamps.length > this._max) {
      throw new McpError('RATE_LIMITED', `Rate limit exceeded: ${this._max} calls per minute`)
    }
  }
}
