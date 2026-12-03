// Pure format helpers for selected-space.json (change mobile-remember-space).
// This file has no imports on purpose: the node test
// (apps/mobile/test/selected-space.test.mjs) loads it directly, and
// selectedSpace.ts re-exports both functions next to the stateful API.

// Parse the file's text: the spaceId is returned only when it is a non-empty
// string of at most 256 chars. Anything else — broken JSON, wrong types, an
// oversized id — parses to null, which means "no remembered space" and Home
// falls back to the personal space.
export function parseSelectedSpace(text: string): string | null {
  try {
    const parsed = JSON.parse(text) as { spaceId?: unknown } | null
    if (typeof parsed !== 'object' || parsed === null) return null
    const id = parsed.spaceId
    if (typeof id !== 'string' || id === '' || id.length > 256) return null
    return id
  } catch {
    return null
  }
}

export function serializeSelectedSpace(id: string | null): string {
  return JSON.stringify({ spaceId: id })
}
