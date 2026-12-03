import * as Tooltip from '@radix-ui/react-tooltip'
import React, { useCallback, useRef } from 'react'
import {
  Bold,
  CodeXml,
  FileText,
  Heading,
  Highlighter,
  Image,
  Info,
  Italic,
  Link,
  List,
  ListIndentDecrease,
  ListIndentIncrease,
  ListOrdered,
  Minus,
  Redo2,
  SquareCheck,
  SquareCode,
  Strikethrough,
  Table,
  TextQuote,
  Undo2
} from 'lucide-react'
import { DESKTOP_TOOLBAR, type EditorContext, type FormatToolbarItem } from '@peernotes/shared/format-toolbar'

const ICONS: Record<string, React.ComponentType<{ size?: number; className?: string }>> = {
  'undo-2': Undo2,
  'redo-2': Redo2,
  heading: Heading,
  bold: Bold,
  italic: Italic,
  strikethrough: Strikethrough,
  highlighter: Highlighter,
  'code-2': CodeXml,
  list: List,
  'list-ordered': ListOrdered,
  'check-square': SquareCheck,
  indent: ListIndentIncrease,
  outdent: ListIndentDecrease,
  link: Link,
  'file-text': FileText,
  'text-quote': TextQuote,
  table: Table,
  minus: Minus,
  'square-code': SquareCode,
  info: Info,
  image: Image
}

export interface FormatToolbarProps {
  context: EditorContext | null
  onCommand: (command: string, arg?: string) => void
  onInsertImage: (file: File) => void
}

// Buttons that reflect a state of the cursor; only these expose aria-pressed.
const TOGGLE_IDS = new Set(['heading', 'list', 'numbered', 'checklist', 'code'])

function isActive(item: FormatToolbarItem, ctx: EditorContext | null): boolean {
  if (!ctx) return false
  switch (item.id) {
    case 'heading':
      return ctx.heading > 0
    case 'list':
      return ctx.list === 'bullet'
    case 'numbered':
      return ctx.list === 'ordered'
    case 'checklist':
      return ctx.list === 'task'
    case 'code':
      return ctx.inCode
    default:
      return false
  }
}

function isDisabled(item: FormatToolbarItem, ctx: EditorContext | null): boolean {
  if (ctx === null) return true
  if (item.id === 'undo') return !ctx.canUndo
  if (item.id === 'redo') return !ctx.canRedo
  return false
}

export function FormatToolbar({ context, onCommand, onInsertImage }: FormatToolbarProps) {
  const fileInputRef = useRef<HTMLInputElement>(null)

  const onFileChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0]
      e.target.value = ''
      if (!file) return
      onInsertImage(file)
    },
    [onInsertImage]
  )

  return (
    <div className="format-toolbar" role="toolbar" aria-label="Formatting">
      {DESKTOP_TOOLBAR.map((item: FormatToolbarItem) => {
        const Icon = ICONS[item.icon]
        const active = isActive(item, context)
        const disabled = isDisabled(item, context)
        return (
          <Tooltip.Root key={item.id}>
            <Tooltip.Trigger asChild>
              <button
                type="button"
                className={`format-toolbar-button ${active ? 'active' : ''}`}
                aria-pressed={TOGGLE_IDS.has(item.id) ? active : undefined}
                aria-label={item.label}
                disabled={disabled}
                onClick={() => {
                  if (item.id === 'image') {
                    fileInputRef.current?.click()
                    return
                  }
                  onCommand(item.command)
                }}
              >
                {Icon ? <Icon size={16} /> : null}
              </button>
            </Tooltip.Trigger>
            <Tooltip.Content className="tooltip-content" side="bottom">
              {item.label}
              {item.shortcut ? <span className="tooltip-shortcut">{item.shortcut}</span> : null}
            </Tooltip.Content>
          </Tooltip.Root>
        )
      })}
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        style={{ display: 'none' }}
        onChange={onFileChange}
        aria-hidden="true"
      />
    </div>
  )
}
