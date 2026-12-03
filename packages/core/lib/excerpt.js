// Note excerpts: the first ~140 characters of a note body as plain text, for
// the note list preview. Pure function, no I/O.

const EXCERPT_LENGTH = 140
const INPUT_CAP = 8000 // only the head of a note is ever looked at

function stripInline(s) {
  return s
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '') // images
    .replace(/!\[\[[^\]]*\]\]/g, '') // embeds
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1') // [text](url) -> text
    .replace(/\[([^\]]+)\]\[[^\]]*\]/g, '$1') // [text][ref] -> text
    .replace(/\[\[([^\]|]*)\|([^\]]*)\]\]/g, '$2') // [[target|label]] -> label
    .replace(/\[\[([^\]]*)\]\]/g, '$1') // [[target]] -> target
    .replace(/<((?:https?|mailto):[^>\s]+)>/g, '$1') // <autolink>
    .replace(/<\/?[a-zA-Z][^>]*>/g, '') // inline html tags
    .replace(/`+([^`]*)`+/g, '$1') // inline code
    .replace(/(\*\*|__)(?=\S)(.+?)(?<=\S)\1/g, '$2') // bold
    .replace(/(^|[^\w*])\*(?=\S)([^*]+?)(?<=\S)\*(?![\w*])/g, '$1$2') // *italic*
    .replace(/(^|[^\w])_(?=\S)([^_]+?)(?<=\S)_(?![\w])/g, '$1$2') // _italic_
    .replace(/~~(?=\S)(.+?)(?<=\S)~~/g, '$1') // strike
    .replace(/==(?=\S)(.+?)(?<=\S)==/g, '$1') // highlight
    .replace(/\\([\\`*_{}[\]()#+\-.!|>~])/g, '$1') // backslash escapes
}

function stripBlock(line) {
  return line
    .replace(/^\s{0,3}#{1,6}(?:\s+|$)/, '') // heading
    .replace(/\s+#+\s*$/, '') // closing hashes
    .replace(/^\s*(?:>\s?)+/, '') // blockquote
    .replace(/^\s*(?:[-*+]|\d{1,9}[.)])\s+/, '') // list marker
    .replace(/^\s*\[[ xX]\]\s*/, '') // task box
}

function frontMatterEnd(text) {
  if (!/^---[ \t]*\r?\n/.test(text)) return 0
  const re = /\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/g
  re.lastIndex = 3
  const m = re.exec(text)
  return m ? m.index + m[0].length : 0
}

function clip(s, n) {
  if (s.length <= n) return s
  let end = n
  const c = s.charCodeAt(end - 1)
  if (c >= 0xd800 && c <= 0xdbff) end-- // do not split a surrogate pair
  return s.slice(0, end).trimEnd()
}

function excerptOf(text, name) {
  if (typeof text !== 'string' || text === '') return ''
  let src = text.length > INPUT_CAP ? text.slice(0, INPUT_CAP) : text
  src = src.slice(frontMatterEnd(src))
  const lines = src.split(/\r?\n/)

  const parts = []
  let len = 0
  let fence = null
  let first = true
  for (const raw of lines) {
    const fenceMatch = /^\s{0,3}(`{3,}|~{3,})/.exec(raw)
    if (fenceMatch) {
      const ch = fenceMatch[1][0]
      if (fence === null) fence = ch
      else if (fence === ch) fence = null
      continue
    }
    if (/^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/.test(raw)) continue // horizontal rule
    let line = fence === null ? stripInline(stripBlock(raw)) : raw
    line = line.replace(/\s+/g, ' ').trim()
    if (line === '') continue
    if (first) {
      first = false
      // the "# Title" line that just repeats the note name is not preview text
      if (
        fence === null &&
        /^\s{0,3}#\s/.test(raw) &&
        typeof name === 'string' &&
        line.toLowerCase() === name.replace(/\s+/g, ' ').trim().toLowerCase()
      )
        continue
    }
    parts.push(line)
    len += line.length + 1
    if (len > EXCERPT_LENGTH) break
  }
  return clip(parts.join(' '), EXCERPT_LENGTH)
}

module.exports = { excerptOf, EXCERPT_LENGTH }
