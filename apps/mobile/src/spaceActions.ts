// Pure helpers for leaving / deleting a space. No React or native imports, so they are unit-tested directly.

/** Shown when `spaces.leave` / `spaces.delete` returned `{ pending: true }`. */
export const PENDING_REMOVAL_MESSAGE = 'Space hidden. This device will keep a copy until the removal is confirmed.'

/** The word to type when the space has no name. */
export const DELETE_FALLBACK_WORD = 'delete'

/** What the user has to type to confirm deleting a space. */
export function deleteConfirmTarget(spaceName: string): string {
  const name = spaceName.trim()
  return name === '' ? DELETE_FALLBACK_WORD : name
}

/** True when the typed text matches the space name (trimmed, case-insensitive). */
export function deleteConfirmMatches(typed: string, spaceName: string): boolean {
  return typed.trim().toLowerCase() === deleteConfirmTarget(spaceName).toLowerCase()
}
