// Shared toolbar state/types for desktop and mobile.
// Pure data: no React or DOM dependencies.

export type ListKind = 'bullet' | 'ordered' | 'task'

export interface EditorContext {
  hasSelection: boolean
  list: ListKind | null
  listDepth: number
  heading: 0 | 1 | 2 | 3 | 4 | 5 | 6
  inCode: boolean
  canUndo: boolean
  canRedo: boolean
}

export type BarItemId =
  | 'plus'
  | 'checklist'
  | 'bullet'
  | 'heading'
  | 'photo'
  | 'undo'
  | 'hide'
  | 'outdent'
  | 'indent'
  | 'numbered'
  | 'bold'
  | 'italic'
  | 'highlight'
  | 'link'
  | 'strike'

export function barFor(ctx: EditorContext): BarItemId[] {
  if (ctx.inCode) return ['undo', 'hide']
  if (ctx.hasSelection) return ['bold', 'italic', 'highlight', 'link', 'strike', 'hide']
  if (ctx.list !== null) return ['outdent', 'indent', 'checklist', 'numbered', 'undo', 'hide']
  return ['plus', 'checklist', 'bullet', 'heading', 'photo', 'undo', 'hide']
}

export interface FormatToolbarItem {
  id: string
  label: string
  icon: string
  command: string
  shortcut?: string
}

export const DESKTOP_TOOLBAR: FormatToolbarItem[] = [
  { id: 'undo', label: 'Undo', icon: 'undo-2', command: 'undo', shortcut: 'Ctrl+Z' },
  { id: 'redo', label: 'Redo', icon: 'redo-2', command: 'redo', shortcut: 'Ctrl+Y' },
  { id: 'heading', label: 'Heading', icon: 'heading', command: 'heading' },
  { id: 'bold', label: 'Bold', icon: 'bold', command: 'bold', shortcut: 'Ctrl+B' },
  { id: 'italic', label: 'Italic', icon: 'italic', command: 'italic', shortcut: 'Ctrl+I' },
  { id: 'strike', label: 'Strikethrough', icon: 'strikethrough', command: 'strike', shortcut: 'Ctrl+Shift+X' },
  { id: 'highlight', label: 'Highlight', icon: 'highlighter', command: 'highlight', shortcut: 'Ctrl+Shift+H' },
  { id: 'code', label: 'Code', icon: 'code-2', command: 'code', shortcut: 'Ctrl+Shift+C' },
  { id: 'list', label: 'Bullet list', icon: 'list', command: 'list' },
  { id: 'numbered', label: 'Numbered list', icon: 'list-ordered', command: 'numbered' },
  { id: 'checklist', label: 'Checklist', icon: 'check-square', command: 'checklist' },
  { id: 'indent', label: 'Indent', icon: 'indent', command: 'indent' },
  { id: 'outdent', label: 'Outdent', icon: 'outdent', command: 'outdent' },
  { id: 'link', label: 'Link', icon: 'link', command: 'link' },
  { id: 'linkNote', label: 'Link note', icon: 'file-text', command: 'linkNote' },
  { id: 'quote', label: 'Quote', icon: 'text-quote', command: 'quote' },
  { id: 'table', label: 'Table', icon: 'table', command: 'table' },
  { id: 'divider', label: 'Divider', icon: 'minus', command: 'divider' },
  { id: 'codeblock', label: 'Code block', icon: 'square-code', command: 'codeblock' },
  { id: 'callout', label: 'Callout', icon: 'info', command: 'callout' },
  { id: 'image', label: 'Image', icon: 'image', command: 'image' }
]
