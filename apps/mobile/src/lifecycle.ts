// App-level flush registry: screens with unsaved
// edits register a flush so App.tsx can save them BEFORE the backend storage
// is suspended when the app goes to the background.

const flushers = new Set<() => Promise<void>>()

export function registerFlush(fn: () => Promise<void>): () => void {
  flushers.add(fn)
  return () => {
    flushers.delete(fn)
  }
}

/** Run every registered flush, swallowing errors, bounded by an overall timeout. */
export async function flushAll(timeoutMs = 2500): Promise<void> {
  const all = Promise.all(
    Array.from(flushers).map((fn) =>
      Promise.resolve()
        .then(fn)
        .catch(() => {})
    )
  ).then(() => {})
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, timeoutMs)
  })
  try {
    await Promise.race([all, timeout])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}
