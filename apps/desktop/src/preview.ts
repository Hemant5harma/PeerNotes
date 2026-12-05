// Note-list preview text: the first text of the body with
// Markdown stripped, never repeating the title.

/** Strip common Markdown syntax from one line of text. */
export function stripMarkdownLine(line: string): string {
  return line
    .replace(/^\s{0,3}(?:#{1,6}\s+|>\s?|[-*+]\s+\[[ xX]\]\s+|[-*+]\s+|\d+[.)]\s+)/, '')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_m, target: string, alias?: string) => alias ?? target)
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__|~~|==|`)/g, '')
    .replace(/(^|[\s(])[*_]+|[*_]+(?=$|[\s).,;:!?])/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
}

const LINE_CAP = 2000

/**
 * First non-empty text of `body` as a short preview. Lines equal to the title
 * (the usual "# Title" first line) are skipped, as are rules, fences and
 * front matter. Returns '' when the note has no text.
 */
export function notePreview(body: string, title: string, maxChars = 160): string {
  // The link regexes are quadratic on an unclosed "[[" run and notes can come from
  // other members, so only the start of each line is stripped (the preview is short).
  const strip = (line: string) => {
    // Keep up to four leading whitespace characters for block-marker detection.
    const start = Math.max(0, line.length - line.trimStart().length - 4)
    return stripMarkdownLine(line.slice(start, start + LINE_CAP))
  }
  const wanted = title.trim().toLowerCase()
  let inFence = false
  let inFront = false
  const lines = body.split(/\r?\n/)
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]
    if (i === 0 && raw.trim() === '---') {
      inFront = true
      continue
    }
    if (inFront) {
      if (raw.trim() === '---') inFront = false
      continue
    }
    if (/^\s*(```|~~~)/.test(raw)) {
      inFence = !inFence
      continue
    }
    if (inFence || /^\s*([-*_])(\s*\1){2,}\s*$/.test(raw)) continue
    const text = strip(raw)
    if (!text || text.toLowerCase() === wanted) continue
    const out: string[] = [text]
    let len = text.length
    for (let j = i + 1; j < lines.length && len < maxChars; j++) {
      const next = strip(lines[j])
      if (!next || /^\s*(```|~~~)/.test(lines[j])) break
      out.push(next)
      len += next.length + 1
    }
    const joined = out.join(' ')
    return joined.length > maxChars ? joined.slice(0, maxChars).trimEnd() + '…' : joined
  }
  return ''
}
