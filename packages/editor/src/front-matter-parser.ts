// Lezer Markdown extension: a leading `--- … ---` YAML block becomes one
// `FrontMatter` node. Without it Lezer reads `title: x` + `---` as a setext
// heading (the line renders bold) and the first `---` as a rule.
//
// The block parser needs to know whether a closing `---` exists before it
// consumes lines; Lezer's public API only allows a one-line peek, so it reads
// the raw input through the (internal, but long-stable) `BlockContext.input`.
// If that field is ever missing the parser declines and Lezer behaves as before.

import type { MarkdownConfig } from '@lezer/markdown'
import { frontMatterEnd, FRONT_MATTER_RE } from './live-preview-scan.ts'

/** Look-ahead cap so a huge note without a closing delimiter stays cheap. */
const MAX_FRONT_MATTER = 200_000

export const frontMatterExtension: MarkdownConfig = {
  defineNodes: [{ name: 'FrontMatter', block: true }],
  parseBlock: [
    {
      name: 'FrontMatter',
      before: 'HorizontalRule',
      parse(cx, line) {
        if (cx.lineStart !== 0 || !FRONT_MATTER_RE.test(line.text)) return false
        const input = (cx as unknown as { input?: { read(from: number, to: number): string; length: number } }).input
        if (!input || typeof input.read !== 'function') return false
        const text = input.read(0, Math.min(input.length, MAX_FRONT_MATTER))
        const nl = text.indexOf('\n')
        if (nl === -1) return false
        const end = frontMatterEnd(text, nl + 1)
        if (end === -1) return false
        const to = Math.min(end - 1, text.length)
        let lineEnd = cx.lineStart + line.text.length
        while (lineEnd < to && cx.nextLine()) lineEnd = cx.lineStart + line.text.length
        cx.nextLine()
        cx.addElement(cx.elt('FrontMatter', 0, to))
        return true
      }
    }
  ]
}
