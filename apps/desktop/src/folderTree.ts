import type { Folder } from './types'

export type TreeNode = { folder: Folder; children: TreeNode[] }

export function isSelfOrDescendant(dragged: string, target: string | null, byId: ReadonlyMap<string, Folder>): boolean {
  const seen = new Set<string>()
  while (target !== null && !seen.has(target)) {
    if (target === dragged) return true
    seen.add(target)
    target = byId.get(target)?.parentId ?? null
  }
  return false
}

/** The folder and its ancestors, outermost first. */
export function folderAncestry(folderId: string | null, folders: readonly Folder[]): Folder[] {
  const byId = new Map(folders.map((f) => [f.folderId, f]))
  const path: Folder[] = []
  let current = folderId ? byId.get(folderId) : undefined
  while (current && !path.includes(current)) {
    path.unshift(current)
    current = current.parentId ? byId.get(current.parentId) : undefined
  }
  return path
}

// Keep this comparator identical to packages/core/lib/order.js.
export function sortSiblings(a: Folder, b: Folder): number {
  const order = a.order < b.order ? -1 : a.order > b.order ? 1 : 0
  return (
    order ||
    a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) ||
    (a.folderId < b.folderId ? -1 : a.folderId > b.folderId ? 1 : 0)
  )
}

export function buildTree(folders: readonly Folder[]): TreeNode[] {
  const map = new Map(
    folders.filter((f) => !f.deleted).map((folder) => [folder.folderId, { folder, children: [] as TreeNode[] }])
  )
  const roots: TreeNode[] = []
  for (const node of map.values()) {
    if (node.folder.parentId === null) roots.push(node)
    else map.get(node.folder.parentId)?.children.push(node)
  }
  const sort = (nodes: TreeNode[]) => {
    nodes.sort((a, b) => sortSiblings(a.folder, b.folder))
    for (const node of nodes) sort(node.children)
  }
  sort(roots)
  return roots
}

export function fallbackSelection(
  deletedId: string,
  folders: readonly Folder[],
  remaining?: readonly Folder[]
): string | null {
  const byId = new Map(folders.map((f) => [f.folderId, f]))
  const live = remaining ?? folders.filter((f) => !f.deleted && !isSelfOrDescendant(deletedId, f.folderId, byId))
  const visible = buildTree(live)
  const ids = new Set<string>()
  const visit = (nodes: TreeNode[]) => {
    for (const node of nodes) {
      ids.add(node.folder.folderId)
      visit(node.children)
    }
  }
  visit(visible)
  const parent = byId.get(deletedId)?.parentId
  return parent && ids.has(parent) ? parent : (visible[0]?.folder.folderId ?? null)
}

export function validateFolderName(name: string): string | null {
  if (name.trim().length < 1 || name.length > 200) return 'Use between 1 and 200 characters.'
  if (/[\/\\:*?"<>|\u0000-\u001f\u007f]/.test(name))
    return 'Names cannot contain / \\ : * ? " < > | or control characters.'
  return null
}
