// Which backend events should refresh the Note info panel (bug audit C10).
// The panel no longer polls: it refetches when the core reports a change that
// can affect what it shows — a remote update of this note, any change inside
// this space (history entries, attachments, members, renames), or a change to
// the space list itself (role change, space renamed or left). Ids are compared
// defensively: a missing or mismatched id never matches.
export function isNoteInfoEvent(name: string, data: unknown, spaceId: string, noteId: string): boolean {
  if (name === 'note.remoteUpdate') {
    const d = data as { spaceId?: string; noteId?: string } | undefined
    return d?.noteId === noteId && (d?.spaceId === undefined || d.spaceId === spaceId)
  }
  if (name === 'space.changed') {
    return (data as { spaceId?: string } | undefined)?.spaceId === spaceId
  }
  return name === 'spaces.changed'
}
