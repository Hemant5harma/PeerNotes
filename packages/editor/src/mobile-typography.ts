import { syntaxTree } from '@codemirror/language'
import { Decoration, EditorView, ViewPlugin, type ViewUpdate } from '@codemirror/view'
import type { EditorState, Extension, Range } from '@codemirror/state'

const faces = {
  serif: '"Source Serif 4 Variable", "Noto Serif Devanagari Variable", Georgia, serif',
  sans: '"Atkinson Hyperlegible Next Variable", "Noto Sans Devanagari Variable", system-ui, sans-serif',
  mono: '"JetBrains Mono Variable", "Noto Sans Devanagari Variable", ui-monospace, monospace'
}

export type Typography = {
  font: keyof typeof faces
  sizeSp: number
  lineHeight: number
  marginsDp: number
  typewriter: boolean
  focus: boolean
}

export const defaultTypography: Typography = {
  font: 'serif',
  sizeSp: 17,
  lineHeight: 1.6,
  marginsDp: 16,
  typewriter: false,
  focus: false
}

export function applyTypography(root: HTMLElement, options: Typography) {
  const style = root.style
  style.setProperty('--pn-writing-face', faces[options.font])
  style.setProperty('--pn-editor-sans', faces.sans)
  style.setProperty('--pn-editor-mono', faces.mono)
  style.setProperty('--pn-writing-size', `${options.sizeSp / 16}rem`)
  style.setProperty('--pn-reading-size', `${(options.sizeSp + 1) / 16}rem`)
  style.setProperty('--pn-writing-leading', String(options.lineHeight))
  style.setProperty('--pn-reading-leading', String(Number((options.lineHeight + 0.1).toFixed(4))))
  style.setProperty('--pn-editor-gutter', `${options.marginsDp}px`)
  root.classList.toggle('pn-typewriter', options.typewriter)
}

export type WritingFocus = 'paragraph' | 'sentence'

let sentences: Intl.Segmenter | undefined
const dimmedLine = Decoration.line({ class: 'pn-focus-dimmed' })
const dimmedText = Decoration.mark({ class: 'pn-focus-dimmed' })

export function writingFocusRange(state: EditorState, unit: WritingFocus): { from: number; to: number } {
  const head = state.selection.main.head
  const line = state.doc.lineAt(head)
  let paragraph = syntaxTree(state).resolveInner(head, head === line.from ? 1 : -1)
  while (paragraph.parent && paragraph.name !== 'Paragraph') paragraph = paragraph.parent
  const from = paragraph.name === 'Paragraph' ? state.doc.lineAt(paragraph.from).from : line.from
  const to = paragraph.name === 'Paragraph' ? state.doc.lineAt(paragraph.to).to : line.to
  if (unit === 'sentence' && from < to) {
    // A Markdown soft break continues the sentence on the next source line.
    const text = state.sliceDoc(from, to).replace(/[\r\n]/g, ' ')
    sentences ??= new Intl.Segmenter(undefined, { granularity: 'sentence' })
    const sentence = sentences.segment(text).containing(Math.min(head, to - 1) - from)
    if (sentence) return { from: from + sentence.index, to: from + sentence.index + sentence.segment.length }
  }
  return { from, to }
}

function focusDecorations(view: EditorView, unit: WritingFocus) {
  const { state } = view
  const focus = writingFocusRange(state, unit)
  const ranges: Range<Decoration>[] = []
  let previous = -1
  for (const { from, to } of view.visibleRanges) {
    for (let pos = from; pos <= to;) {
      const line = state.doc.lineAt(pos)
      if (line.from > previous) {
        if (line.to < focus.from || line.from > focus.to) {
          ranges.push(dimmedLine.range(line.from))
        } else {
          if (line.from < focus.from) ranges.push(dimmedText.range(line.from, focus.from))
          if (line.to > focus.to) ranges.push(dimmedText.range(focus.to, line.to))
        }
      }
      previous = line.from
      pos = line.to + 1
    }
  }
  return Decoration.set(ranges)
}

function writingFocus(unit: WritingFocus) {
  return ViewPlugin.fromClass(
    class {
      decorations
      constructor(view: EditorView) {
        this.decorations = focusDecorations(view, unit)
      }
      update(update: ViewUpdate) {
        if (
          update.docChanged ||
          update.selectionSet ||
          update.viewportChanged ||
          syntaxTree(update.startState) !== syntaxTree(update.state)
        ) {
          this.decorations = focusDecorations(update.view, unit)
        }
      }
    },
    { decorations: (plugin) => plugin.decorations }
  )
}

export const focusParagraph = writingFocus('paragraph')
export const focusSentence = writingFocus('sentence')

export const typewriterScrolling: Extension = ViewPlugin.fromClass(
  class {
    private frame = 0
    update(update: ViewUpdate) {
      const { view } = update
      if (!update.docChanged || !update.transactions.some((tr) => tr.isUserEvent('input') || tr.isUserEvent('delete')))
        return
      this.destroy()
      this.frame = requestAnimationFrame(() => {
        this.frame = 0
        const selection = view.state.selection.main
        if (view.hasFocus && selection.empty) {
          view.dispatch({ effects: EditorView.scrollIntoView(selection.head, { y: 'center' }) })
        }
      })
    }
    destroy() {
      if (this.frame) cancelAnimationFrame(this.frame)
    }
  }
)
