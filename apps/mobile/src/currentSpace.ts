import type { Space } from './types'

// Home keeps only the selected space's id in state (bug audit C9): the space
// it shows is derived from the latest spaces list, so renames and role
// changes appear as soon as the list refreshes. When the selected space is
// gone (left or removed elsewhere) Home falls back to the personal space,
// then the first space, then the empty state.
export function resolveCurrentSpace(spaces: Space[], spaceId: string | null): Space | null {
  if (spaceId !== null) {
    const selected = spaces.find((s) => s.spaceId === spaceId)
    if (selected !== undefined) return selected
  }
  return spaces.find((s) => s.kind === 'personal') ?? spaces[0] ?? null
}
