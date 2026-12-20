/**
 * Per-note save pipeline for body updates. Every update is bound to the note
 * (and space) it was typed in, so a failed or late save for note A is only ever
 * retried for A and can never be applied to whichever note is open now.
 * Dependency-free so it can be unit-tested under plain Node.
 */
export interface SaveQueueOptions {
  /** Send one (already merged) base64 Yjs update. Rejects on failure. */
  send: (spaceId: string, noteId: string, update: string) => Promise<void>
  /** Merge several base64 updates into one. */
  merge: (updates: string[]) => string
  /** A save started (use to bump a "saving" counter). */
  onStart?: (noteId: string) => void
  /** A save finished; `error` is set when it failed (the update was requeued). */
  onSettled?: (noteId: string, error?: unknown) => void
}

interface Entry {
  spaceId: string
  updates: string[]
}

export class SaveQueue {
  private readonly entries = new Map<string, Entry>()
  private readonly inflight = new Set<Promise<void>>()

  constructor(private readonly opts: SaveQueueOptions) {}

  /** Queue an update for a note and send everything unsent for it. Never rejects. */
  push(spaceId: string, noteId: string, update: string): Promise<void> {
    let entry = this.entries.get(noteId)
    if (!entry) {
      entry = { spaceId, updates: [] }
      this.entries.set(noteId, entry)
    }
    entry.spaceId = spaceId
    entry.updates.push(update)
    return this.drain(noteId)
  }

  /** True when a failed (or not yet sent) update is waiting for this note. */
  hasUnsent(noteId: string): boolean {
    return (this.entries.get(noteId)?.updates.length ?? 0) > 0
  }

  /** True when any note still has a failed (or not yet sent) update. */
  hasAnyUnsent(): boolean {
    for (const entry of this.entries.values()) if (entry.updates.length > 0) return true
    return false
  }

  /** Wait for in-flight saves, then retry anything unsent (per note) and wait again. */
  async flush(): Promise<void> {
    await Promise.all([...this.inflight])
    const ids = [...this.entries.keys()].filter((id) => this.hasUnsent(id))
    for (const id of ids) void this.drain(id)
    // Includes retries that another flush started while this one was waiting.
    await Promise.all([...this.inflight])
  }

  private drain(noteId: string): Promise<void> {
    const entry = this.entries.get(noteId)
    if (!entry || entry.updates.length === 0) return Promise.resolve()
    const batch = entry.updates
    entry.updates = []
    const update = batch.length === 1 ? batch[0] : this.opts.merge(batch)
    this.opts.onStart?.(noteId)
    const p: Promise<void> = (async () => {
      try {
        await this.opts.send(entry.spaceId, noteId, update)
        this.opts.onSettled?.(noteId)
      } catch (error) {
        entry.updates.unshift(update)
        this.opts.onSettled?.(noteId, error)
      }
    })()
    this.inflight.add(p)
    void p.then(() => {
      this.inflight.delete(p)
    })
    return p
  }
}
