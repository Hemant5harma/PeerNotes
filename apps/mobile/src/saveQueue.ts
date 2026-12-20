const ROUND_SIZE = 64

export function createSaveQueue() {
  let pending: string[] = []
  let inflight: (string | null)[] = []
  const unacknowledged = () => inflight.filter((update) => update !== null)

  return {
    add(updates: string[]) {
      for (const update of updates) pending.push(update)
    },
    hasPending() {
      return pending.length > 0
    },
    hasUnsaved() {
      return pending.length > 0 || inflight.some((update) => update !== null)
    },
    snapshot() {
      return [...unacknowledged(), ...pending]
    },
    discard() {
      pending = []
      inflight.fill(null)
    },
    async sendRound(send: (update: string) => Promise<unknown>, onAck: () => void) {
      const round = pending.splice(0, ROUND_SIZE)
      inflight = [...round]
      const results = await Promise.allSettled(
        round.map(async (update, index) => {
          await send(update)
          inflight[index] = null
          onAck()
        })
      )
      const retry = unacknowledged()
      inflight = []
      if (retry.length) pending.unshift(...retry)
      const failed = results.find((result) => result.status === 'rejected')
      if (failed) throw failed.reason
    }
  }
}
