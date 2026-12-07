import { WidgetType, type EditorView } from '@codemirror/view'
import type { SyntaxNode } from '@lezer/common'
import { nodeSource, type ReadSource } from './live-preview-scan.ts'
import { renderKatex, type PreviewMathBlock } from './markdown.ts'

export interface LiveMath extends PreviewMathBlock {
  display: boolean
  block: boolean
}

export function inlineMath(node: SyntaxNode, read: ReadSource): LiveMath {
  const display = node.name === 'InlineDisplayMath'
  const delimiter = display ? 2 : 1
  return {
    from: node.from,
    to: node.to,
    sourceFrom: node.from + delimiter,
    source: nodeSource(node, read).slice(delimiter, -delimiter),
    display,
    block: false
  }
}

const mathCache = new Map<string, string>()
const MATH_CACHE_LIMIT = 128

export class MathWidget extends WidgetType {
  readonly formula: LiveMath
  private readonly editable: boolean

  constructor(formula: LiveMath, editable: boolean) {
    super()
    this.formula = formula
    this.editable = editable
  }

  eq(other: MathWidget): boolean {
    return (
      other.formula.source === this.formula.source &&
      other.formula.display === this.formula.display &&
      other.formula.block === this.formula.block &&
      other.editable === this.editable &&
      other.formula.sourceFrom - other.formula.from === this.formula.sourceFrom - this.formula.from
    )
  }

  toDOM(view: EditorView): HTMLElement {
    const { source, from, sourceFrom, display } = this.formula
    const document = view.dom.ownerDocument
    const wrapper = document.createElement('span')
    wrapper.className = display ? 'peernotes-math peernotes-math-block' : 'peernotes-math'
    const button = this.editable ? document.createElement('button') : null
    if (button) {
      button.type = 'button'
      button.className = 'peernotes-math-button'
      button.setAttribute('aria-label', 'Edit equation ' + source)
      button.addEventListener('click', () => {
        if (view.state.readOnly) return
        const anchor = view.posAtDOM(wrapper) + sourceFrom - from
        view.dispatch({ selection: { anchor }, scrollIntoView: true })
        view.focus()
      })
      wrapper.appendChild(button)
    }
    // Block decorations exist throughout the document. Only mounted widgets need HTML.
    const key = (display ? 'display:' : 'inline:') + source
    let html = mathCache.get(key)
    if (html === undefined) {
      html = renderKatex(source, display)
      if (mathCache.size >= MATH_CACHE_LIMIT) mathCache.delete(mathCache.keys().next().value!)
      mathCache.set(key, html)
    }
    const target = button ?? wrapper
    target.innerHTML = html
    return wrapper
  }

  ignoreEvent(): boolean {
    return true
  }
}
