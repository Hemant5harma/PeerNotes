// Pure Markdown live-preview scanner.
//
// This module is the CodeMirror-free half of the live preview: it turns note
// text into a flat, document-ordered list of `{ from, to, class, type }` spans
// in one pass. `live-preview.ts` maps those spans onto CodeMirror decorations;
// keeping the scanner DOM-free and CodeMirror-free lets `test/scan.test.mjs`
// run it directly in Node (Node ≥ 23.6 strips the TypeScript types natively —
// no build step, no jsdom, no CodeMirror import).
//
// Scope — what gets decorated (D1 minimum):
//   ATX headings `# ` … `###### `       → line classes peernotes-h1 … -h6
//   emphasis `*x*` / `_x_`             → peernotes-em
//   strong `**x**` / `__x__`           → peernotes-strong
//   inline code `` `x` ``              → peernotes-code
//   `[[wikilink]]` / `![[embed]]`      → peernotes-wikilink / peernotes-embed
//   `#tag`                             → peernotes-tag
//   `> [!type]` callout first line     → peernotes-callout + per-type class
//   task-list lines `- [ ]` / `- [x]`  → peernotes-task (+ -checked) + box
//   `==highlight==`                    → peernotes-highlight
//
// Known approximations (live preview is a *preview*; markdown.ts is the source
// of truth for rendering — deliberately documented, not oversights):
//   - Constructs are matched per line: emphasis, code spans and highlights do
//     not span line breaks (CommonMark allows code spans/highlights to).
//   - Emphasis uses a first-closer match, not the full delimiter-stack
//     algorithm — e.g. `**a *b* c**` decorates the strong span but not the
//     nested em. Well-formed input matches CommonMark exactly.
//   - Indented (4-space) code blocks are not recognized; only ``` / ~~~
//     fences suppress decoration. Blockquote-interior lines are scanned as
//     plain inline text.
//   - Guard rails for pathological input (a crafted 200 KB single-line note
//     must not wedge the editor): inline scanning is skipped for lines longer
//     than MAX_INLINE_LINE, and closers are searched at most
//     INLINE_SCAN_WINDOW characters past an opener.

/**
 * CSS class names the live preview paints onto CodeMirror. The host (desktop
 * renderer / editor.html) owns the actual styles; this map is the contract.
 * A span's `class` may contain several of these, space-separated.
 */
export const livePreviewClasses = {
  heading1: 'peernotes-h1',
  heading2: 'peernotes-h2',
  heading3: 'peernotes-h3',
  heading4: 'peernotes-h4',
  heading5: 'peernotes-h5',
  heading6: 'peernotes-h6',
  strong: 'peernotes-strong',
  em: 'peernotes-em',
  code: 'peernotes-code',
  wikilink: 'peernotes-wikilink',
  embed: 'peernotes-embed',
  tag: 'peernotes-tag',
  callout: 'peernotes-callout',
  calloutMarker: 'peernotes-callout-marker',
  task: 'peernotes-task',
  taskChecked: 'peernotes-task-checked',
  taskBox: 'peernotes-task-box',
  highlight: 'peernotes-highlight'
} as const

/** The per-type callout class painted on a callout's first line. */
export function calloutTypeClass(type: string): string {
  return `peernotes-callout-${type.toLowerCase()}`
}

/** How a scanned span is realized in CodeMirror. */
export type DecorationSpecType = 'mark' | 'line'

/**
 * One decorated span. `from`/`to` are absolute offsets into the text passed
 * to {@link scanDecorations}. For `type: 'line'` spans the CodeMirror
 * decoration sits at `from` (the line start) and `to` is the end of the
 * line's content, so tests and hosts can assert the covered text.
 */
export interface DecorationSpec {
  from: number
  to: number
  /** One or more space-separated CSS class names. */
  class: string
  type: DecorationSpecType
}

// ---------------------------------------------------------------------------
// Line-shape regexes (applied to one line at a time; \r tolerated for CRLF
// input — CodeMirror itself always uses \n).
// ---------------------------------------------------------------------------

// Same delimiter markdown.ts requires for YAML front matter.
export const FRONT_MATTER_RE = /^-{3}[ \t]*\r?$/
// Opening fence: up to 3 spaces then ``` or ~~~.
const FENCE_RE = /^ {0,3}(`{3,}|~{3,})/
// A closing fence line is only the fence marker plus whitespace.
const FENCE_TAIL_RE = /^[ \t]*\r?$/
// ATX heading: up to 3 spaces, 1–6 `#`, then a space/tab or end of line.
const HEADING_RE = /^ {0,3}(#{1,6})(?:[ \t]|\r?$)/
// Callout first line: `> [!type]` right after the quote marker.
const CALLOUT_RE = /^ {0,3}>[ \t]*\[!([A-Za-z][\w-]*)\]/
// Task-list item: list bullet, then a GFM checkbox ([x] must be followed by
// whitespace or end of line, mirroring markdown.ts's TASK_ITEM_RE).
const TASK_RE = /^( {0,3}(?:[-*+]|\d{1,9}[.)])[ \t]+)\[([ xX])\](?=\r?$|[ \t])/
// Any blockquote line (used to tell a callout's first line from continuations).
const QUOTE_PREFIX_RE = /^ {0,3}>/

// Sticky inline regexes — `lastIndex` is set right before every exec, so they
// anchor at a given offset without slicing the line (no O(n²) allocations).
// Same shapes as the wikilink/tag rules in markdown.ts.
const WIKILINK_RE = /\[\[([^[\]|]+)(?:\|([^[\]|]*))?\]\]/y
const TAG_RE = /#([\p{L}\p{N}_/-]+)/uy
// A tag body must contain a letter or underscore (`#123` stays literal).
const TAG_WORD_RE = /[\p{L}_]/u
// Word characters, used for `_` word-boundary checks (snake_case stays literal).
const WORD_CHAR_RE = /[\p{L}\p{N}_]/u

// See the guard-rail note in the header comment.
const MAX_INLINE_LINE = 10_000
const INLINE_SCAN_WINDOW = 1_000

const HEADING_CLASSES = [
  livePreviewClasses.heading1,
  livePreviewClasses.heading2,
  livePreviewClasses.heading3,
  livePreviewClasses.heading4,
  livePreviewClasses.heading5,
  livePreviewClasses.heading6
]

/** Character at `i`, or '' past the ends of the line. */
function charAt(line: string, i: number): string {
  return i >= 0 && i < line.length ? line[i] : ''
}

function isSpaceTab(ch: string): boolean {
  return ch === ' ' || ch === '\t' || ch === '\r'
}

function isWord(ch: string): boolean {
  return ch !== '' && WORD_CHAR_RE.test(ch)
}

interface Fence {
  marker: string
  length: number
}

/**
 * Position just past a closed `--- … ---` front-matter block (starting the
 * line-scan at `from`), or -1 when there is no closing delimiter (an unclosed
 * leading `---` is a thematic break, not front matter — same call as
 * markdown.ts, which then renders the body untouched).
 */
export function frontMatterEnd(text: string, from: number): number {
  const len = text.length
  let pos = from
  while (pos <= len) {
    let nl = text.indexOf('\n', pos)
    if (nl === -1) nl = len
    if (FRONT_MATTER_RE.test(text.slice(pos, nl))) return nl + 1
    pos = nl + 1
  }
  return -1
}

function isClosingFence(match: RegExpExecArray, line: string, fence: Fence): boolean {
  const marker = match[1]
  return marker[0] === fence.marker && marker.length >= fence.length && FENCE_TAIL_RE.test(line.slice(match[0].length))
}

/**
 * Scan note text for live-preview spans. Pure function: one left-to-right pass
 * over `text`, O(n) for normal notes, guarded for pathological lines.
 *
 * Spans are emitted in document order (line decorations for a line before
 * inline marks on it), and every `type: 'line'` span starts exactly at a line
 * start — the invariant CodeMirror line decorations require.
 */
export function scanDecorations(text: string): DecorationSpec[] {
  const specs: DecorationSpec[] = []
  const len = text.length
  if (len === 0) return specs

  let pos = 0
  let fence: Fence | null = null
  let prevWasQuote = false

  while (pos <= len) {
    let nl = text.indexOf('\n', pos)
    if (nl === -1) nl = len
    const line = text.slice(pos, nl)

    // A closed front-matter block is skipped wholesale (it renders as the
    // property bar / is stripped by markdown.ts, not decorated here).
    if (pos === 0 && FRONT_MATTER_RE.test(line)) {
      const end = frontMatterEnd(text, nl + 1)
      if (end !== -1) {
        pos = end
        prevWasQuote = false
        continue
      }
    }

    const fenceMatch = FENCE_RE.exec(line)
    if (fence !== null) {
      // Inside a fenced code block: nothing is decorated, and only a
      // matching closing fence (same marker, at least as long, nothing else
      // on the line) ends the block.
      if (fenceMatch && isClosingFence(fenceMatch, line, fence)) fence = null
      prevWasQuote = false
      pos = nl + 1
      continue
    }
    if (fenceMatch) {
      // Opening fence line — kept plain (the info string may contain
      // backticks, brackets, … that must not be decorated).
      fence = { marker: fenceMatch[1][0], length: fenceMatch[1].length }
      prevWasQuote = false
      pos = nl + 1
      continue
    }

    scanLine(specs, line, pos, prevWasQuote)
    prevWasQuote = QUOTE_PREFIX_RE.test(line)
    pos = nl + 1
  }

  return specs
}

/** Line-level decorations for one non-fence, non-front-matter line. */
function scanLine(specs: DecorationSpec[], line: string, lineStart: number, prevWasQuote: boolean): void {
  const lineEnd = lineStart + line.length

  const heading = HEADING_RE.exec(line)
  if (heading) {
    specs.push({
      from: lineStart,
      to: lineEnd,
      class: HEADING_CLASSES[heading[1].length - 1],
      type: 'line'
    })
  } else {
    const callout = CALLOUT_RE.exec(line)
    // `> [!type]` only starts a callout on the first line of a blockquote.
    if (callout && !prevWasQuote) {
      const type = callout[1]
      const markerEnd = callout[0].length
      specs.push({
        from: lineStart,
        to: lineEnd,
        class: `${livePreviewClasses.callout} ${calloutTypeClass(type)}`,
        type: 'line'
      })
      // The `[!type]` token itself, so hosts can label/hide the raw marker.
      specs.push({
        from: lineStart + markerEnd - (type.length + 3),
        to: lineStart + markerEnd,
        class: livePreviewClasses.calloutMarker,
        type: 'mark'
      })
    }
  }

  const task = TASK_RE.exec(line)
  if (task) {
    const checked = task[2] !== ' '
    specs.push({
      from: lineStart,
      to: lineEnd,
      class: checked ? `${livePreviewClasses.task} ${livePreviewClasses.taskChecked}` : livePreviewClasses.task,
      type: 'line'
    })
    // The `[ ]` / `[x]` box itself.
    const boxFrom = lineStart + task[1].length
    specs.push({ from: boxFrom, to: boxFrom + 3, class: livePreviewClasses.taskBox, type: 'mark' })
  }

  if (line.length <= MAX_INLINE_LINE) scanInline(specs, line, lineStart)
}

/**
 * Inline decorations for one line, left to right. Constructs that match
 * consume their whole span so their interiors are not re-parsed (a wikilink's
 * `#heading` fragment is not also decorated as a tag, code-span content stays
 * plain, …).
 */
function scanInline(specs: DecorationSpec[], line: string, lineStart: number): void {
  const len = line.length
  let i = 0
  while (i < len) {
    const ch = charAt(line, i)
    if (ch === '\\') {
      i += 2 // escaped characters are literal (markdown-it's `escape` rule)
      continue
    }
    if (ch === '`') {
      i = scanCodeSpanAt(specs, line, i, lineStart)
      continue
    }
    if (ch === '!' && charAt(line, i + 1) === '[' && charAt(line, i + 2) === '[') {
      WIKILINK_RE.lastIndex = i + 1
      const m = WIKILINK_RE.exec(line)
      if (m) {
        specs.push({
          from: lineStart + i,
          to: lineStart + i + 1 + m[0].length,
          class: livePreviewClasses.embed,
          type: 'mark'
        })
        i += 1 + m[0].length
        continue
      }
      i++
      continue
    }
    if (ch === '[' && charAt(line, i + 1) === '[') {
      WIKILINK_RE.lastIndex = i
      const m = WIKILINK_RE.exec(line)
      if (m) {
        specs.push({
          from: lineStart + i,
          to: lineStart + i + m[0].length,
          class: livePreviewClasses.wikilink,
          type: 'mark'
        })
        i += m[0].length
        continue
      }
      i++
      continue
    }
    if (ch === '#') {
      i = scanTagAt(specs, line, i, lineStart)
      continue
    }
    if (ch === '=' && charAt(line, i + 1) === '=') {
      i = scanHighlightAt(specs, line, i, lineStart)
      continue
    }
    if (ch === '*' || ch === '_') {
      i = scanEmphasisAt(specs, line, i, lineStart, ch)
      continue
    }
    i++
  }
}

/** `#tag` — mirror of markdown.ts's tagRule (boundary + letter requirement). */
function scanTagAt(specs: DecorationSpec[], line: string, i: number, lineStart: number): number {
  const prev = charAt(line, i - 1)
  // A tag starts at the line start, after whitespace or after `(` — URL
  // fragments like `https://x#y` stay literal.
  if (prev !== '' && prev !== ' ' && prev !== '\t' && prev !== '\r' && prev !== '(') return i + 1
  TAG_RE.lastIndex = i
  const m = TAG_RE.exec(line)
  if (!m || !TAG_WORD_RE.test(m[1])) return i + 1
  specs.push({ from: lineStart + i, to: lineStart + i + m[0].length, class: livePreviewClasses.tag, type: 'mark' })
  return i + m[0].length
}

/** `` `code` `` — closing run must have exactly the opening run's length. */
function scanCodeSpanAt(specs: DecorationSpec[], line: string, i: number, lineStart: number): number {
  let openLen = 1
  while (charAt(line, i + openLen) === '`') openLen++
  const limit = Math.min(line.length, i + openLen + INLINE_SCAN_WINDOW)
  let j = i + openLen
  while (j < limit) {
    if (charAt(line, j) !== '`') {
      j++
      continue
    }
    let closeLen = 1
    while (charAt(line, j + closeLen) === '`') closeLen++
    if (closeLen === openLen) {
      // The character right after the opener run is never a backtick, so
      // the span always holds at least one character of content.
      specs.push({ from: lineStart + i, to: lineStart + j + openLen, class: livePreviewClasses.code, type: 'mark' })
      return j + openLen
    }
    j += closeLen
  }
  return i + openLen
}

/**
 * `==highlight==` — simplified mirror of markdown.ts's highlightRule: the
 * opener must hug content, a closer candidate preceded by whitespace fails
 * the whole match, `===` is skipped as a closer.
 */
function scanHighlightAt(specs: DecorationSpec[], line: string, i: number, lineStart: number): number {
  const after = charAt(line, i + 2)
  if (after === '' || after === '=' || isSpaceTab(after)) return i + 2
  const limit = Math.min(line.length, i + INLINE_SCAN_WINDOW)
  for (let j = i + 2; j < limit - 1; j++) {
    if (charAt(line, j) !== '=' || charAt(line, j + 1) !== '=') continue
    const before = charAt(line, j - 1)
    if (isSpaceTab(before) || before === '=') return i + 2
    if (charAt(line, j + 2) === '=') continue // `===` — not a closer here
    specs.push({ from: lineStart + i, to: lineStart + j + 2, class: livePreviewClasses.highlight, type: 'mark' })
    return j + 2
  }
  return i + 2
}

/**
 * `*em*` / `**strong**` (and the `_` forms), covering the whole construct
 * including its markers. Simplified CommonMark flanking: an opener must be
 * followed by content, a closer must be preceded by content; `_` additionally
 * never opens or closes intraword (`snake_case_here` stays literal). A
 * `***x***` opener/closer pair decorates as strong+em together.
 */
function scanEmphasisAt(specs: DecorationSpec[], line: string, i: number, lineStart: number, marker: string): number {
  let openLen = 1
  while (charAt(line, i + openLen) === marker) openLen++
  const after = charAt(line, i + openLen)
  if (after === '' || isSpaceTab(after)) return i + openLen
  if (marker === '_' && isWord(charAt(line, i - 1))) return i + openLen

  const need = openLen >= 2 ? 2 : 1
  const limit = Math.min(line.length, i + openLen + INLINE_SCAN_WINDOW)
  let j = i + openLen
  while (j < limit) {
    if (charAt(line, j) !== marker) {
      j++
      continue
    }
    let closeLen = 1
    while (charAt(line, j + closeLen) === marker) closeLen++
    const before = charAt(line, j - 1)
    // The character right after the opener run is never the marker, so there
    // is always at least one character of content before a closer.
    if (closeLen >= need && !isSpaceTab(before)) {
      const afterClose = charAt(line, j + closeLen)
      if (marker !== '_' || afterClose === '' || !isWord(afterClose)) {
        const consume = Math.min(openLen, closeLen)
        const strong = openLen >= 2
        const cls =
          strong && openLen >= 3 && closeLen >= 3
            ? `${livePreviewClasses.strong} ${livePreviewClasses.em}`
            : strong
              ? livePreviewClasses.strong
              : livePreviewClasses.em
        specs.push({ from: lineStart + i, to: lineStart + j + consume, class: cls, type: 'mark' })
        return j + consume
      }
    }
    j += closeLen
  }
  return i + openLen
}
