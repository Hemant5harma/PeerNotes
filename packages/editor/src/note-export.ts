// Export one note as Markdown, plain text or a printable document.
import type { SyntaxNode } from '@lezer/common'
import type { Token } from 'markdown-it'
import {
  embedTarget,
  parseNoteMarkdown,
  previewAttachmentLabel,
  previewMathBlocks,
  previewImage,
  previewLink,
  renderInlineAsText,
  renderMarkdown,
  resolveEmbedAttachment,
  splitWikilinkTarget,
  type EmbedAttachment,
  type EmbedResolvers,
  type RenderedFootnote
} from './markdown.ts'
import { isAttachmentUrl } from './live-preview-plan.ts'
import { nodeSource, parseLiveMarkdown } from './live-preview-scan.ts'
import { isRemoteImageUrl } from './live-preview-blocks.ts'
import { parseImageAlt } from './image-size.ts'
import { renderDiagram } from './mermaid-render.ts'
import { unescapeWikilinkPart } from '../../shared/src/note-info.ts'

export type NoteExportFormat = 'pdf' | 'md' | 'txt'

export interface NoteExportInput {
  name: string
  body: string
  attachments: EmbedAttachment[]
  /** Titles of notes in the space, used to label `![[Note]]` embeds. */
  noteTitles?: string[]
  /** `data:` URL of an attachment, or null when its bytes are not on this device. */
  loadAttachment: (hash: string) => Promise<string | null>
  webImages?: boolean
}

export interface NoteExportResult {
  /** `.md` / `.txt` file content, or for `pdf` the `<article class="pn-print-doc">…</article>` HTML. */
  content: string
  /** Number of images that could not be included because their bytes are not on this device. */
  missing: number
}

const PRINT_WIDTH = 650
const IMAGE_DATA = /^data:image\/[\w.+-]+;base64,[a-z\d+/]+={0,2}$/i

function escapeMarkdownText(text: string, inTable: boolean): string {
  const escaped = text.replace(/[\\[\]<>*_`~&$]/g, '\\$&')
  return inTable ? escaped.replace(/\|/g, '\\|') : escaped
}

function inTable(node: SyntaxNode): boolean {
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (parent.name === 'TableCell') return true
  }
  return node.getChild('TableAttachment') !== null
}

async function markdownExport(
  body: string,
  embeds: EmbedResolvers,
  load: (hash: string) => Promise<string | null>
): Promise<string> {
  const bom = body.startsWith('\uFEFF') ? '\uFEFF' : ''
  const original = body.slice(bom.length)
  const source = original.replace(/\r\n?/g, '\n')
  const crlfs = Array.from(original.matchAll(/\r\n/g), ({ index }, count) => index - count)
  const { tree, references } = parseLiveMarkdown(source, [], [], true)
  const unclosedMath = source.includes('$$')
    ? Array.from(previewMathBlocks(source + '\n$$').values()).find((block) => block.to > source.length)
    : undefined
  const read = (from: number, to: number) => source.slice(from, to)
  const usedLabels = new Set(Array.from(source.matchAll(/\[\s*(pn-image-\d+)\s*\]/gi), (m) => m[1].toLowerCase()))
  const eol = original.match(/\r\n|\n|\r/)?.[0] ?? '\n'
  const changes: { from: number; to: number; replacement: Promise<string> }[] = []
  const images = new Map<string, { label: string; title: string | null; url: Promise<string | null> }>()
  let nextLabel = 0

  tree.iterate({
    enter(ref) {
      if (unclosedMath && ref.from >= unclosedMath.from) return false
      if (ref.name !== 'Embed' && ref.name !== 'Image' && ref.name !== 'Link' && ref.name !== 'Autolink') return
      // An escaped bang leaves a link token behind in CommonMark.
      if (ref.name === 'Link' && source[ref.from - 1] === '!') {
        let bang = ref.from - 1
        while (source[bang - 1] === '\\') bang--
        if ((ref.from - 1 - bang) % 2) return false
      }
      const table = inTable(ref.node)
      const original = nodeSource(ref.node, read)
      const raw = table ? original.replace(/\\\|/g, '|') : original
      let hash: string | undefined
      let label: string | undefined
      let fallback = ''
      let title: string | null = null
      if (ref.name === 'Embed') {
        const file = resolveEmbedAttachment(embedTarget(raw), embeds)
        if (!file) return false
        fallback = file.name
        if (file.mime.startsWith('image/')) {
          hash = file.hash
          label = escapeMarkdownText(unescapeWikilinkPart(raw.slice(3, -2)), false)
        }
      } else if (ref.name === 'Image') {
        const image = previewImage(raw, references, true)
        if (!image) return false
        if (!image.url.startsWith('pending:')) {
          if (!isAttachmentUrl(image.url)) return false
          hash = image.url.slice('attachment:'.length)
          label = image.label
          fallback = image.alt
          title = typeof image.title === 'string' ? image.title : null
        }
      } else {
        const url = previewLink(raw, references)
        if (!url) return
        if (!url.startsWith('pending:')) {
          if (!isAttachmentUrl(url)) return
          fallback = previewAttachmentLabel(raw, references)
        }
      }

      let replacement = Promise.resolve(escapeMarkdownText(fallback, table))
      if (hash && label !== undefined) {
        hash = hash.toLowerCase()
        let image = images.get(hash)
        if (!image) {
          let reference: string
          do reference = 'pn-image-' + ++nextLabel
          while (usedLabels.has(reference))
          image = { label: reference, title, url: load(hash) }
          images.set(hash, image)
        } else {
          image.title ??= title
        }
        // Table parsing consumes a backslash before each literal cell pipe.
        const alt = (table ? label.replace(/\|/g, '\\|') : label).replace(/\n/g, ' ')
        const reference = '![' + alt + '][' + image.label + ']'
        replacement = image.url.then((url) => (url ? reference : escapeMarkdownText(fallback, table)))
      }
      changes.push({ from: ref.from, to: ref.to, replacement })
      return false
    }
  })

  if (!changes.length) return body
  let removed = 0
  const originalPosition = (position: number) => {
    while (crlfs[removed] < position) removed++
    return position + removed
  }
  let content = bom
  let from = 0
  for (const change of changes) {
    content += original.slice(from, originalPosition(change.from)) + (await change.replacement)
    from = originalPosition(change.to)
  }
  content += original.slice(from)
  const definitions: string[] = []
  for (const { label, title, url } of images.values()) {
    const data = await url
    if (!data) continue
    const suffix = title ? ' "' + title.replace(/[\\"]/g, '\\$&').replace(/&/g, '&amp;').replace(/\n/g, eol) + '"' : ''
    definitions.push('[' + label + ']: ' + data + suffix)
  }
  if (definitions.length) {
    const last = tree.topNode.lastChild
    if (unclosedMath) {
      content += eol + '$$'
    } else if (last?.name === 'FencedCode' && last.getChildren('CodeMark').length === 1) {
      const mark = last.getChild('CodeMark')!
      content += eol + read(mark.from, mark.to)
    }
    const trailing =
      content
        .slice(-4)
        .match(/[\r\n]+$/)?.[0]
        .replace(/\r\n/g, '\n').length ?? 0
    content += eol.repeat(Math.max(0, 2 - trailing)) + definitions.join(eol) + eol
  }
  return content
}

function plainInline(tokens: Token[], embeds: EmbedResolvers, showUrls = true): string {
  let text = ''
  let link: { url: string; start: number } | undefined
  for (const token of tokens) {
    switch (token.type) {
      case 'text':
      case 'text_special':
      case 'code_inline':
      case 'math_inline':
        text += token.content
        break
      case 'softbreak':
      case 'hardbreak':
        text += '\n'
        break
      case 'task_checkbox':
        text += token.meta?.checked ? '[x]' : '[ ]'
        break
      case 'image': {
        if (String(token.attrGet('src') ?? '').startsWith('pending:')) break
        const alt = parseImageAlt(renderInlineAsText(token.children ?? []) || token.content).text
        text += '[Image' + (alt ? ': ' + alt : '') + ']'
        break
      }
      case 'embed': {
        const target = String(token.meta?.target ?? '')
        const file = resolveEmbedAttachment(target, embeds)
        const { page, heading } = splitWikilinkTarget(target)
        const title = embeds.resolveNoteTitle?.(page)
        if (file) text += file.mime.startsWith('image/') ? '[Image: ' + file.name + ']' : file.name
        else text += title && heading ? title + ' › ' + heading : title || token.content || unescapeWikilinkPart(target)
        break
      }
      case 'link_open': {
        const url = String(token.attrGet('href') ?? '')
        link = { url, start: text.length }
        break
      }
      case 'link_close': {
        if (link) {
          const { url, start } = link
          const label = text.slice(start)
          if (url.startsWith('pending:')) text = text.slice(0, start)
          else if (showUrls && url && !isAttachmentUrl(url) && label !== url) text += label ? ' (' + url + ')' : url
        }
        link = undefined
        break
      }
      case 'footnote_ref':
        text += token.meta?.number ? '[' + token.meta.number + ']' : token.content
        break
    }
  }
  return text
}

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
const wide =
  /[\p{Emoji_Presentation}\p{Regional_Indicator}\u1100-\u115f\u2329\u232a\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe10-\ufe19\ufe30-\ufe6f\uff01-\uff60\uffe0-\uffe6\u{16fe0}-\u{18dff}\u{1b000}-\u{1b2ff}\u{20000}-\u{3fffd}\ufe0f\u20e3]/u

function displayWidth(text: string): number {
  let width = 0
  for (const { segment } of graphemes.segment(text)) {
    if (wide.test(segment)) width += 2
    else if (/[^\p{Mark}\p{Control}\p{Format}]/u.test(segment)) width++
  }
  return width
}

function prefixLines(text: string, first: string, continuation: string): string {
  return text
    .split('\n')
    .map((line, index) => (index === 0 ? first + line : line ? continuation + line : continuation.trimEnd()))
    .join('\n')
}

function plainBlocks(tokens: Token[], embeds: EmbedResolvers): string {
  let position = 0

  function table(): string {
    const alignments: string[] = []
    const widths: number[] = []
    const rows: { text: string; width: number }[][] = []
    let row: (typeof rows)[number] = []
    while (position < tokens.length) {
      const token = tokens[position++]
      if (token.type === 'table_close') break
      if (token.type === 'tr_open') row = []
      if (token.type === 'tr_close') rows.push(row)
      if (token.type !== 'th_open' && token.type !== 'td_open') continue
      const column = row.length
      const text = plainInline(tokens[position++].children ?? [], embeds).replace(/\n/g, ' ')
      const width = displayWidth(text)
      widths[column] = Math.max(widths[column] ?? 3, width)
      if (token.type === 'th_open') alignments[column] = String(token.attrGet('style') ?? '').split(':')[1] ?? 'left'
      row.push({ text, width })
    }
    const lines = rows.map((cells) =>
      cells
        .map(({ text, width }, column) => {
          const gap = widths[column] - width
          const left = alignments[column] === 'right' ? gap : alignments[column] === 'center' ? Math.floor(gap / 2) : 0
          return ' '.repeat(left) + text + ' '.repeat(gap - left)
        })
        .join('  ')
        .trimEnd()
    )
    lines.splice(1, 0, widths.map((width) => '-'.repeat(width)).join('  '))
    return lines.join('\n')
  }

  function blocks(end?: string): string {
    let result = ''
    let previousTight = false
    while (position < tokens.length) {
      const token = tokens[position++]
      if (token.type === end) break
      let block = ''
      let tight = false
      switch (token.type) {
        case 'heading_open':
        case 'paragraph_open':
          block = plainInline(tokens[position++].children ?? [], embeds)
          position++
          tight = token.hidden || token.attrGet('class') === 'callout-title'
          break
        case 'ordered_list_open':
        case 'bullet_list_open': {
          const ordered = token.type === 'ordered_list_open'
          let number = Number(token.attrGet('start') ?? 1)
          const items: string[] = []
          while (tokens[position]?.type === 'list_item_open') {
            position++
            const item = blocks('list_item_close')
            const task = /^\[[ x]\](?: |$)/.exec(item)?.[0]
            const marker = ordered ? number++ + '. ' : task ? '' : '• '
            items.push(prefixLines(item, marker, ' '.repeat(marker.length + (task?.length ?? 0))))
          }
          position++
          block = items.join('\n')
          break
        }
        case 'blockquote_open':
          block = prefixLines(blocks('blockquote_close'), '> ', '> ')
          break
        case 'table_open':
          block = table()
          break
        case 'fence':
        case 'code_block':
          block = token.content
            .replace(/\n$/, '')
            .split('\n')
            .map((line) => '    ' + line)
            .join('\n')
          break
        case 'math_block':
          block = token.content
          break
        case 'hr':
          block = '--------'
          break
        case 'footnotes':
          block = (token.meta?.notes as RenderedFootnote[])
            .map(({ number, tokens }) => {
              const marker = '[' + number + '] '
              return prefixLines(plainBlocks(tokens, embeds), marker, ' '.repeat(marker.length))
            })
            .join('\n')
          break
      }
      if (!block) continue
      if (result) result += tight || previousTight ? '\n' : '\n\n'
      result += block
      previousTight = tight
    }
    return result
  }

  return blocks()
}

function textExport(input: NoteExportInput, embeds: EmbedResolvers): string {
  const tokens = parseNoteMarkdown(input.body.replace(/\r\n?/g, '\n'))
  const title = input.name.replace(/\r\n?/g, '\n').trim()
  const firstHeading = tokens[0]?.type === 'heading_open'
  const repeatsTitle = firstHeading && plainInline(tokens[1]?.children ?? [], embeds, false).trim() === title
  return [repeatsTitle ? '' : title, plainBlocks(tokens, embeds)].filter(Boolean).join('\n\n').replace(/\n*$/, '\n')
}

function asSpan(element: Element): void {
  const span = document.createElement('span')
  span.className = element.getAttribute('class') ?? ''
  span.append(...Array.from(element.childNodes))
  element.replaceWith(span)
}

async function printExport(
  input: NoteExportInput,
  embeds: EmbedResolvers,
  load: (hash: string) => Promise<string | null>
): Promise<string> {
  const template = document.createElement('template')
  template.innerHTML = renderMarkdown(input.body.replace(/\r\n?/g, '\n'), {
    ...embeds,
    webImages: input.webImages
  }).html
  const content = template.content
  const first = content.firstElementChild
  if (input.name && !(first?.localName === 'h1' && first.textContent?.trim() === input.name.trim())) {
    const heading = document.createElement('h1')
    heading.textContent = input.name
    content.prepend(heading)
  }

  const diagrams = Array.from(content.querySelectorAll('.mermaid'), async (node) => {
    const source = node.textContent ?? ''
    const result = await renderDiagram(source, 'default', PRINT_WIDTH)
    if (result && 'svg' in result) {
      const graphic = document.createElement('template')
      graphic.innerHTML = result.svg
      const svg = graphic.content.querySelector('svg')
      if (svg) {
        node.replaceChildren(svg)
        node.className = 'pn-print-diagram'
        return
      }
    }
    const pre = document.createElement('pre')
    const code = document.createElement('code')
    code.textContent = source
    pre.append(code)
    node.replaceWith(pre)
  })

  const attachments = Array.from(
    content.querySelectorAll<HTMLElement>('.peernotes-attachment-placeholder'),
    async (node) => {
      const { peernotesAttachment, pnImageAlt, pnEmbedImage } = node.dataset
      const alt = pnImageAlt ?? pnEmbedImage ?? ''
      const url = peernotesAttachment ? await load(peernotesAttachment.toLowerCase()) : null
      if (!url) {
        const fallback = document.createElement('span')
        fallback.textContent = alt ? '[Image unavailable: ' + alt + ']' : '[Image unavailable]'
        node.replaceWith(fallback)
        return
      }
      const img = document.createElement('img')
      img.src = url
      img.alt = alt
      const style = node.getAttribute('style')
      if (style) img.setAttribute('style', style)
      node.replaceWith(img)
    }
  )
  await Promise.all([...diagrams, ...attachments])

  for (const node of content.querySelectorAll(
    'script, foreignObject, iframe, object, embed, animate, animateMotion, animateTransform, set, colgroup, .pn-code-toolbar, .pn-code-copy, .pn-code-copy-status, .pn-embed-action, .pn-footnote-back, .peernotes-image-upload-error, .peernotes-image-uploading'
  )) {
    node.remove()
  }
  for (const node of content.querySelectorAll('.image-blocked')) node.removeAttribute('title')
  for (const node of content.querySelectorAll('details')) node.setAttribute('open', '')
  for (const node of content.querySelectorAll('button, a.wikilink, a.tag')) asSpan(node)
  for (const anchor of content.querySelectorAll('a')) {
    const href = anchor.getAttribute('href') ?? ''
    const svg = anchor.namespaceURI === 'http://www.w3.org/2000/svg'
    if (!svg && !/^https?:\/\//i.test(href) && !/^#pn-fn(?:ref)?-\d+(?:-\d+)?$/.test(href)) asSpan(anchor)
  }
  for (const img of content.querySelectorAll('img')) {
    const url = img.getAttribute('src') ?? ''
    if (IMAGE_DATA.test(url) || (input.webImages && isRemoteImageUrl(url))) continue
    const alt = img.getAttribute('alt')
    img.replaceWith(url.startsWith('pending:') || !alt ? '' : '[Image: ' + alt + ']')
  }
  for (const node of content.querySelectorAll('*')) {
    for (const name of node.getAttributeNames()) {
      if (/^(?:on|data-)|^(?:tabindex|contenteditable|aria-expanded|aria-pressed|loading)$/i.test(name)) {
        node.removeAttribute(name)
      }
      if (node.namespaceURI === 'http://www.w3.org/2000/svg' && /^(?:xlink:)?href$/i.test(name)) {
        if (!node.getAttribute(name)?.startsWith('#')) node.removeAttribute(name)
      }
    }
  }
  for (const node of content.querySelectorAll('pre, .callout')) {
    const lines = (node.textContent ?? '').split('\n')
    if (lines.length <= 14 && lines.every((line) => line.length <= 100)) node.classList.add('pn-print-keep')
  }
  const article = document.createElement('article')
  article.className = 'pn-print-doc'
  article.append(content)
  content.append(article)
  return template.innerHTML
}

export async function exportNoteAs(format: NoteExportFormat, input: NoteExportInput): Promise<NoteExportResult> {
  const files = new Map(input.attachments.filter((file) => !file.deleted).map((file) => [file.name, file]))
  const titles = new Map(input.noteTitles?.map((title) => [title.trim().toLowerCase(), title]))
  const embeds: EmbedResolvers = {
    resolveAttachmentName: (name) => files.get(name),
    resolveNoteTitle: (name) => titles.get(name.trim().toLowerCase())
  }
  if (format === 'txt') return { content: textExport(input, embeds), missing: 0 }

  let missing = 0
  const loads = new Map<string, Promise<string | null>>()
  const load = (hash: string): Promise<string | null> => {
    let promise = loads.get(hash)
    if (!promise) {
      promise = Promise.resolve()
        .then(() => input.loadAttachment(hash))
        .then(
          (url) => (url && IMAGE_DATA.test(url) ? url : null),
          () => null
        )
        .then((url) => {
          if (!url) missing++
          return url
        })
      loads.set(hash, promise)
    }
    return promise
  }
  const content =
    format === 'md' ? await markdownExport(input.body, embeds, load) : await printExport(input, embeds, load)
  return { content, missing }
}
