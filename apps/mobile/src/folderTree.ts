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
