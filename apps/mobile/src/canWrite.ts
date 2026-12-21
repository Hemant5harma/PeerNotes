// A space accepts note and folder changes from this device only when its log
// is writable AND the person's role is not viewer: a viewer can hold a
// writable log whose writes the space then rejects.
import type { SpaceAccess } from '@peernotes/shared/space-access'

export function canWrite(
  space: { writable?: boolean; role?: string | null; access?: SpaceAccess } | null | undefined
): boolean {
  return space?.writable === true && space.role !== 'viewer' && (!space.access || space.access === 'edit')
}
