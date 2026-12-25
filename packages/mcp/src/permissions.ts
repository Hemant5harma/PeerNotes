export type SpacePermission = 'off' | 'read' | 'write'

export interface McpPermissions {
  spaces: Record<string, SpacePermission>
  folders?: Record<string, Record<string, SpacePermission>>
  destination?: { spaceId: string; folderId: string }
  client?: string
  /** Opt-in for the dedicated desktop Codex credential, separate from folder access. */
  allowHandwriting?: boolean
  customizeAppearance: boolean
  manageTemplatesSmartFolders: boolean
  askBeforeEachWrite: boolean
}

export function canReadHandwriting(permissions: McpPermissions | null) {
  return permissions?.client === 'Codex' && permissions.allowHandwriting === true
}

export class McpError extends Error {
  code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = 'McpError'
    this.code = code
  }
}

export function defaultPermissions(): McpPermissions {
  return {
    spaces: {},
    customizeAppearance: false,
    manageTemplatesSmartFolders: false,
    askBeforeEachWrite: false
  }
}

function getSpacePermission(perms: McpPermissions, spaceId: string): SpacePermission {
  return perms.spaces[spaceId] ?? 'off'
}

export function assertCanRead(perms: McpPermissions, spaceId: string): void {
  const perm = getSpacePermission(perms, spaceId)
  if (perm !== 'read' && perm !== 'write') {
    throw new McpError('ACCESS_DENIED', `No read permission for space '${spaceId}'`)
  }
}

export function assertCanWrite(perms: McpPermissions, spaceId: string): void {
  const perm = getSpacePermission(perms, spaceId)
  if (perm !== 'write') {
    throw new McpError('ACCESS_DENIED', `No write permission for space '${spaceId}'`)
  }
}

export function assertCanCustomize(perms: McpPermissions): void {
  if (!perms.customizeAppearance) {
    throw new McpError('ACCESS_DENIED', 'Customize appearance permission denied')
  }
}

export function assertCanManage(perms: McpPermissions): void {
  if (!perms.manageTemplatesSmartFolders) {
    throw new McpError('ACCESS_DENIED', 'Manage templates and smart folders permission denied')
  }
}
