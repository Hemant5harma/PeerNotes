// Pure Markdown helpers for the right sidebar "About this note" data.
// No I/O, no DOM / React Native imports.

export interface HeadingInfo {
  level: 1 | 2 | 3 | 4 | 5 | 6
  text: string
  /** 1-based line number. */
  line: number
}

const FENCE_RE = /^(\s{0,3})(`{3,}|~{3,})/

function forEachNonFenceLine(md: string, fn: (line: string, lineNumber: number) => void): void {
  const lines = md.split(/\r?\n/)
  let fence: string | null = null
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]
    const m = FENCE_RE.exec(raw)
    if (m) {
      const ch = m[2][0]
      if (fence === null) {
        fence = ch
      } else if (fence === ch) {
        fence = null
      }
      continue
    }
    if (fence === null) fn(raw, i + 1)
  }
}

// One \s before the closing hashes, not \s+: \s+ backtracks quadratically on a long
// run of spaces (a shared note froze the panel). The heading text is trimmed anyway.
const HEADING_RE = /^\s{0,3}(#{1,6})(?:\s+|$)(.*?)(?:\s#+\s*)?$/

/**
 * Extract ATX headings, ignoring headings inside fenced code blocks.
 * Returns headings in document order with 1-based line numbers.
 */
export function extractHeadings(md: string): HeadingInfo[] {
  const headings: HeadingInfo[] = []
  forEachNonFenceLine(md, (line, lineNumber) => {
    const m = HEADING_RE.exec(line)
    if (!m) return
    const text = m[2].trim()
    if (text === '') return
    headings.push({
      level: m[1].length as HeadingInfo['level'],
      text,
      line: lineNumber
    })
  })
  return headings
}

const WIKILINK_RE = /!?\[\[([^\[\]]+)\]\]/g

/**
 * Extract unique wikilink targets from `[[target]]`, `[[target#heading]]`,
 * `[[target|alias]]` and embed forms like `![[target]]`.
 * Targets inside fenced code blocks are ignored.
 */
export function extractWikilinks(md: string): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  forEachNonFenceLine(md, (line) => {
    for (const m of line.matchAll(WIKILINK_RE)) {
      const raw = m[1]
      const target = raw.split(/[#|]/, 1)[0].trim()
      if (target === '' || seen.has(target)) continue
      seen.add(target)
      out.push(target)
    }
  })
  return out
}

const ATTACHMENT_RE = /attachment:([0-9a-f]{64})/g

/**
 * Extract unique 64-hex attachment hashes from `attachment:<hash>` references.
 */
export function extractAttachmentRefs(md: string): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const m of md.matchAll(ATTACHMENT_RE)) {
    const hash = m[1]
    if (seen.has(hash)) continue
    seen.add(hash)
    out.push(hash)
  }
  return out
}

function stripInline(s: string): string {
  return s
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/!\[\[[^\]]*\]\]/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\[[^\]]*\]/g, '$1')
    .replace(/\[\[([^\]|]*)\|([^\]]*)\]\]/g, '$2')
    .replace(/\[\[[^\]]*\]\]/g, '$1')
    .replace(/<((?:https?|mailto):[^>\s]+)>/g, '$1')
    .replace(/<\/?[a-zA-Z][^>]*>/g, ' ')
    .replace(/`+([^`]*)`+/g, '$1')
    .replace(/(\*\*|__)(?=\S)(.+?)(?<=\S)\1/g, '$2')
    .replace(/(^|[^\w*])\*(?=\S)([^*]+?)(?<=\S)\*(?![\w*])/g, '$1$2')
    .replace(/(^|[^\w])_(?=\S)([^_]+?)(?<=\S)_(?![\w])/g, '$1$2')
    .replace(/~~(?=\S)(.+?)(?<=\S)~~/g, '$1')
    .replace(/==(?=\S)(.+?)(?<=\S)==/g, '$1')
    .replace(/\\([\\`*_{}[\]()#+\-.!|>~])/g, '$1')
}

function stripBlock(line: string): string {
  return line
    .replace(/^\s{0,3}#{1,6}(?:\s+|$)/, ' ')
    .replace(/\s#+\s*$/, ' ')
    .replace(/^\s*(?:>\s?)+/, ' ')
    .replace(/^\s*(?:[-*+]|\d{1,9}[.)])\s+/, ' ')
    .replace(/^\s*\[[ xX]\]\s*/, ' ')
}

const WORD_RE = /[\p{L}\p{M}\p{N}]+/gu

/**
 * Count readable words outside fenced code blocks and Markdown syntax.
 */
export function wordCount(md: string): number {
  let text = ''
  forEachNonFenceLine(md, (line) => {
    text += stripBlock(stripInline(line)) + ' '
  })
  const matches = text.match(WORD_RE)
  return matches ? matches.length : 0
}
