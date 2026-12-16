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

const HEADING_PREFIX_RE = /^\s{0,3}(#{1,6})(?:\s+|$)/
const CLOSING_HASHES_RE = /\s#+\s*$/
const LINE_TERMINATOR_RE = /[\r\n\u2028\u2029]/

/**
 * Extract ATX headings, ignoring headings inside fenced code blocks.
 * Returns headings in document order with 1-based line numbers.
 */
export function extractHeadings(md: string): HeadingInfo[] {
  const headings: HeadingInfo[] = []
  forEachNonFenceLine(md, (line, lineNumber) => {
    // Scan the prefix separately so invalid heading text cannot make it backtrack.
    const m = HEADING_PREFIX_RE.exec(line)
    if (!m) return
    const content = line.slice(m[0].length).replace(CLOSING_HASHES_RE, '')
    if (LINE_TERMINATOR_RE.test(content)) return
    const text = content.trim()
    if (text === '') return
    headings.push({
      level: m[1].length as HeadingInfo['level'],
      text,
      line: lineNumber
    })
  })
  return headings
}

/** 1-based line of the first heading whose text matches `heading` (case-insensitive), or null. */
export function headingLineFor(md: string, heading: string): number | null {
  const wanted = heading.trim().toLowerCase()
  if (!wanted) return null
  return extractHeadings(md).find((h) => h.text.toLowerCase() === wanted)?.line ?? null
}

// Escaped delimiters belong to the target or alias.
export const WIKILINK_RE = /\[\[((?:\\[^\r\n]|[^[\]|\\\r\n])+)(?:\|((?:\\[^\r\n]|[^[\]|\\\r\n])*))?\]\]/y
const ESCAPABLE = '\\|#[]'

export function escapeWikilinkPart(text: string): string {
  return text.replace(/[\\|#[\]]/g, '\\$&')
}

export function unescapeWikilinkPart(text: string): string {
  return text.replace(/\\([\\|#[\]])/g, '$1')
}

/** Index of the first unescaped delimiter. */
export function wikilinkDelimiter(text: string, delimiters: string): number {
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\\' && i + 1 < text.length && ESCAPABLE.includes(text[i + 1])) i++
    else if (delimiters.includes(text[i])) return i
  }
  return -1
}

export function splitWikilinkTarget(target: string): { page: string; heading: string } {
  const bar = wikilinkDelimiter(target, '|')
  const link = bar < 0 ? target : target.slice(0, bar)
  const hash = wikilinkDelimiter(link, '#')
  const page = hash < 0 ? link : link.slice(0, hash)
  const heading = hash < 0 ? '' : link.slice(hash + 1)
  return { page: unescapeWikilinkPart(page), heading: unescapeWikilinkPart(heading) }
}

const WIKILINK_GLOBAL = new RegExp(WIKILINK_RE.source, 'g')

/**
 * Extract unique wikilink targets from `[[target]]`, `[[target#heading]]`,
 * `[[target|alias]]` and embed forms like `![[target]]`.
 * Targets inside fenced code blocks are ignored.
 */
export function extractWikilinks(md: string): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  forEachNonFenceLine(md, (line) => {
    for (const m of line.matchAll(WIKILINK_GLOBAL)) {
      const raw = m[1]
      const target = splitWikilinkTarget(raw).page.trim()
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

function replaceBracketMarkup(
  text: string,
  opening: string,
  suffix: '(' | '[' | ']',
  replacement: (label: string) => string | undefined
): string {
  const parts: string[] = []
  const endDelimiter = suffix === '(' ? ')' : ']'
  let searchFrom = 0
  let copiedThrough = 0
  while (true) {
    const start = text.indexOf(opening, searchFrom)
    if (start === -1) break
    const labelStart = start + opening.length
    const labelEnd = text.indexOf(']', labelStart)
    if (labelEnd === -1) break

    // All openers within this label share its closing bracket. Skip them if the match fails.
    const afterLabel = labelEnd + 1
    searchFrom = afterLabel
    if (text[afterLabel] !== suffix) continue
    const value = replacement(text.slice(labelStart, labelEnd))
    if (value === undefined) continue

    const end = suffix === ']' ? afterLabel : text.indexOf(endDelimiter, afterLabel + 1)
    if (end === -1) break
    parts.push(text.slice(copiedThrough, start), value)
    copiedThrough = end + 1
    searchFrom = copiedThrough
  }
  if (copiedThrough === 0) return text
  parts.push(text.slice(copiedThrough))
  return parts.join('')
}

function stripInline(s: string): string {
  const omitImage = () => ' '
  const keepLabel = (label: string) => label || undefined
  let text = replaceBracketMarkup(s, '![', '(', omitImage)
  text = replaceBracketMarkup(text, '![[', ']', omitImage)
  text = replaceBracketMarkup(text, '[', '(', keepLabel)
  text = replaceBracketMarkup(text, '[', '[', keepLabel)
  text = replaceBracketMarkup(text, '[[', ']', (label) => {
    const pipe = label.indexOf('|')
    if (pipe !== -1) return label.slice(pipe + 1)
  })
  // Keep counting each plain wikilink as one word.
  text = replaceBracketMarkup(text, '[[', ']', () => '$1')
  return text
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
    .replace(HEADING_PREFIX_RE, ' ')
    .replace(CLOSING_HASHES_RE, ' ')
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
