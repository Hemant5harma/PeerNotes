import type { Folder } from './types'

export type FolderRow = { folder: Folder; depth: number }

type TreeNode = {
  folder: Folder
  children: TreeNode[]
}

// Flatten the (non-deleted) folder tree depth-first so a parent is always
// listed before its children; depth drives the row indent. Preserve the
// engine's sibling order (including its name/id tie breakers).
export function flattenFolders(folders: Folder[]): FolderRow[] {
  const visible = folders.filter((f) => !f.deleted)
  const map = new Map<string, TreeNode>()
  for (const folder of visible) {
    map.set(folder.folderId, { folder, children: [] })
  }
  const roots: TreeNode[] = []
  for (const node of map.values()) {
    if (node.folder.parentId === null) roots.push(node)
    else map.get(node.folder.parentId)?.children.push(node)
  }
  const out: FolderRow[] = []
  const walk = (nodes: TreeNode[], depth: number) => {
    for (const node of nodes) {
      out.push({ folder: node.folder, depth })
      walk(node.children, depth + 1)
    }
  }
  walk(roots, 0)
  return out
}

export function indexFolderTree(folders: Folder[]) {
  const byId = new Map<string, Folder>()
  const children = new Map<string | null, Folder[]>()
  for (const folder of folders) {
    if (folder.deleted) continue
    byId.set(folder.folderId, folder)
    const siblings = children.get(folder.parentId)
    if (siblings) siblings.push(folder)
    else children.set(folder.parentId, [folder])
  }
  return { byId, children }
}

/** Return a live path from the root, or an empty path if the branch is no longer reachable. */
export function folderTrail(byId: ReadonlyMap<string, Folder>, folderId: string | null): Folder[] {
  const trail: Folder[] = []
  const visited = new Set<string>()
  while (folderId !== null) {
    const folder = byId.get(folderId)
    if (!folder || visited.has(folderId)) return []
    trail.push(folder)
    visited.add(folderId)
    folderId = folder.parentId
  }
  return trail.reverse()
}
