export const FRONT_MATTER_RE = /^-{3}[ \t]*\r?$/
export const FRONT_MATTER_KEY_RE = /^(?!-[ \t])([^\s#:][^:]*):(?=[ \t]|$)[ \t]*(.*)$/

export function findFrontMatter(text, allowYamlEnd = false) {
  const first = text.indexOf('\n')
  if (first === -1 || !FRONT_MATTER_RE.test(text.slice(0, first))) return null

  const start = first + 1
  let keys = 0
  let hasContent = false
  for (let pos = start; pos <= text.length;) {
    const nl = text.indexOf('\n', pos)
    const to = nl === -1 ? text.length : nl
    const line = text.slice(pos, to).replace(/\r$/, '')
    if (FRONT_MATTER_RE.test(line) || (allowYamlEnd && /^\.\.\.[ \t]*$/.test(line))) {
      return keys > 0 || !hasContent ? { start, close: pos, to, keys } : null
    }
    if (line.trim()) {
      hasContent = true
      if (FRONT_MATTER_KEY_RE.test(line)) keys++
      else if (!/^[ \t]*#/.test(line) && !(keys > 0 && /^(?:[ \t]|-[ \t])/.test(line))) return null
    }
    pos = to + 1
  }
  return null
}
