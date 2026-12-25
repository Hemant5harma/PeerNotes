import { InkBook, parseInkLine, type InkAction } from '@peernotes/shared/ink'

// Only completed, validated operations enter the save queue. Keep the same
// action id through retries and recovery.
type InkIO = {
  append: (line: string) => Promise<unknown>
  read: () => Promise<string>
  checkpoint: (lines: string[]) => void
  change: (redraw: boolean) => void
}
export class InkSession {
  private io: InkIO
  book: InkBook
  pending: InkAction[] = []
  undo: string[] = []
  redo: string[] = []
  private saving: Promise<boolean> | null = null
  error: unknown = null
  private revision = 0
  private reading = false
  private again = false
  private blocked = false
  private rendered: string

  constructor(body: string, recovered: string[], io: InkIO) {
    this.io = io
    this.book = new InkBook(body)
    this.rendered = body
    for (const line of recovered) {
      const a = parseInkLine(line)
      if (!a) throw new Error('Cannot read pending handwriting.')
      if (!this.book.has(a.id)) {
        this.book.add(a)
        this.rendered += line + '\n'
        this.pending.push(a)
      }
    }
  }

  apply(a: InkAction, native = false) {
    this.applyMany([a], native)
  }

  applyMany(actions: InkAction[], native = false) {
    if (this.blocked || !actions.length) return
    for (const a of actions) {
      if (a.kind !== 'toggle') {
        this.undo.push(a.id)
        this.redo.length = 0
      }
      this.book.add(a)
      this.rendered += JSON.stringify(a) + '\n'
      this.pending.push(a)
    }
    this.revision++
    if (this.saving) {
      try {
        this.checkpoint()
      } catch (e) {
        this.error = e
      }
    }
    this.io.change(!native)
    void this.flush()
  }

  private checkpoint() {
    this.io.checkpoint(this.pending.map((a) => JSON.stringify(a)))
  }
  async flush(): Promise<boolean> {
    if (this.saving) return this.saving
    if (this.blocked) return false
    this.saving = this.drain()
    try {
      return await this.saving
    } finally {
      this.saving = null
    }
  }

  private async drain() {
    try {
      this.checkpoint()
      while (this.pending.length) {
        // One journal fsync can cover many pen lifts. Bound each batch so even
        // incompressible marks fit the existing live and durable frame limits.
        let batch = ''
        let count = 0
        for (const operation of this.pending) {
          const line = JSON.stringify(operation)
          if (count && (batch.length + line.length + 1 > 48000 || count === 128)) break
          batch += (count ? '\n' : '') + line
          count++
        }
        await this.io.append(batch)
        this.pending.splice(0, count)
        this.revision++
        this.checkpoint()
      }
      this.error = null
      return true
    } catch (e) {
      this.error = e
      return false
    } finally {
      this.io.change(false)
    }
  }

  // A remote read can race a local pen lift, a journal acknowledgement or a
  // second notification. Retry stale snapshots and overlay unacknowledged ink.
  async refresh() {
    if (this.reading) {
      this.again = true
      return
    }
    this.reading = true
    try {
      do {
        this.again = false
        const start = this.revision
        const body = await this.io.read()
        if (start !== this.revision) {
          this.again = true
          continue
        }
        const changed = body !== this.rendered
        if (changed && body.startsWith(this.rendered)) {
          const incoming = body.slice(this.rendered.length).split('\n').filter(Boolean).map(parseInkLine)
          if (incoming.includes(null)) throw new Error('Unknown pen action')
          for (const action of incoming) this.book.add(action!)
          this.rendered = body
        } else if (changed) {
          const next = new InkBook(body)
          let rendered = body
          for (const a of this.pending) {
            if (!next.has(a.id)) rendered += JSON.stringify(a) + '\n'
            next.add(a)
          }
          this.book = next
          this.rendered = rendered
        }
        this.blocked = false
        if (!this.pending.length) this.error = null
        this.io.change(changed)
      } while (this.again)
    } catch (e) {
      this.error = e
      this.blocked = true
      this.io.change(false)
    } finally {
      this.reading = false
    }
  }
  get locked() {
    return this.blocked
  }

  matchesSaved(body: string) {
    return !this.blocked && !this.error && !this.pending.length && this.rendered === body
  }

  keepLocal() {
    try {
      this.checkpoint()
      return true
    } catch (e) {
      this.error = e
      this.io.change(false)
      return false
    }
  }
}

// Retain page metadata for continuous scrolling, but send only nearby
// geometry to the native renderer. The authoritative book stays complete.
export function canvasSnapshot(book: InkBook, pageId: string, revision: number) {
  const pages = book.visible
  const index = Math.max(
    0,
    pages.findIndex((p) => p.id === pageId)
  )
  return JSON.stringify({
    revision,
    pages: pages.map((p, i) => ({
      id: p.id,
      paper: p.paper,
      strokes: Math.abs(i - index) <= 2 ? [...p.strokes.values()] : []
    }))
  })
}
