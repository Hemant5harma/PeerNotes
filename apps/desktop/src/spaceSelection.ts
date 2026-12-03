// Which space the desktop shell should switch to after the spaces list changes. Mirrors Android's
// resolveCurrentSpace: when the selected space is gone (left, removed elsewhere,
// or replaced when this device was linked to an account), fall back to the
// Personal space, then the first space. An empty list never changes anything.

export type SelectableSpace = { spaceId: string; kind?: string | null }

/** The space id to select now, or null to keep the current selection. */
export function spaceToSelect(spaces: SelectableSpace[], selectedId: string | null): string | null {
  if (spaces.length === 0) return null
  if (selectedId !== null && spaces.some((s) => s.spaceId === selectedId)) return null
  const next = spaces.find((s) => s.kind === 'personal') ?? spaces[0]
  return next.spaceId === selectedId ? null : next.spaceId
}
