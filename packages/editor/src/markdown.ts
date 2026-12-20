// Reading-view Markdown renderer.
//
// Pure function: note body text in → sanitized HTML out. Used by the desktop
// renderer and the Android WebView reading view to display notes.
//
// Security model:
//   - `markdown-it` is configured with `html: false`, so raw HTML in note
//     bodies is escaped, never emitted. Every tag in the output comes from
//     this module's own rules, and all user-derived text interpolated into
//     attributes/HTML is escaped (markdown-it escapes token attributes; the
//     few places below that build HTML by hand use `escapeHtml`).
//   - markdown-it's default link validation still rejects `javascript:` /
//     `vbscript:` / `file:` / most `data:` URLs in links and images.
//   - KaTeX runs with `trust` off (default) so `\href`/`\includegraphics`
//     cannot produce links or remote content, and `throwOnError: false` so a
//     bad formula renders as error markup instead of throwing.
//   - Mermaid blocks are emitted as inert `<div class="mermaid">` text.
//     The reading pane draws them afterwards (see mermaid-render.ts).
//
// Feature map (what the product needs):
//   CommonMark, GFM tables / strikethrough / task lists / autolinks,
//   YAML front-matter, [[wiki links]] + ![[embeds]] + #tags, callouts,
//   mermaid fences, KaTeX math ($…$, $$…$$), hljs code blocks, ==highlights==.
//
import MarkdownIt from 'markdown-it'
import type { Env, StateBlock, StateCore, StateInline, Token } from 'markdown-it'
import hljs from 'highlight.js'
import katex from 'katex'
import { findFrontMatter, FRONT_MATTER_KEY_RE } from '../../core/lib/front-matter.mjs'
import {
  calloutHeader,
  imagePlaceholderText,
  isRemoteImageUrl,
  parseTableMeta,
  type TableMeta
} from './live-preview-blocks.ts'
import { isAttachmentUrl } from './live-preview-plan.ts'
import { parseLiveMarkdown } from './live-preview-scan.ts'
import { findLiveFrontMatter } from './front-matter-parser.ts'
import { parseImageAlt, type ImageSize } from './image-size.ts'
import { splitWikilinkTarget, unescapeWikilinkPart, WIKILINK_RE } from '../../shared/src/note-info.ts'
import { INTERRUPTED_UPLOAD_TEXT, UPLOAD_ERROR_TEXT, UPLOAD_OVERSIZED_TEXT } from './paste.ts'

export { splitWikilinkTarget }

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

export interface EmbedAttachment {
  hash: string
  name: string
  mime: string
  size?: number
  deleted?: boolean
}

export interface EmbedResolvers {
  resolveAttachmentName?: (name: string) => EmbedAttachment | undefined
  resolveNoteTitle?: (name: string) => string | undefined
  imageUrl?: (hash: string) => string | null | undefined
}

/** Options for {@link renderMarkdown}. */
export interface RenderOptions extends EmbedResolvers {
  /**
   * Render `$…$` / `$$…$$` TeX with KaTeX. When `false`, math is left as
   * literal `<code>` showing the source.
   */
  math?: boolean
  /**
   * Emit `<div class="mermaid">` placeholders for ```` ```mermaid ```` fences.
   * When `false`, mermaid fences render as ordinary code blocks. Diagrams are
   * drawn later by mermaid-render.ts, never here.
   */
  mermaid?: boolean
  /**
   * Load `http(s)` images. Unlike the other flags this defaults to `false`
   * (privacy: a remote image tells its host the note was opened): a blocked
   * image renders as a `<span class="image-blocked">` chip. `data:` images
   * always render.
   */
  webImages?: boolean
  /** Preview only attachment images supplied by imageUrl. */
  attachmentImagesOnly?: boolean
  /** Render mobile image captions and source line anchors. */
  mobileReading?: boolean
  wrappedCodeLines?: ReadonlySet<number>
  /** Add source-line anchors and scrollable table regions (implied by `mobileReading`). */
  lineAnchors?: boolean
  /** Enable task toggling in the mobile editor's Reading pane. */
  editableTasks?: boolean
  editablePendingImages?: boolean
  pendingImageStatuses?: ReadonlyMap<string, 'uploading' | 'error' | 'oversized'>
}

/** Front-matter parsed from the leading YAML block, or `null` if absent. */
export type FrontMatter = Record<string, unknown> | null

/** Result of {@link renderMarkdown}. */
export interface RenderMarkdownResult {
  /** Sanitized HTML for the note body (front matter excluded). */
  html: string
  /** Best-effort parsed YAML front matter, or `null` when there is none. */
  frontMatter: FrontMatter
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

// ---------------------------------------------------------------------------
// YAML front matter (no YAML dependency — deliberately best-effort)
// ---------------------------------------------------------------------------

// Supported: a leading `---` block with top-level `key: value` lines where the
// value is a string / number / true / false / null / inline `[a, b]` array, or
// empty (→ null). Quoted strings are unquoted minimally.
// NOT supported (skipped, kept simple on purpose): nested maps, block scalars
// (`|` / `>`), anchors/aliases, multi-line lists — indented continuation and
// `- item` lines are ignored rather than guessed at.
const MAX_FRONT_MATTER_DEPTH = 32

function splitFrontMatter(body: string): { frontMatter: FrontMatter; markdown: string; skippedLines: number } {
  const block = findFrontMatter(body)
  if (!block) return { frontMatter: null, markdown: body, skippedLines: 0 }
  const lines = body.slice(block.start, block.close).split('\n')
  const frontMatter = parseFrontMatterYaml(lines)
  return { frontMatter, markdown: body.slice(block.to + 1), skippedLines: lines.length + 1 }
}

function parseFrontMatterYaml(lines: string[]): Record<string, unknown> {
  const result: Record<string, unknown> = {}
  for (const raw of lines) {
    const m = FRONT_MATTER_KEY_RE.exec(raw.replace(/\r$/, ''))
    if (!m) continue
    let key = m[1].trim()
    const keyQuoted = /^"(.*)"$/.exec(key) ?? /^'(.*)'$/.exec(key)
    if (keyQuoted) key = keyQuoted[1] ?? key
    const value = m[2].trim()
    const parsed = parseFrontMatterScalar(value)
    result[key] = parsed === undefined ? value : parsed
  }
  return result
}

type FrontMatterScalar = string | number | boolean | null | FrontMatterScalar[]

function parseFrontMatterScalar(value: string, depth = 0): FrontMatterScalar | undefined {
  if (value === '' || value === '~' || value === 'null') return null
  const dq = /^"(.*)"$/.exec(value)
  if (dq) return (dq[1] ?? '').replace(/\\(["\\])/g, '$1')
  const sq = /^'(.*)'$/.exec(value)
  if (sq) return (sq[1] ?? '').replace(/''/g, "'")
  if (value === 'true') return true
  if (value === 'false') return false
  if (/^-?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(value)) return Number(value)
  if (value.startsWith('[') && value.endsWith(']')) {
    // Keep the original property value if any array nests too deeply.
    if (depth === MAX_FRONT_MATTER_DEPTH) return undefined
    const inner = value.slice(1, -1).trim()
    if (!inner) return []
    const items: FrontMatterScalar[] = []
    for (const item of inner.split(',')) {
      const parsed = parseFrontMatterScalar(item.trim(), depth + 1)
      if (parsed === undefined) return undefined
      items.push(parsed)
    }
    return items
  }
  return value
}

// ---------------------------------------------------------------------------
// KaTeX
// ---------------------------------------------------------------------------

export function renderKatex(tex: string, displayMode: boolean): string {
  try {
    return katex.renderToString(tex, { displayMode, throwOnError: false })
  } catch {
    // Unreachable with throwOnError: false, but never let a formula take the
    // whole render down.
    return `<code class="katex-error">${escapeHtml(tex)}</code>`
  }
}

// ---------------------------------------------------------------------------
// Custom inline rules
// ---------------------------------------------------------------------------

const TAG_RE = /^#([\p{L}\p{N}_/-]+)/u
// A literal task marker can end the item or precede whitespace. The
// lookahead is zero-width so the space stays in the output after the checkbox.
const TASK_ITEM_RE = /^\[([ xX])\](?=[ \t\n]|$)/

export function resolveEmbedAttachment(target: string, resolvers: EmbedResolvers): EmbedAttachment | undefined {
  const attachment = resolvers.resolveAttachmentName?.(unescapeWikilinkPart(target))
  return attachment && !attachment.deleted && isAttachmentUrl(`attachment:${attachment.hash}`) ? attachment : undefined
}

function attachmentSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function imageStyle(size: ImageSize | null): string {
  if (!size) return ''
  const { width, height } = size
  return `width:${width}px;height:auto;${height === undefined ? '' : `aspect-ratio:${width}/${height};`}max-width:100%`
}

function attachmentPlaceholder(hash: string, size: ImageSize | null, alt: string, embed = false): string {
  const dataW = size ? ` data-w="${size.width}"` : ''
  const dataH = size?.height !== undefined ? ` data-h="${size.height}"` : ''
  const style = size ? ` style="${imageStyle(size)}"` : ''
  const dataAlt = ` data-pn-${embed ? 'embed-image' : 'image-alt'}="${escapeHtml(alt)}"`
  return `<span class="peernotes-attachment-placeholder" data-peernotes-attachment="${escapeHtml(hash)}"${dataW}${dataH}${dataAlt}${style}>Image not available yet</span>`
}

export function embedTarget(source: string): string {
  return matchEmbed(source, 0)?.[1]?.trim() ?? ''
}

function matchEmbed(source: string, from: number): RegExpExecArray | null {
  WIKILINK_RE.lastIndex = from + 1
  return WIKILINK_RE.exec(source)
}

function attachmentCardOpen(hash: string): string {
  return `<button type="button" class="pn-embed-card" data-pn-open-attachment="${hash}"><span aria-hidden="true">📎</span> `
}

function renderEmbed(target: string, suffix: string, resolvers: EmbedResolvers): string {
  const attachment = resolveEmbedAttachment(target, resolvers)
  if (attachment) {
    const { hash, mime, size } = attachment
    const name = escapeHtml(attachment.name)
    if (mime.startsWith('image/')) {
      const dimensions = parseImageAlt(`|${suffix}`).size
      const url = resolvers.imageUrl?.(hash)
      if (!url) return attachmentPlaceholder(hash, dimensions, attachment.name, true)
      const style = dimensions ? ` style="${imageStyle(dimensions)}"` : ''
      return `<button type="button" class="pn-attachment-open pn-embed-image" data-peernotes-attachment="${hash}" aria-label="Open image: ${name}"><img src="${escapeHtml(url)}" alt="${name}" loading="lazy"${style}></button>`
    }
    const bytes =
      size !== undefined && Number.isFinite(size) && size >= 0 ? ` <small>${attachmentSize(size)}</small>` : ''
    return `${attachmentCardOpen(hash)}${name}${bytes}</button>`
  }
  const { page, heading } = splitWikilinkTarget(target)
  const title = resolvers.resolveNoteTitle?.(page)
  if (title) {
    const label = escapeHtml(heading ? `${title} › ${heading}` : title)
    return `<button type="button" class="pn-embed-card" data-wikilink="${escapeHtml(target)}" aria-label="Open ${label}">${label} <span class="pn-embed-action" aria-hidden="true">Open</span></button>`
  }
  return `<span class="pn-embed-card">Not found: ${escapeHtml(unescapeWikilinkPart(target))}</span>`
}

export function renderEmbedSource(source: string, resolvers: EmbedResolvers): string {
  const match = matchEmbed(source, 0)
  return match ? renderEmbed(match[1].trim(), unescapeWikilinkPart(match[2]?.trim() ?? ''), resolvers) : ''
}

/**
 * `![[file]]` embeds. Registered before the image rule, which declines
 * `![[` on its own, so the `!` never leaks into text output.
 */
function embedRule(state: StateInline, silent: boolean): boolean {
  const pos = state.pos
  if (state.src.charCodeAt(pos) !== 0x21 /* ! */) return false
  if (state.src.charCodeAt(pos + 1) !== 0x5b || state.src.charCodeAt(pos + 2) !== 0x5b) return false
  const m = matchEmbed(state.src, pos)
  if (!m) return false
  const target = (m[1] ?? '').trim()
  const alias = unescapeWikilinkPart((m[2] ?? '').trim())
  // Regex guarantees a non-empty target, but stay defensive.
  if (!target) return false
  // silent mode (inside link labels) must still move past the match, or markdown-it throws
  if (silent) {
    state.pos += 1 + (m[0]?.length ?? 0)
    return true
  }
  const token = state.push('embed', 'span', 0)
  token.content = alias
  token.meta = { target }
  state.pos += 1 + (m[0]?.length ?? 0)
  return true
}

// Beyond the last closing bracket, custom and standard link rules would all
// fail. Consume the literal opener without rescanning the remaining paragraph.
const lastClosingBracket = new WeakMap<StateInline, number>()

function unclosedBracketRule(state: StateInline, silent: boolean): boolean {
  const { src, pos } = state
  const code = src.charCodeAt(pos)
  if (code !== 0x5b && !(code === 0x21 && src.charCodeAt(pos + 1) === 0x5b)) return false
  let close = lastClosingBracket.get(state)
  if (close === undefined) {
    close = src.lastIndexOf(']')
    lastClosingBracket.set(state, close)
  }
  if (pos < close) return false
  if (!silent) state.pending += src[pos]
  state.pos++
  return true
}

const FOOTNOTE_REF_RE = /\[\^([^[\]\s]+)\]/y
export const FOOTNOTE_DEFINITION_RE = /^\[\^([^[\]\s]+)\]:[ \t]*/

function footnoteRefRule(state: StateInline, silent: boolean): boolean {
  const { src, pos, posMax } = state
  if (src[pos] !== '[' || src[pos + 1] !== '^') return false
  FOOTNOTE_REF_RE.lastIndex = pos
  const match = FOOTNOTE_REF_RE.exec(src)
  if (!match || FOOTNOTE_REF_RE.lastIndex > posMax) return false
  state.pos = FOOTNOTE_REF_RE.lastIndex
  if (!silent) {
    const token = state.push(state.linkLevel ? 'text' : 'footnote_ref', '', 0)
    token.content = match[0]
  }
  return true
}

/** `[[Name]]`, `[[Name#heading]]`, `[[Name|alias]]` → placeholder anchors. */
function wikilinkRule(state: StateInline, silent: boolean): boolean {
  const pos = state.pos
  if (state.src.charCodeAt(pos) !== 0x5b || state.src.charCodeAt(pos + 1) !== 0x5b) return false
  WIKILINK_RE.lastIndex = pos
  const m = WIKILINK_RE.exec(state.src)
  if (!m) return false
  const target = (m[1] ?? '').trim()
  const alias = (m[2] ?? '').trim()
  if (!target) return false
  if (silent) {
    state.pos += m[0]?.length ?? 0
    return true
  }
  const { page, heading } = splitWikilinkTarget(target)

  const open = state.push('wikilink_open', 'a', 1)
  open.attrSet('class', 'wikilink')
  open.attrSet('data-wikilink', target)
  if (heading) open.attrSet('data-wikilink-heading', heading)
  const text = state.push('text', '', 0)
  text.content = unescapeWikilinkPart(alias) || page || unescapeWikilinkPart(target)
  state.push('wikilink_close', 'a', -1)
  state.pos += m[0]?.length ?? 0
  return true
}

/** `#nested/tags` → placeholder tag anchors. */
function tagRule(state: StateInline, silent: boolean): boolean {
  const pos = state.pos
  if (state.src.charCodeAt(pos) !== 0x23 /* # */) return false
  // Must start a "word" here: whitespace, text start or an opening paren.
  // This keeps URL fragments (`http://x#y`) out of the tag parser.
  if (pos > 0 && !/[\s(]/.test(state.src[pos - 1] ?? '')) return false
  const m = TAG_RE.exec(state.src.slice(pos))
  if (!m) return false
  const tag = m[1] ?? ''
  // Tags must contain a letter or underscore; `#123` / `#1/2` stay literal.
  if (!/[\p{L}_]/u.test(tag)) return false
  if (silent) {
    state.pos += m[0]?.length ?? 0
    return true
  }

  const open = state.push('tag_open', 'a', 1)
  open.attrSet('class', 'tag')
  open.attrSet('data-tag', tag)
  const text = state.push('text', '', 0)
  text.content = `#${tag}`
  state.push('tag_close', 'a', -1)
  state.pos += m[0]?.length ?? 0
  return true
}

/** Match math inside a paragraph, including a literal unmatched double delimiter. */
export function matchInlineMath(src: string, start: number, posMax = src.length) {
  if (src[start] !== '$') return null
  const display = start + 1 < posMax && src[start + 1] === '$'
  const markup = display ? '$$' : '$'
  const contentStart = start + markup.length
  if (!display && (contentStart >= posMax || /\s/.test(src[contentStart]))) return null

  for (let close = contentStart; close < posMax; close++) {
    const ch = src[close]
    if (display && ch === '\n') break
    if (ch === '\\' && (!display || src[close + 1] !== '\n')) {
      close++
      continue
    }
    const end = close + markup.length
    if (end > posMax || !src.startsWith(markup, close)) continue
    const before = src[close - 1]
    const after = src[end] ?? ''
    if (close === contentStart || /\s/.test(before)) break
    if (!display && (before === '\\' || /[0-9]/.test(after))) break
    // Keep ticker pairs such as $AAPL/$MSFT literal.
    if (
      !display &&
      before === '/' &&
      /[A-Z]/.test(after) &&
      /^[A-Z][A-Z0-9.]*\/$/.test(src.slice(contentStart, close))
    ) {
      break
    }

    return { end, content: src.slice(contentStart, close), markup, display }
  }

  // An unmatched double delimiter is literal, including its second dollar.
  return display ? { end: contentStart, content: null, markup, display } : null
}

function mathInlineRule(state: StateInline, silent: boolean): boolean {
  const match = matchInlineMath(state.src, state.pos, state.posMax)
  if (!match) return false
  if (!silent) {
    if (match.content === null) state.pending += match.markup
    else {
      const token = state.push('math_inline', 'span', 0)
      token.content = match.content
      token.markup = match.markup
      if (match.display) token.meta = { display: true }
    }
  }
  state.pos = match.end
  return true
}

/** `==highlight==` → `<mark>…</mark>`. Content is plain text (no nested markup). */
function highlightRule(state: StateInline, silent: boolean): boolean {
  const src = state.src
  const pos = state.pos
  if (src.charCodeAt(pos) !== 0x3d /* = */ || src.charCodeAt(pos + 1) !== 0x3d) return false
  const after = src[pos + 2]
  if (after === undefined || after === '=' || /[ \t\n]/.test(after)) return false

  let close = -1
  for (let i = pos + 2; i < state.posMax - 1; i++) {
    if (src.charCodeAt(i) !== 0x3d || src.charCodeAt(i + 1) !== 0x3d) continue
    const before = src[i - 1]
    if (before === undefined || /[ \t\n]/.test(before) || before === '=') return false
    if (src[i + 2] === '=') continue // `===` — not a closer here
    close = i
    break
  }
  if (close === -1) return false
  if (silent) {
    state.pos = close + 2
    return true
  }
  state.push('mark_open', 'mark', 1)
  const text = state.push('text', '', 0)
  text.content = src.slice(pos + 2, close)
  state.push('mark_close', 'mark', -1)
  state.pos = close + 2
  return true
}

// ---------------------------------------------------------------------------
// Custom block rule
// ---------------------------------------------------------------------------

function footnoteDefRule(state: StateBlock, startLine: number, endLine: number, silent: boolean): boolean {
  if (state.sCount[startLine] - state.blkIndent >= 4) return false
  const start = state.bMarks[startLine] + state.tShift[startLine]
  if (!state.src.startsWith('[^', start)) return false
  const header = state.src.slice(start, state.eMarks[startLine])
  const match = FOOTNOTE_DEFINITION_RE.exec(header)
  if (!match) return false
  if (silent) return true

  const indent = state.blkIndent + 4
  let end = startLine + 1
  for (let line = end; line < endLine; line++) {
    if (state.isEmpty(line)) continue
    if (state.sCount[line] < indent) break
    end = line + 1
  }
  const env = state.env as RenderEnv
  const definitions = (env.footnoteDefinitions ??= new Map())
  if (!definitions.has(match[1])) {
    const rest = state.getLines(startLine + 1, end, indent, false)
    definitions.set(match[1], { content: header.slice(match[0].length) + (rest ? '\n' + rest : ''), line: startLine })
  }
  state.line = end
  return true
}

/**
 * Table settings comment (`<!-- table cols=120,240 full -->`, see
 * live-preview-blocks.ts): never shown, its widths and full width are applied
 * to the table on the next line by the table_open renderer below.
 */
function tableMetaRule(state: StateBlock, startLine: number, _endLine: number, silent: boolean): boolean {
  if (state.sCount[startLine] - state.blkIndent >= 4) return false
  const meta = parseTableMeta(state.src.slice(state.bMarks[startLine], state.eMarks[startLine]))
  if (!meta) return false
  if (silent) return true
  const token = state.push('table_meta', '', 0)
  token.meta = { ...meta }
  token.map = [startLine, startLine + 1]
  token.hidden = true
  state.line = startLine + 1
  return true
}

/** Hand each settings comment to the table right after it. */
function tableMetaCoreRule(state: StateCore): void {
  const tokens = state.tokens
  for (let i = 0; i < tokens.length - 1; i++) {
    if (tokens[i].type === 'table_meta' && tokens[i + 1].type === 'table_open') tokens[i + 1].meta = tokens[i].meta
  }
}

export interface PreviewMathBlock {
  from: number
  to: number
  sourceFrom: number
  source: string
}

/** `$$ … $$` math block, single- or multi-line. */
export function mathBlockRule(state: StateBlock, startLine: number, endLine: number, silent: boolean): boolean {
  const indent = state.sCount[startLine]
  if (indent - state.blkIndent >= 4) return false
  const start = state.bMarks[startLine] + state.tShift[startLine]
  const first = state.src.slice(start, state.eMarks[startLine])
  if (!first.startsWith('$$')) return false

  const firstRest = first.slice(2)
  let content = /^((?:\\.|[^\\])*)\$\$[ \t]*$/.exec(firstRest)?.[1]
  let next = startLine + 1
  if (content === undefined) {
    const parts = firstRest.trim() ? [firstRest] : []
    // Silent checks can start on a dedented line that opens math in an outer block.
    const minIndent = Math.min(indent, state.blkIndent)
    for (; next < endLine; next++) {
      if (state.sCount[next] < minIndent && !state.isEmpty(next)) break
      const linePos = state.bMarks[next] + state.tShift[next]
      const lineText = state.src.slice(linePos, state.eMarks[next])
      if (lineText.trim() === '$$') {
        content = parts.join('\n')
        next++
        break
      }
      parts.push(lineText)
    }
    if (content === undefined) return false
  }
  if (silent) return true

  const token = state.push('math_block', 'div', 0)
  token.block = true
  token.content = content
  token.markup = '$$'
  token.map = [startLine, next]
  const preview = (state.env as RenderEnv).previewMath
  if (preview) {
    const { offset, blocks } = preview
    const sourceLine = next > startLine + 2 && !firstRest.trim() ? startLine + 1 : startLine
    const sourceFrom = sourceLine === startLine ? start + 2 : state.bMarks[sourceLine] + state.tShift[sourceLine]
    const from = start + offset
    blocks.set(from, { from, to: state.eMarks[next - 1] + offset, sourceFrom: sourceFrom + offset, source: content })
  }
  state.line = next
  return true
}

/** Use the Reading block rules to locate display math in editor source. */
export function previewMathBlocks(source: string): Map<number, PreviewMathBlock> {
  const blocks = new Map<number, PreviewMathBlock>()
  if (!source.includes('$$')) return blocks
  const frontMatter = findLiveFrontMatter(source)
  const offset = frontMatter ? frontMatter.to + 1 : 0
  md.block.parse(source.slice(offset), md, { previewMath: { offset, blocks } }, [])
  return blocks
}

// ---------------------------------------------------------------------------
// Core rules
// ---------------------------------------------------------------------------

/** GFM task lists: turn a leading `[ ]` / `[x]` in a list item into a checkbox. */
function taskListRule(state: StateCore): void {
  const tokens = state.tokens
  const { mobileLineOffset, editableTasks, strippedBom } = state.env as RenderEnv
  const lines = editableTasks ? state.src.split('\n') : []
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i].type !== 'list_item_open') continue
    if (tokens[i + 1]?.type !== 'paragraph_open') continue
    const inline = tokens[i + 2]
    if (inline?.type !== 'inline') continue
    const m = TASK_ITEM_RE.exec(inline.content)
    if (!m) continue
    tokens[i].attrJoin('class', 'task-list-item')
    const box = new state.Token('task_checkbox', 'input', 0)
    box.meta = { checked: m[1] !== ' ' }
    // Everything after `[x]` (including its leading space) stays as text.
    inline.children = state.md.parseInline(inline.content.slice(3), state.env)[0].children
    if (mobileLineOffset !== undefined || !inline.content.slice(3).trim()) {
      box.meta.label = renderInlineAsText(inline.children ?? []).trim() || 'Task'
    }
    if (mobileLineOffset !== undefined) {
      const line = inline?.map?.[0]
      if (line !== undefined && editableTasks) {
        // The parsed task can sit behind quote/list markers, or on an indented
        // continuation line. Require a literal marker in the corresponding source.
        const source = lines[line] ?? ''
        const prefix = /^[ \t]*(?:(?:>|(?:[-+*]|\d{1,9}[.)])[ \t]+)[ \t]*)*/.exec(source)![0]
        const marker = TASK_ITEM_RE.exec(source.slice(prefix.length) + '\n')
        if (marker?.[1] === m[1]) {
          const sourceLine = line + mobileLineOffset + 1
          const column = prefix.length + (sourceLine === 1 && strippedBom ? 1 : 0)
          box.meta.location = `${sourceLine}:${column}`
        }
      }
    }
    if (inline.children) {
      const open = new state.Token('span_open', 'span', 1)
      open.attrSet('class', 'pn-reading-task-text')
      inline.children.unshift(open)
      inline.children.push(new state.Token('span_close', 'span', -1))
    }
    inline.children?.unshift(box)
  }
}

// `[!note]`, `[!warning]-`, `[!custom-type] Title …`
function calloutRule(state: StateCore): void {
  const tokens = state.tokens
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i].type !== 'blockquote_open') continue
    // Nested blockquotes are handled when the loop reaches their own `_open`.
    if (tokens[i + 1]?.type !== 'paragraph_open') continue
    if (tokens[i + 2]?.type !== 'inline' || tokens[i + 3]?.type !== 'paragraph_close') continue

    const inline = tokens[i + 2] as Token
    const content = inline.content
    const nl = content.indexOf('\n')
    const firstLine = nl === -1 ? content : content.slice(0, nl)
    const header = calloutHeader('>' + firstLine)
    if (!header) continue

    const { type, fold, defaultTitle } = header
    const title = header.title.trim() || defaultTitle
    const tag = fold ? 'details' : 'div'
    const open = tokens[i]
    open.tag = tag
    open.attrSet('class', `callout callout-${type}`)
    open.attrSet('data-callout', type)
    if (fold) open.attrSet('data-callout-fold', fold)
    if (fold === '+') open.attrSet('open', '')
    let depth = 1
    let k = i + 1
    while (k < tokens.length && depth > 0) {
      if (tokens[k].type === 'blockquote_open') depth++
      else if (tokens[k].type === 'blockquote_close') depth--
      k++
    }
    const closeIdx = k - 1
    if (closeIdx > i) tokens[closeIdx].tag = tag

    const titleTag = fold ? 'summary' : 'p'
    const titleOpen = new state.Token('paragraph_open', titleTag, 1)
    titleOpen.attrSet('class', 'callout-title')
    if (fold) titleOpen.attrSet('aria-expanded', String(fold === '+'))
    const titleInline = new state.Token('inline', '', 0)
    titleInline.content = title
    titleInline.children = state.md.parseInline(title, state.env)[0].children
    const titleClose = new state.Token('paragraph_close', titleTag, -1)
    titleClose.block = !!fold
    tokens.splice(i + 1, 0, titleOpen, titleInline, titleClose)

    // The marker line was the first paragraph of the body: replace it with
    // the remaining lines, or drop it entirely.
    const rest = nl === -1 ? '' : content.slice(nl + 1)
    if (rest.trim() === '') {
      tokens.splice(i + 4, 3)
    } else {
      const bodyInline = new state.Token('inline', '', 0)
      bodyInline.content = rest
      bodyInline.children = state.md.parseInline(rest, state.env)[0].children
      tokens[i + 5] = bodyInline
    }
  }
}

// ---------------------------------------------------------------------------
// Renderer rules
// ---------------------------------------------------------------------------

export interface RenderedFootnote {
  number: number
  occurrences: number
  line: number
  tokens: Token[]
}

function footnotesRule(state: StateCore): void {
  const env = state.env as RenderEnv
  const definitions = env.footnoteDefinitions
  if (env.footnoteBody || !definitions?.size) return
  const notes = new Map<string, RenderedFootnote>()
  const numberReferences = (tokens: Token[]) => {
    for (const token of tokens) {
      for (const ref of token.children ?? []) {
        if (ref.type !== 'footnote_ref') continue
        const label = ref.content.slice(2, -1)
        const definition = definitions.get(label)
        if (!definition) continue
        let note = notes.get(label)
        if (!note) {
          note = {
            number: notes.size + 1,
            occurrences: 0,
            line: definition.line,
            tokens: state.md.parse(definition.content, {
              footnoteBody: true,
              references: env.references,
              embeds: env.embeds,
              peernotes: env.peernotes
            } satisfies RenderEnv)
          }
          notes.set(label, note)
        }
        ref.meta = { number: note.number, occurrence: ++note.occurrences }
      }
    }
  }
  numberReferences(state.tokens)
  for (const note of notes.values()) numberReferences(note.tokens)
  if (notes.size) {
    const section = new state.Token('footnotes', 'section', 0)
    section.meta = { notes: [...notes.values()] }
    state.tokens.push(section)
  }
}

interface RenderEnv extends Env {
  footnoteDefinitions?: Map<string, { content: string; line: number }>
  footnoteBody?: boolean
  liveFootnotes?: ReadonlyMap<string, LiveFootnote>
  embeds?: EmbedResolvers
  attachmentImagesOnly?: boolean
  mobileLineOffset?: number
  useAttachmentLinks?: boolean
  wrappedCodeLines?: RenderOptions['wrappedCodeLines']
  /** Set when blocks get `data-pn-line` source-line anchors (mobile, or `lineAnchors`). */
  lineAnchorOffset?: number
  editableTasks?: boolean
  editablePendingImages?: RenderOptions['editablePendingImages']
  pendingImageStatuses?: RenderOptions['pendingImageStatuses']
  strippedBom?: boolean
  liveCell?: boolean
  previewMath?: { offset: number; blocks: Map<number, PreviewMathBlock> }
  peernotes?: { math: boolean; mermaid: boolean; webImages: boolean }
}

function renderFlags(env: Env | undefined): { math: boolean; mermaid: boolean; webImages: boolean } {
  const flags = (env as RenderEnv | undefined)?.peernotes
  return { math: flags?.math ?? true, mermaid: flags?.mermaid ?? true, webImages: flags?.webImages ?? false }
}

// ---------------------------------------------------------------------------
// markdown-it instance
// ---------------------------------------------------------------------------

const md = new MarkdownIt({
  // Raw HTML is escaped (security); GFM tables & strikethrough are part of
  // markdown-it's default preset, linkify makes bare URLs clickable.
  html: false,
  linkify: true,
  breaks: false,
  typographer: false
})

// Inline rules, in priority order, right after backslash escapes so that
// `\$`, `\]`, … keep winning over the syntax below. Fenced code spans
// (backticks) come later in the chain, so `[[`, `$`, `==` inside `` `…` ``
// stay literal.
md.inline.ruler.after('escape', 'peernotes_footnote_ref', footnoteRefRule)
md.inline.ruler.before('peernotes_footnote_ref', 'peernotes_unclosed_bracket', unclosedBracketRule)
md.inline.ruler.after('peernotes_footnote_ref', 'peernotes_embed', embedRule)
md.inline.ruler.after('peernotes_embed', 'peernotes_wikilink', wikilinkRule)
md.inline.ruler.after('peernotes_wikilink', 'peernotes_tag', tagRule)
md.inline.ruler.after('peernotes_tag', 'peernotes_math_inline', mathInlineRule)
md.inline.ruler.after('peernotes_math_inline', 'peernotes_highlight', highlightRule)
md.block.ruler.before('fence', 'peernotes_math_block', mathBlockRule, { alt: ['paragraph', 'blockquote'] })
// Before the reference parser, so `[^1]: …` is not eaten as a link definition.
md.block.ruler.before('reference', 'peernotes_footnote_def', footnoteDefRule, {
  alt: ['paragraph', 'reference', 'blockquote']
})
// Core rules run at the end of the chain, over the finished token stream.
md.core.ruler.push('peernotes_task_lists', taskListRule)
md.core.ruler.push('peernotes_callouts', calloutRule)
md.core.ruler.push('peernotes_footnotes', footnotesRule)
md.block.ruler.before('table', 'peernotes_table_meta', tableMetaRule, { alt: ['paragraph', 'reference', 'blockquote'] })
md.core.ruler.push('peernotes_table_meta', tableMetaCoreRule)
md.core.ruler.push('peernotes_mobile_reading', ({ env, tokens }) => {
  const { mobileLineOffset, lineAnchorOffset } = env as RenderEnv
  if (mobileLineOffset === undefined && lineAnchorOffset === undefined) return
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]
    if (
      lineAnchorOffset !== undefined &&
      token.map &&
      (token.nesting === 1 || token.type === 'fence' || token.type === 'code_block' || token.type === 'math_block') &&
      !token.hidden
    ) {
      token.attrSet('data-pn-line', String(token.map[0] + lineAnchorOffset + 1))
    }
    if (mobileLineOffset === undefined || token.type !== 'paragraph_open' || token.hidden) continue
    const children = tokens[i + 1]?.children
    if (children?.length !== 1 || children[0].type !== 'image' || tokens[i + 2]?.type !== 'paragraph_close') continue
    const image = children[0]
    const alt = image.children?.length ? renderInlineAsText(image.children) : image.content
    token.tag = 'figure'
    const close = tokens[i + 2]
    close.tag = 'figure'
    close.meta = { caption: parseImageAlt(alt).text }
  }
})

md.renderer.rules.footnote_ref = (tokens, idx, _options, env) => {
  const token = tokens[idx]
  const { number, occurrence } = token.meta ?? {}
  const label = token.content.slice(2, -1)
  const live = (env as RenderEnv).liveFootnotes?.get(label)
  if (live?.number) {
    return `<sup><button type="button" contenteditable="false" class="peernotes-footnote-ref" data-pn-live-footnote="${escapeHtml(label)}" aria-label="Go to footnote ${live.number}">${live.number}</button></sup>`
  }
  if (!number) return escapeHtml(token.content)
  return (
    `<sup><a class="pn-footnote-ref" id="pn-fnref-${number}-${occurrence}" href="#pn-fn-${number}" ` +
    `aria-label="Footnote ${number}" aria-describedby="pn-fn-body-${number}">${number}</a></sup>`
  )
}

md.renderer.rules.footnotes = (tokens, idx, options, env, self) => {
  const notes = tokens[idx].meta?.notes as RenderedFootnote[]
  const offset = (env as RenderEnv).lineAnchorOffset
  const items = notes.map(({ number, occurrences, tokens, line }) => {
    const anchor = offset === undefined ? '' : ` data-pn-line="${line + offset + 1}"`
    const back = Array.from(
      { length: occurrences },
      (_, i) =>
        `<a class="pn-footnote-back" href="#pn-fnref-${number}-${i + 1}" aria-label="Back to footnote ${number}, reference ${i + 1}">↩</a>`
    ).join(' ')
    return (
      `<li id="pn-fn-${number}" tabindex="-1"${anchor}>` +
      `<div class="pn-footnote-body" id="pn-fn-body-${number}">${self.render(tokens, options, env)}</div>${back}</li>\n`
    )
  })
  return `<section class="pn-footnotes" aria-label="Footnotes"><ol>\n${items.join('')}</ol></section>\n`
}

md.renderer.rules.paragraph_close = (tokens, idx, options, _env, self) => {
  const caption = tokens[idx].meta?.caption
  if (typeof caption === 'string' && caption) return `<figcaption>${escapeHtml(caption)}</figcaption></figure>\n`
  return self.renderToken(tokens, idx, options)
}

md.renderer.rules.table_meta = () => ''
md.renderer.rules.table_open = (tokens, idx, options, env, self) => {
  const readingPane = (env as RenderEnv).lineAnchorOffset !== undefined
  const wrapper = readingPane
    ? '<div class="pn-table-scroll" tabindex="0" role="region" aria-label="Horizontally scrollable table">'
    : ''
  const meta = tokens[idx].meta as TableMeta | null | undefined
  if (!meta) return wrapper + self.renderToken(tokens, idx, options)
  // Column count: the header row's cells.
  let cols = 0
  for (let i = idx + 1; i < tokens.length && tokens[i].type !== 'tr_close'; i++)
    if (tokens[i].type === 'th_open') cols++
  const widths = Array.from({ length: cols }, (_, c) => meta.widths[c] ?? null)
  const allSized = cols > 0 && widths.every((w) => w !== null)
  const style: string[] = []
  if (allSized) style.push('table-layout:fixed')
  if (meta.full) style.push('width:100%')
  else if (allSized) style.push(`width:${widths.reduce<number>((sum, w) => sum + (w ?? 0), 0)}px`)
  const colgroup = widths.some((w) => w !== null)
    ? '<colgroup>' + widths.map((w) => (w === null ? '<col>' : `<col style="width:${w}px">`)).join('') + '</colgroup>\n'
    : ''
  const cls = meta.full ? ' class="table-full"' : ''
  const attrs = self.renderAttrs(tokens[idx])
  return `${wrapper}<table${attrs}${cls}${style.length ? ` style="${style.join(';')}"` : ''}>\n${colgroup}`
}
md.renderer.rules.table_close = (tokens, idx, options, env, self) => {
  return self.renderToken(tokens, idx, options) + ((env as RenderEnv).lineAnchorOffset !== undefined ? '</div>\n' : '')
}

// Fenced code: mermaid → inert placeholder div (drawn by mermaid-render.ts),
// `math` → display-mode KaTeX, everything else → highlight.js with a
// plaintext fallback for unknown/failed languages.
md.renderer.rules.fence = (tokens, idx, options, env, self) => {
  const token = tokens[idx] as Token
  const flags = renderFlags(env)
  const lang = token.info ? (md.utils.unescapeAll(token.info).trim().split(/\s+/)[0] ?? '') : ''
  const source = token.content
  const anchor = self.renderAttrs(token)
  if (lang === 'mermaid' && flags.mermaid) {
    // Trim the fence's trailing newline so the placeholder holds only the
    // diagram source; mermaid-render.ts draws it.
    return `<div class="mermaid"${anchor}>${escapeHtml(source.replace(/\n$/, ''))}</div>\n`
  }
  if (lang === 'math' && flags.math) {
    return `<div class="math-block"${anchor}>${renderKatex(source, true)}</div>\n`
  }
  let highlighted = ''
  if (lang && hljs.getLanguage(lang)) {
    try {
      highlighted = hljs.highlight(source, { language: lang, ignoreIllegals: true }).value
    } catch {
      highlighted = ''
    }
  }
  const langClass = lang ? ` language-${escapeHtml(lang)}` : ''
  const cls = highlighted ? `hljs${langClass}` : lang ? `language-${escapeHtml(lang)}` : ''
  const attr = cls ? ` class="${cls}"` : ''
  return codeBlock(source, anchor, attr, highlighted || escapeHtml(source), token, env)
}

md.renderer.rules.code_block = (tokens, idx, _options, env, self) => {
  const token = tokens[idx]
  return codeBlock(token.content, self.renderAttrs(token), '', escapeHtml(token.content), token, env)
}

function codeBlock(
  source: string,
  anchor: string,
  attr: string,
  html: string,
  token: Token,
  env: RenderEnv | undefined
): string {
  const mobileOffset = env?.mobileLineOffset
  const line = mobileOffset !== undefined && token.map ? token.map[0] + mobileOffset + 1 : undefined
  const wrapped = line !== undefined && env?.wrappedCodeLines?.has(line) === true
  const copyData = escapeHtml(JSON.stringify(source))
  return (
    `<div class="pn-code-block${wrapped ? ' pn-code-wrapped' : ''}">` +
    `<pre${anchor} tabindex="0"><code${attr}>${html}</code></pre>` +
    (line !== undefined
      ? `<div class="pn-code-toolbar"><button type="button" class="pn-code-wrap" aria-label="Wrap code" data-pn-wrap-code="${line}" aria-pressed="${wrapped}">Wrap</button>`
      : '') +
    `<button type="button" class="pn-code-copy" aria-label="Copy code" data-pn-copy-code="${copyData}">Copy</button>` +
    '<span class="pn-code-copy-status" role="status"></span>' +
    (line !== undefined ? '</div>' : '') +
    '</div>\n'
  )
}

md.renderer.rules.math_inline = (tokens, idx, _options, env) => {
  const token = tokens[idx] as Token
  if ((env as RenderEnv).liveCell) return escapeHtml(token.markup + token.content + token.markup)
  const flags = renderFlags(env)
  if (!flags.math) return `<code class="math-source">${escapeHtml(token.content)}</code>`
  const display = token.meta?.display === true
  const tex = renderKatex(token.content, display)
  const cls = display ? 'math-inline math-display' : 'math-inline'
  return `<span class="${cls}">${tex}</span>`
}

md.renderer.rules.math_block = (tokens, idx, _options, env, self) => {
  const token = tokens[idx] as Token
  const attrs = self.renderAttrs(token)
  if (!renderFlags(env).math)
    return `<pre${attrs}><code class="math-source">${escapeHtml(token.content)}</code></pre>\n`
  return `<div class="math-block"${attrs}>${renderKatex(token.content, true)}</div>\n`
}

export function draftTitle(text: string): string {
  const line = text.match(/\S[^\r\n]*/u)?.[0] ?? ''
  const inline = md.parse(line.replace(/^\[[ xX]\](?:\s+|$)/u, ''), {}).find((token) => token.type === 'inline')
  return [...renderInlineAsText(inline?.children ?? []).trim()].slice(0, 60).join('').trimEnd()
}

/** Flatten inline tokens to plain text, mirroring markdown-it's renderInlineAsText. */
export function renderInlineAsText(tokens: Token[]): string {
  return tokens
    .map((token) => {
      if (token.type === 'text' || token.type === 'code_inline') return token.content
      if (token.children && token.children.length > 0) return renderInlineAsText(token.children)
      return ''
    })
    .join('')
}

md.renderer.rules.image = (tokens, idx, options, env, self) => {
  const token = tokens[idx] as Token
  const src = String(token.attrGet('src') ?? '')
  const alt = token.children && token.children.length > 0 ? renderInlineAsText(token.children) : token.content
  const { attachmentImagesOnly, embeds } = env as RenderEnv
  if (attachmentImagesOnly) {
    const parsed = parseImageAlt(alt)
    const url = isAttachmentUrl(src) ? embeds?.imageUrl?.(src.slice('attachment:'.length)) : null
    if (!url) return escapeHtml(parsed.text)
    const style = parsed.size ? ` style="${imageStyle(parsed.size)}"` : ''
    return `<img src="${escapeHtml(url)}" alt="${escapeHtml(parsed.text)}"${style}>`
  }
  const pending = alt === 'Uploading…' ? /^pending:([\da-f-]+)$/i.exec(src) : null
  if (pending) {
    const id = pending[1]!
    const { editablePendingImages, pendingImageStatuses, mobileLineOffset } = env as RenderEnv
    const status = pendingImageStatuses?.get(id)
    const active = mobileLineOffset !== undefined && status ? ` data-pn-active-upload="${id}"` : ''
    if (status === 'uploading') return `<span class="peernotes-image-uploading"${active}>Adding photo…</span>`
    if (status === 'error' && editablePendingImages) {
      return `<button type="button" class="peernotes-image-upload-error" data-pn-retry-image="${id}"${active}>${escapeHtml(UPLOAD_ERROR_TEXT)}</button>`
    }
    const label =
      status === 'oversized'
        ? UPLOAD_OVERSIZED_TEXT
        : status === 'error'
          ? "Couldn't add image"
          : INTERRUPTED_UPLOAD_TEXT
    if (editablePendingImages) {
      return `<button type="button" class="peernotes-image-upload-error" data-pn-pending-image="${id}"${active}>${escapeHtml(label)} · Remove</button>`
    }
    return `<span class="peernotes-image-upload-error"${active}>${escapeHtml(label)}</span>`
  }
  const parsed = parseImageAlt(alt)
  token.attrSet('alt', parsed.text)
  const style = imageStyle(parsed.size)
  if (style) token.attrSet('style', style)
  else token.attrs = token.attrs?.filter(([name]) => name !== 'style') ?? null
  if (isAttachmentUrl(src)) {
    const hash = src.slice('attachment:'.length)
    return attachmentPlaceholder(hash, parsed.size, parsed.text)
  }
  if (isRemoteImageUrl(src) && !renderFlags(env).webImages) {
    return `<span class="image-blocked peernotes-image-blocked" title="Web images are off (Settings → Privacy)">${escapeHtml(imagePlaceholderText(src))}</span>`
  }
  return `<img${self.renderAttrs(token)}>`
}

md.renderer.rules.embed = (tokens, idx, _options, env) => {
  const token = tokens[idx]
  const target = token.meta?.target
  return typeof target === 'string'
    ? renderEmbed(target, token.content, (env as RenderEnv | undefined)?.embeds ?? {})
    : ''
}

md.renderer.rules.task_checkbox = (tokens, idx, _options, env) => {
  const meta = tokens[idx].meta ?? {}
  const checked = meta.checked === true
  const label = typeof meta.label === 'string' ? ` aria-label="${escapeHtml(meta.label)}"` : ''
  const source = typeof meta.location === 'string' ? ` data-pn-task="${meta.location}"` : ' disabled'
  const input = `<input class="task-list-item-checkbox" type="checkbox"${label}${source}${checked ? ' checked' : ''}>`
  return (env as RenderEnv).mobileLineOffset !== undefined
    ? `<label class="pn-reading-task-target">${input}</label>`
    : input
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

/** First twelve lines of the body or the requested heading section. */
export function markdownPreviewSource(body: string, heading: string): string {
  const { markdown } = splitFrontMatter(body.replace(/^\uFEFF/, ''))
  const lines = markdown.split(/\r\n?|\n/)
  const wanted = heading.trim().toLowerCase()
  let start = 0
  let end = 12
  if (wanted) {
    const tokens = md.parse(markdown, {})
    let level = ''
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i]
      if (token.type !== 'heading_open' || !token.map) continue
      if (level && token.tag <= level) {
        end = Math.min(end, token.map[0])
        break
      }
      if (!level && tokens[i + 1]?.content.trim().toLowerCase() === wanted) {
        level = token.tag
        start = token.map[0]
        end = start + 12
      }
    }
  }
  return lines.slice(start, end).join('\n')
}

/**
 * Render a note body to sanitized reading-view HTML.
 *
 * Pure function: it never touches the DOM, the filesystem or shared state.
 * YAML front matter (leading `--- … ---` block) is parsed out of the body and
 * returned separately; it is not rendered. See the module header for the
 * supported feature set and the security model.
 */
export function renderMarkdown(body: string, options: RenderOptions = {}): RenderMarkdownResult {
  // A leading BOM would break front-matter detection and show up in output.
  const clean = body.charCodeAt(0) === 0xfeff ? body.slice(1) : body
  const { frontMatter, markdown, skippedLines } = splitFrontMatter(clean)
  const env: RenderEnv = {
    embeds: options,
    attachmentImagesOnly: options.attachmentImagesOnly,
    mobileLineOffset: options.mobileReading ? skippedLines : undefined,
    useAttachmentLinks: options.mobileReading,
    lineAnchorOffset: options.mobileReading || options.lineAnchors ? skippedLines : undefined,
    editableTasks: options.mobileReading && options.editableTasks,
    wrappedCodeLines: options.wrappedCodeLines,
    editablePendingImages: options.editablePendingImages,
    pendingImageStatuses: options.pendingImageStatuses,
    strippedBom: clean !== body,
    peernotes: {
      math: options.math !== false,
      mermaid: options.mermaid !== false,
      webImages: options.webImages === true
    }
  }
  let source = markdown
  if (env.peernotes?.mermaid && markdown.includes('mermaid')) {
    // Escape only unfinished openers so the following blocks parse normally.
    const { unclosedMermaidMarks } = parseLiveMarkdown(markdown)
    for (const { from, to } of unclosedMermaidMarks.reverse()) {
      const opener = markdown.slice(from, to).replace(/./g, (marker) => '\\' + marker)
      source = source.slice(0, from) + opener + source.slice(to)
    }
  }
  const html = md.render(source, env)
  return { html, frontMatter }
}

export function parseNoteMarkdown(body: string): Token[] {
  return md.parse(splitFrontMatter(body.replace(/^\uFEFF/, '')).markdown, {})
}

export function previewTaskMarker(source: string): RegExpExecArray | null {
  return TASK_ITEM_RE.exec(source)
}

export type PreviewReferences = Record<string, { href: string; title: string }>

export function addPreviewReference(source: string, references: PreviewReferences): void {
  md.block.parse(source, md, { references }, [])
}

type PreviewInlineKind = 'WikiLink' | 'Embed' | 'Tag' | 'Highlight' | 'FootnoteReference'

export function previewInlineEnd(kind: PreviewInlineKind, src: string, pos: number): number {
  // In silent mode these rules only inspect the source and advance pos.
  const state = { src, pos, posMax: src.length } as StateInline
  const rule = {
    WikiLink: wikilinkRule,
    Embed: embedRule,
    Tag: tagRule,
    Highlight: highlightRule,
    FootnoteReference: footnoteRefRule
  }[kind]
  return rule(state, true) ? state.pos : -1
}

export function decodeMarkdownText(source: string): string {
  return md.utils.unescapeAll(source)
}

const WEB_URL_START = /https?:\/\//iy

export function previewBareLinkEnd(source: string, from: number): number {
  WEB_URL_START.lastIndex = from
  if (!WEB_URL_START.test(source) || (from > 0 && /[\w@]/.test(source[from - 1]))) return -1
  const match = md.linkify.matchAtStart(source.slice(from))
  return match ? from + match.lastIndex : -1
}

export function previewLink(source: string, references?: PreviewReferences): string | null {
  const tokens = md.parseInline(source, { references })[0].children
  if (tokens?.[0]?.type !== 'link_open' || tokens.at(-1)?.type !== 'link_close') return null
  const href = tokens[0].attrGet('href')
  return typeof href === 'string' ? href : null
}

export function previewImage(source: string, references?: PreviewReferences, includeSource = false) {
  const tokens = md.parseInline(source, { references })[0].children
  const image = tokens?.[0]
  if (tokens?.length !== 1 || image?.type !== 'image') return null
  const url = image.attrGet('src')
  return typeof url === 'string'
    ? {
        url,
        alt: image.children?.length ? renderInlineAsText(image.children) : image.content,
        ...(includeSource && {
          title: image.attrGet('title'),
          label: source.slice(2, md.helpers.parseLinkLabel(new md.inline.State(source, md, {}, []), 1, false))
        })
      }
    : null
}

export function previewAttachmentLabel(source: string, references: PreviewReferences): string {
  return renderInlineAsText(md.parseInline(source, { references })[0].children ?? [])
}

md.renderer.rules.wikilink_open = (tokens, idx, options, env, self) =>
  (env as RenderEnv).liveCell ? '<span class="peernotes-wikilink">' : self.renderToken(tokens, idx, options)
md.renderer.rules.wikilink_close = (tokens, idx, options, env, self) =>
  (env as RenderEnv).liveCell ? '</span>' : self.renderToken(tokens, idx, options)
md.renderer.rules.link_open = (tokens, idx, options, env, self) => {
  const href = tokens[idx].attrGet('href')
  if (!(env as RenderEnv).useAttachmentLinks && typeof href === 'string' && isAttachmentUrl(href)) {
    // Markdown links cannot nest, so the next closing link belongs to this one.
    for (let i = idx + 1; i < tokens.length; i++) {
      if (tokens[i].type !== 'link_close') continue
      tokens[i].tag = 'button'
      return attachmentCardOpen(href.slice('attachment:'.length))
    }
  }
  if ((env as RenderEnv).liveCell) tokens[idx].attrSet('rel', 'noopener noreferrer')
  return self.renderToken(tokens, idx, options)
}

export interface LiveFootnote {
  from: number
  number: number
}

export function renderPreviewCell(
  source: string,
  webImages: boolean,
  references?: PreviewReferences,
  liveFootnotes?: ReadonlyMap<string, LiveFootnote>,
  embeds?: EmbedResolvers,
  useAttachmentLinks = false
): string {
  const env: RenderEnv = {
    liveCell: true,
    useAttachmentLinks,
    references,
    liveFootnotes,
    embeds,
    peernotes: { math: false, mermaid: false, webImages }
  }
  return md.renderInline(source, env)
}
