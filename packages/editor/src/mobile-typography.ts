import { syntaxTree } from '@codemirror/language'
import { Decoration, EditorView, ViewPlugin, type ViewUpdate } from '@codemirror/view'
import type { Extension, Range } from '@codemirror/state'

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

const dimmed = Decoration.line({ class: 'pn-focus-dimmed' })

function focusLines(view: EditorView) {
  const { state } = view
  const tree = syntaxTree(state)
  const head = state.selection.main.head
  const line = state.doc.lineAt(head)
  let paragraph = tree.resolveInner(head, head === line.from ? 1 : -1)
  while (paragraph.parent && paragraph.name !== 'Paragraph') paragraph = paragraph.parent
  const first = paragraph.name === 'Paragraph' ? state.doc.lineAt(paragraph.from).from : line.from
  const last = paragraph.name === 'Paragraph' ? state.doc.lineAt(paragraph.to).from : line.from
  const ranges: Range<Decoration>[] = []
  let previous = -1
  for (const { from, to } of view.visibleRanges) {
    for (let pos = from; pos <= to;) {
      const visible = state.doc.lineAt(pos)
      if (visible.from > previous && (visible.from < first || visible.from > last)) {
        ranges.push(dimmed.range(visible.from))
      }
      previous = visible.from
      pos = visible.to + 1
    }
  }
  return Decoration.set(ranges)
}

export const focusParagraph = ViewPlugin.fromClass(
  class {
    decorations
    constructor(view: EditorView) {
      this.decorations = focusLines(view)
    }
    update(update: ViewUpdate) {
      if (
        update.docChanged ||
        update.selectionSet ||
        update.viewportChanged ||
        syntaxTree(update.startState) !== syntaxTree(update.state)
      ) {
        this.decorations = focusLines(update.view)
      }
    }
  },
  { decorations: (plugin) => plugin.decorations }
)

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
