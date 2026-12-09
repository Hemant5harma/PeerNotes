// Shared toolbar state/types for desktop and mobile.
// Pure data: no React or DOM dependencies.

import type { CommandId } from './commands'

export type ListKind = 'bullet' | 'ordered' | 'task'

export const INLINE_FORMATS = ['bold', 'italic', 'strike', 'highlight', 'code', 'link'] as const
export const TEXT_BLOCKS = [
  'paragraph',
  'heading1',
  'heading2',
  'heading3',
  'heading4',
  'heading5',
  'heading6'
] as const
export const BLOCK_FORMATS = [...TEXT_BLOCKS, 'bullet', 'numbered', 'checklist', 'quote', 'codeblock'] as const

export type InlineFormat = (typeof INLINE_FORMATS)[number]
export type BlockFormat = (typeof BLOCK_FORMATS)[number]
export type FormatState = Partial<Record<InlineFormat | BlockFormat, true | 'mixed'>>

export function readFormatState(value: unknown): FormatState {
  const formatting: FormatState = {}
  if (!value || typeof value !== 'object') return formatting
  const data = value as Record<string, unknown>
  for (const id of [...INLINE_FORMATS, ...BLOCK_FORMATS]) {
    const mark = data[id]
    if (mark === true || mark === 'mixed') formatting[id] = mark
  }
  return formatting
}

export function textBlockStyle(formatting: FormatState): number | 'mixed' | undefined {
  const level = TEXT_BLOCKS.findIndex((id) => formatting[id] === true)
  if (level >= 0) return level
  if (TEXT_BLOCKS.some((id) => formatting[id] === 'mixed')) return 'mixed'
}

export function formatPressed(id: string, formatting: FormatState): boolean | 'mixed' | undefined {
  if (id === 'heading') {
    const block = textBlockStyle(formatting)
    return block === 'mixed' ? block : block !== undefined
  }
  const tool = id === 'list' ? 'bullet' : id
  if (INLINE_FORMATS.some((mark) => mark === tool) || BLOCK_FORMATS.some((block) => block === tool)) {
    return formatting[tool as InlineFormat | BlockFormat] ?? false
  }
}

export interface EditorContext {
  hasSelection: boolean
  list: ListKind | null
  listDepth: number
  heading: 0 | 1 | 2 | 3 | 4 | 5 | 6
  inCode: boolean
  formatting: FormatState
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
  | 'redo'
  | 'more'
  | 'hide'
  | 'outdent'
  | 'indent'
  | 'numbered'
  | 'bold'
  | 'italic'
  | 'highlight'
  | 'link'
  | 'strike'
  | 'code'
  | 'quote'
  | 'codeblock'

export const DEFAULT_KEYBOARD_TOOLS = ['undo', 'redo', 'bold', 'italic', 'checklist', 'bullet', 'heading'] as const

export const KEYBOARD_TOOL_CHOICES = [
  ...DEFAULT_KEYBOARD_TOOLS,
  'numbered',
  'outdent',
  'indent',
  'highlight',
  'link',
  'strike',
  'code',
  'quote',
  'codeblock',
  'photo'
] as const satisfies readonly BarItemId[]

export type KeyboardToolChoice = (typeof KEYBOARD_TOOL_CHOICES)[number]

export function cleanKeyboardTools(tools: readonly string[]): KeyboardToolChoice[] {
  const known = new Set<string>(KEYBOARD_TOOL_CHOICES)
  return [...new Set(tools)].filter((id): id is KeyboardToolChoice => known.has(id))
}

export function barFor(
  ctx: EditorContext | null,
  tools: readonly string[] = DEFAULT_KEYBOARD_TOOLS,
  capacity = 10
): BarItemId[] {
  if (!ctx) return ['hide']
  const preferred = cleanKeyboardTools(tools).slice(0, DEFAULT_KEYBOARD_TOOLS.length)
  const hideFits = preferred.length + 3 <= capacity
  const visible = preferred.slice(0, Math.max(0, capacity - (hideFits ? 3 : 2)))
  return ['plus', ...visible, 'more', ...(hideFits ? ['hide' as const] : [])]
}

export function keyboardOverflow(visible: readonly BarItemId[], ctx: EditorContext): BarItemId[] {
  const contextual: BarItemId[] = ctx.list ? ['outdent', 'indent'] : []
  const active = KEYBOARD_TOOL_CHOICES.filter((id) => id !== 'heading' && formatPressed(id, ctx.formatting))
  const items: BarItemId[] = [...contextual, ...active, ...KEYBOARD_TOOL_CHOICES, 'hide']
  return [...new Set(items)].filter((id) => !visible.includes(id))
}

export const MOBILE_EDITOR_SHORTCUTS = [
  { key: 'b', label: 'Bold', keys: 'Ctrl+B', command: 'bold' },
  { key: 'i', label: 'Italic', keys: 'Ctrl+I', command: 'italic' },
  { key: 'k', label: 'Link', keys: 'Ctrl+K', command: 'link' },
  { key: '7', shifted: '&', label: 'Numbered list', keys: 'Ctrl+Shift+7', command: 'numbered' },
  { key: '8', shifted: '*', label: 'Bullet list', keys: 'Ctrl+Shift+8', command: 'list' },
  { key: '9', shifted: '(', label: 'Checklist', keys: 'Ctrl+Shift+9', command: 'checklist' },
  { key: 'f', label: 'Find in note', keys: 'Ctrl+F', command: 'find' },
  { key: 'z', label: 'Undo', keys: 'Ctrl+Z', command: 'undo' },
  { key: 'y', label: 'Redo', keys: 'Ctrl+Y', command: 'redo' }
] as const

type ShortcutEvent = {
  key: string
  code?: string
  ctrlKey?: boolean
  shiftKey?: boolean
  altKey?: boolean
  metaKey?: boolean
  isComposing?: boolean
}

export function mobileShortcut(event: ShortcutEvent) {
  if (!event.ctrlKey || event.altKey || event.metaKey || event.isComposing) return
  const key = event.key.toLowerCase()
  return MOBILE_EDITOR_SHORTCUTS.find((shortcut) => {
    if ('shifted' in shortcut) {
      return (
        event.shiftKey && (key === shortcut.key || key === shortcut.shifted || event.code === 'Digit' + shortcut.key)
      )
    }
    return !event.shiftKey && key === shortcut.key
  })?.command
}

export interface FormatToolbarItem {
  id: string
  label: string
  icon: string
  command: string
  shortcut?: string
  macShortcut?: string
  shortcutId?: CommandId
}

export const DESKTOP_TOOLBAR: FormatToolbarItem[] = [
  { id: 'undo', label: 'Undo', icon: 'undo-2', command: 'undo', shortcut: 'Ctrl+Z' },
  { id: 'redo', label: 'Redo', icon: 'redo-2', command: 'redo', shortcut: 'Ctrl+Y', macShortcut: 'Cmd+Shift+Z' },
  { id: 'heading', label: 'Heading', icon: 'heading', command: 'heading' },
  { id: 'bold', label: 'Bold', icon: 'bold', command: 'bold', shortcutId: 'fmt.bold' },
  { id: 'italic', label: 'Italic', icon: 'italic', command: 'italic', shortcutId: 'fmt.italic' },
  { id: 'strike', label: 'Strikethrough', icon: 'strikethrough', command: 'strike', shortcutId: 'fmt.strike' },
  { id: 'highlight', label: 'Highlight', icon: 'highlighter', command: 'highlight', shortcutId: 'fmt.highlight' },
  { id: 'code', label: 'Inline code', icon: 'code-2', command: 'code', shortcutId: 'fmt.code' },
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
