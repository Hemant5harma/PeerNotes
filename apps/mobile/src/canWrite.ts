// A space accepts note and folder changes from this device only when its log
// is writable AND the person's role is not viewer: a viewer can hold a
// writable log whose writes the space then rejects.
export function canWrite(space: { writable?: boolean; role?: string | null } | null | undefined): boolean {
  return space?.writable === true && space.role !== 'viewer'
}
