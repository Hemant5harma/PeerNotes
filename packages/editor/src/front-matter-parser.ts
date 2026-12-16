// Lezer Markdown extension: a leading `--- … ---` YAML block becomes one
// `FrontMatter` node. Without it Lezer reads `title: x` + `---` as a setext
// heading (the line renders bold) and the first `---` as a rule.
//
// The block parser needs to know whether a closing `---` exists before it
// consumes lines; Lezer's public API only allows a one-line peek, so it reads
// the raw input through the (internal, but long-stable) `BlockContext.input`.
// If that field is ever missing the parser declines and Lezer behaves as before.

import type { MarkdownConfig } from '@lezer/markdown'
import { findFrontMatter, FRONT_MATTER_RE } from '../../core/lib/front-matter.mjs'

export function findLiveFrontMatter(text: string): ReturnType<typeof findFrontMatter> {
  if (text.charCodeAt(0) !== 0xfeff) return findFrontMatter(text)
  const block = findFrontMatter(text.slice(1))
  return block && { ...block, start: block.start + 1, close: block.close + 1, to: block.to + 1 }
}

/** Look-ahead cap so a huge note without a closing delimiter stays cheap. */
const MAX_FRONT_MATTER = 200_000

export const frontMatterExtension: MarkdownConfig = {
  defineNodes: [{ name: 'FrontMatter', block: true }],
  parseBlock: [
    {
      name: 'FrontMatter',
      before: 'HorizontalRule',
      parse(cx, line) {
        if (cx.lineStart !== 0 || !FRONT_MATTER_RE.test(line.text.replace(/^\uFEFF/, ''))) return false
        const input = (cx as unknown as { input?: { read(from: number, to: number): string; length: number } }).input
        if (!input || typeof input.read !== 'function') return false
        const text = input.read(0, Math.min(input.length, MAX_FRONT_MATTER))
        const block = findLiveFrontMatter(text)
        if (!block) return false
        const { to } = block
        let lineEnd = cx.lineStart + line.text.length
        while (lineEnd < to && cx.nextLine()) lineEnd = cx.lineStart + line.text.length
        cx.nextLine()
        cx.addElement(cx.elt('FrontMatter', 0, to))
        return true
      }
    }
  ]
}
