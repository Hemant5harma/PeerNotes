// Base64 travels as ASCII across the Android bridge. Allow one larger paste
// through on its own so the byte limit can never strand the head of the queue.
const LIVE_WINDOW = 8
const BACKLOG_WINDOW = 64
const MAX_IN_FLIGHT_BYTES = 256 * 1024

type Request = { update: string }

export function createSaveQueue() {
  let pending: string[] = []
  // Set insertion order is the recovery order, even when RPCs reply out of order.
  const unacknowledged = new Set<Request>()
  let wake: (() => void) | null = null

  function snapshot() {
    return [...Array.from(unacknowledged, (request) => request.update), ...pending]
  }

  return {
    add(updates: string[]) {
      for (const update of updates) pending.push(update)
      wake?.()
    },
    hasPending() {
      return pending.length > 0
    },
    hasUnsaved() {
      return pending.length > 0 || unacknowledged.size > 0
    },
    snapshot,
    discard() {
      wake = null
      pending = []
      unacknowledged.clear()
    },
    drain(send: (update: string) => Promise<unknown>, onAck: () => void, canSend: () => boolean = () => true) {
      if (wake) throw new Error('A save is already in progress')
      return new Promise<void>((resolve, reject) => {
        let running = 0
        let bytes = 0
        // Recovery and retry can have many small deltas ready at once. Keep
        // the old 64-entry capacity only for that prefix, under the same byte
        // budget. Edits added during the drain use the smaller live window.
        const backlog = pending.length
        let submitted = 0
        let failure: { reason: unknown } | null = null

        async function submit(request: Request) {
          try {
            await send(request.update)
            if (unacknowledged.delete(request)) onAck()
          } catch (reason) {
            failure ??= { reason }
          } finally {
            running--
            bytes -= request.update.length
            pump()
          }
        }

        function pump() {
          while (wake === pump && !failure && pending.length && canSend()) {
            if (running >= (submitted < backlog ? BACKLOG_WINDOW : LIVE_WINDOW)) break
            if (running && bytes + pending[0].length > MAX_IN_FLIGHT_BYTES) break
            const request = { update: pending.shift()! }
            unacknowledged.add(request)
            bytes += request.update.length
            submitted++
            running++
            void submit(request)
          }
          if (running) return
          // Freeze admission at the first failure, then reconcile every reply
          // before retry. Discard invalidates this drain and all its callbacks.
          if (wake === pump) {
            wake = null
            if (failure) {
              pending = snapshot()
              unacknowledged.clear()
            }
          }
          if (failure) reject(failure.reason)
          else resolve()
        }

        wake = pump
        pump()
      })
    }
  }
}
