export type SpaceAccess = 'edit' | 'viewer' | 'waiting' | 'removed' | 'person-removed'

export function spaceAccessMessage(access?: SpaceAccess): string {
  switch (access) {
    case 'edit':
      return ''
    case 'viewer':
      return 'You can view this space. Ask an admin to let you edit.'
    case 'waiting':
      return 'Waiting for approval. Open PeerNotes on another of your devices that can edit this space.'
    case 'person-removed':
      return 'You no longer have access to this space.'
    case 'removed':
      return 'This device was removed. Log out on this device, then link it again. Text that hasn’t synced will be lost.'
    default:
      return 'This space is read-only on this device.'
  }
}
