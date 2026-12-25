import * as Tooltip from '@radix-ui/react-tooltip'
import React, { useCallback, useRef, useState } from 'react'
import {
  Bold,
  CodeXml,
  FileText,
  Heading,
  Heading1,
  Heading2,
  Heading3,
  Heading4,
  Heading5,
  Heading6,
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
  MoreHorizontal,
  Pilcrow,
  Redo2,
  SquareCheck,
  SquareCode,
  Strikethrough,
  Table,
  TextQuote,
  Undo2
} from 'lucide-react'
import {
  DESKTOP_TOOLBAR,
  formatPressed,
  textBlockStyle,
  type EditorContext,
  type FormatToolbarItem
} from '@peernotes/shared/format-toolbar'
import { isMacPlatform, shortcutLabel } from '../commands'

const TEXT_BLOCK_ICONS = [Pilcrow, Heading1, Heading2, Heading3, Heading4, Heading5, Heading6]
const primary = new Set(['undo', 'redo', 'heading', 'bold', 'italic', 'list', 'numbered', 'checklist', 'link', 'image'])
const compact = DESKTOP_TOOLBAR.filter((item) => primary.has(item.id))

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
  onPickImage: () => (file: File) => void
}

function isDisabled(item: FormatToolbarItem, ctx: EditorContext | null): boolean {
  if (ctx === null) return true
  if (item.id === 'undo') return !ctx.canUndo
  if (item.id === 'redo') return !ctx.canRedo
  return false
}

export function FormatToolbar({ context, onCommand, onPickImage }: FormatToolbarProps) {
  const [expanded, setExpanded] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)

  const imageTarget = useRef<((file: File) => void) | null>(null)

  const onFileChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    const insert = imageTarget.current
    imageTarget.current = null
    e.target.value = ''
    if (file) insert?.(file)
  }, [])

  const formatting = context?.formatting ?? {}
  const textBlock = textBlockStyle(formatting)
  const mac = isMacPlatform()
  return (
    <div className="format-toolbar" role="toolbar" aria-label="Formatting">
      {(expanded ? DESKTOP_TOOLBAR : compact).map((item: FormatToolbarItem) => {
        const level = item.id === 'heading' && typeof textBlock === 'number' ? textBlock : undefined
        const Icon = level === undefined ? ICONS[item.icon] : TEXT_BLOCK_ICONS[level]
        const label = level === undefined ? item.label : level === 0 ? 'Paragraph' : `Heading ${level}`
        const pressed = formatPressed(item.id, formatting)
        const shortcut = item.shortcutId
          ? shortcutLabel(item.shortcutId, mac)
          : mac
            ? (item.macShortcut ?? item.shortcut?.replace('Ctrl', 'Cmd'))
            : item.shortcut
        const disabled = isDisabled(item, context)
        return (
          <Tooltip.Root key={item.id}>
            <Tooltip.Trigger asChild>
              <button
                type="button"
                className={`format-toolbar-button ${pressed === true ? 'active' : ''}`}
                aria-pressed={pressed}
                aria-label={label}
                data-format={item.id}
                disabled={disabled}
                onClick={() => {
                  if (item.id === 'image') {
                    imageTarget.current = onPickImage()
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
              {label}
              {shortcut ? <span className="tooltip-shortcut">{shortcut}</span> : null}
            </Tooltip.Content>
          </Tooltip.Root>
        )
      })}
      <button
        type="button"
        className="format-toolbar-button format-more"
        aria-label={expanded ? 'Show fewer tools' : 'More formatting tools'}
        title={expanded ? 'Show fewer tools' : 'More formatting tools'}
        aria-expanded={expanded}
        onClick={() => setExpanded((value) => !value)}
      >
        <MoreHorizontal size={16} />
      </button>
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
