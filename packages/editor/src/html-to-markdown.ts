const blockTags = new Set([
  'ADDRESS',
  'ARTICLE',
  'ASIDE',
  'DIV',
  'FIGCAPTION',
  'FIGURE',
  'FOOTER',
  'HEADER',
  'MAIN',
  'NAV',
  'P',
  'SECTION'
])
const omittedTags = new Set(['HEAD', 'SCRIPT', 'STYLE', 'TEMPLATE', 'TITLE', 'INPUT', 'O:P', 'XML'])
const hardBreak = '  \n'

export function markdownDestination(url: string): string {
  const escaped = url.replace(/\\/g, '\\\\').replace(/</g, '%3C').replace(/>/g, '%3E')
  let depth = 0
  for (const char of url) {
    if (char === '(') depth++
    if (char === ')' && --depth < 0) return `<${escaped}>`
  }
  return depth || /\s/.test(url) ? `<${escaped}>` : escaped
}

export function escapeLinkLabel(text: string): string {
  // A blank line would end the Markdown paragraph before the link label closes.
  return text.replace(/[\\[\]]/g, '\\$&').replace(/\r\n?|\n/g, '&#10;')
}

function escapeText(text: string): string {
  return text
    .replace(/[\\`*_[\]~<>$]|&(?=#?\w+;)/g, '\\$&')
    .replace(/^( *)(?=#{1,6}(?: |$)|-(?:[- ]|$)|\+(?: |$))/, '$1\\')
    .replace(/^( *\d{1,9})([.)])(?= |$)/, '$1\\$2')
}

function collapseWhitespace(text: string): string {
  return text.replace(/\s+/g, ' ')
}

function wrap(text: string, marker: string): string {
  const content = text.trim()
  if (!content) return text ? ' ' : ''
  const before = /^\s/.test(text) ? ' ' : ''
  const after = /\s$/.test(text) ? ' ' : ''
  return `${before}${marker}${content}${marker}${after}`
}

function backticks(text: string, minimum: number): string {
  let length = minimum
  for (const [run] of text.matchAll(/`+/g)) length = Math.max(length, run.length + 1)
  return '`'.repeat(length)
}

function codeText(node: Node): string {
  if (node.nodeType === 3) return node.nodeValue ?? ''
  if (node.nodeType !== 1) return ''
  const element = node as Element
  if (omittedTags.has(element.tagName)) return ''
  if (element.tagName === 'BR') return '\n'
  return Array.from(node.childNodes, codeText).join('')
}

function inlineCode(text: string): string {
  const content = text.replace(/\n/g, ' ')
  if (!content.trim()) return content ? ' ' : ''
  const marker = backticks(content, 1)
  const pad = /^`|`$|^ .* $/.test(content) ? ' ' : ''
  return `${marker}${pad}${content}${pad}${marker}`
}

function isList(node: Node): boolean {
  return node.nodeName === 'OL' || node.nodeName === 'UL'
}

function findCheckbox(node: Node): Element | undefined {
  for (const child of Array.from(node.childNodes)) {
    if (child.nodeType !== 1 || isList(child)) continue
    const element = child as Element
    if (element.tagName === 'INPUT' && element.getAttribute('type')?.toLowerCase() === 'checkbox') return element
    const nested = findCheckbox(child)
    if (nested) return nested
  }
}

function renderList(list: Element): string {
  const ordered = list.tagName === 'OL'
  const start = Number.parseInt(list.getAttribute('start') ?? '1', 10)
  return Array.from(list.children)
    .filter((item) => item.tagName === 'LI')
    .map((item, index) => {
      const marker = ordered ? `${(Number.isNaN(start) ? 1 : start) + index}. ` : '- '
      const checkbox = findCheckbox(item)
      const task = checkbox ? (checkbox.getAttribute('checked') === null ? '[ ] ' : '[x] ') : ''
      const [first, ...lines] = renderChildren(item.childNodes, true).trim().split('\n')
      const indent = ' '.repeat(marker.length)
      return [`${marker}${task}${first}`.trimEnd(), ...lines.map((line) => (line ? indent + line : ''))].join('\n')
    })
    .join('\n')
}

function renderTable(table: Element): string {
  const rows = Array.from(table.children).flatMap((group) => {
    if (group.tagName === 'TR') return [group]
    return ['THEAD', 'TBODY', 'TFOOT'].includes(group.tagName)
      ? Array.from(group.children).filter((row) => row.tagName === 'TR')
      : []
  })
  const occupiedUntil: number[] = []
  const grid = rows.map((row, rowIndex) => {
    const values: string[] = []
    let column = 0
    for (const cell of Array.from(row.children)) {
      if (cell.tagName !== 'TD' && cell.tagName !== 'TH') continue
      while ((occupiedUntil[column] ?? 0) > rowIndex) column++
      const width = Math.min(1000, Math.max(1, Number.parseInt(cell.getAttribute('colspan') ?? '1', 10) || 1))
      const height = Number.parseInt(cell.getAttribute('rowspan') ?? '1', 10)
      values[column] = renderChildren(cell.childNodes)
        .trim()
        .replace(/ *(?:\n+ *)/g, ' ')
        .replace(/\|/g, '\\|')
      for (let offset = 0; offset < width; offset++) {
        occupiedUntil[column + offset] = height === 0 ? rows.length : rowIndex + Math.max(1, height || 1)
      }
      column += width
    }
    return values
  })
  const width = occupiedUntil.length
  if (!width || !grid.some((row) => row.some(Boolean))) return ''
  const rowText = (row: string[]) =>
    `| ${Array.from({ length: width }, (_, column) => row[column] ?? '').join(' | ')} |`
  return [rowText(grid[0] ?? []), rowText(Array<string>(width).fill('---')), ...grid.slice(1).map(rowText)].join('\n')
}

type Markdown = string | { block: string }

function renderChildren(nodes: NodeListOf<ChildNode>, tightList = false): string {
  let output = ''
  let inline = ''
  const append = (part: string, gap = '\n\n') => {
    if (part) output += (output ? gap : '') + part
  }
  for (const child of Array.from(nodes)) {
    const part = render(child)
    if (typeof part !== 'string') {
      if (!part.block) continue
      append(inline.trim())
      inline = ''
      append(part.block, tightList && isList(child) ? '\n' : '\n\n')
    } else if (part === hardBreak) {
      inline = inline.replace(/ +$/, '') + part
    } else {
      inline += /[ \n]$/.test(inline) ? part.replace(/^ /, '') : part
    }
  }
  if (!output) return inline
  append(inline.trim())
  return output
}

function render(node: Node): Markdown {
  if (node.nodeType === 3) return escapeText(collapseWhitespace(node.nodeValue ?? ''))
  if (node.nodeType !== 1) return ''
  const element = node as Element
  const tag = element.tagName
  if (omittedTags.has(tag)) return ''
  const style = element.getAttribute('style') ?? ''
  if (/mso-list\s*:\s*ignore\b/i.test(style)) return ''
  if (tag === 'BR') return hardBreak
  if (tag === 'HR') return { block: '---' }
  if (tag === 'UL' || tag === 'OL') return { block: renderList(element) }
  if (tag === 'TABLE') return { block: renderTable(element) }
  if (tag === 'CODE') return inlineCode(codeText(element))
  if (tag === 'PRE') {
    const code = Array.from(element.children).find((child) => child.tagName === 'CODE')
    const languageClass = /(?:^|\s)language-([\w+.-]+)/i
    const language =
      languageClass.exec(code?.getAttribute('class') ?? '')?.[1] ??
      languageClass.exec(element.getAttribute('class') ?? '')?.[1] ??
      ''
    const text = codeText(element)
    const fence = backticks(text, 3)
    return { block: text ? `${fence}${language}\n${text}${text.endsWith('\n') ? '' : '\n'}${fence}` : '' }
  }
  if (tag === 'IMG') {
    const src = element.getAttribute('src')?.trim() ?? ''
    const alt = escapeLinkLabel(collapseWhitespace(element.getAttribute('alt') ?? '').trim())
    return /^(?:https?:)?\/\/\S/i.test(src) && !/[\r\n]/.test(src) ? `![${alt}](${markdownDestination(src)})` : ''
  }

  let content = renderChildren(element.childNodes)
  if (!content.trim()) return content ? ' ' : ''
  if (tag === 'A') {
    const href = element.getAttribute('href')?.trim() ?? ''
    const scheme = /^[a-z][a-z\d+.-]*:/i.exec(href)?.[0]
    if (!href || /[\r\n\t]/.test(href) || (scheme && !/^(?:https?|mailto|tel):$/i.test(scheme))) return content
    return content.replace(/\S(?:[\s\S]*\S)?/, (label) => `[${label}](${markdownDestination(href)})`)
  }
  if (tag === 'BLOCKQUOTE') {
    return {
      block: content
        .trim()
        .split('\n')
        .map((line) => (line ? `> ${line}` : '>'))
        .join('\n')
    }
  }
  if (/^H[1-6]$/.test(tag))
    return { block: `${'#'.repeat(Number(tag[1]))} ${content.trim().replace(/\s*\n+\s*/g, ' ')}` }
  if (tag === 'B' && /^docs-internal-guid/.test(element.getAttribute('id') ?? '')) return content
  if (
    tag === 'S' ||
    tag === 'STRIKE' ||
    tag === 'DEL' ||
    /(?:^|;)\s*text-decoration(?:-line)?\s*:[^;]*\bline-through\b/i.test(style)
  ) {
    content = wrap(content, '~~')
  }
  if (tag === 'I' || tag === 'EM' || /(?:^|;)\s*font-style\s*:\s*(?:italic|oblique)\b/i.test(style))
    content = wrap(content, '*')
  if (tag === 'B' || tag === 'STRONG' || /(?:^|;)\s*font-weight\s*:\s*(?:bold|[6-9]00)\b/i.test(style))
    content = wrap(content, '**')
  return blockTags.has(tag) ? { block: content.trim() } : content
}

export function htmlToMarkdown(html: string, doc: Document): string {
  // The template is inert, so clipboard content stays out of the live DOM.
  const template = doc.createElement('template')
  template.innerHTML = html
  return renderChildren(template.content.childNodes).trim()
}
