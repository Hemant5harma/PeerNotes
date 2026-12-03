const { LOG_RING_SIZE } = require('./constants')

function short(id) {
  if (typeof id !== 'string') return ''
  return id.slice(0, 8)
}

function redact(str) {
  if (typeof str !== 'string') return String(str)
  let s = str
  s = s.replace(/[0-9a-f]{16,}/gi, '<hex>')
  s = s.replace(/peernotes1:\S+/g, '<invite>')
  s = s.replace(/peernotes:\/\/join\?i=\S+/g, '<qr>')
  s = s.replace(/[ybndrfg8ejkmcpqxot1uwisza345h769]{40,}/g, '<z32>')
  s = s.replace(/\d{8}/g, (match, offset) => {
    const before = str.charAt(offset - 1)
    const after = str.charAt(offset + match.length)
    if (/\d/.test(before) || /\d/.test(after)) return match
    return '<code>'
  })
  if (s.length > 300) s = s.slice(0, 300)
  return s
}

function createLogger() {
  const ring = []

  function log(level, event, fields) {
    const parts = []
    if (fields && typeof fields === 'object') {
      for (const [k, v] of Object.entries(fields)) {
        let out
        if (typeof v === 'number' || typeof v === 'boolean') out = String(v)
        else if (v == null) out = String(v)
        else out = redact(String(v))
        parts.push(k + '=' + out)
      }
    }
    const line = new Date().toISOString() + ' ' + level + ' ' + event + (parts.length ? ' ' + parts.join(' ') : '')
    ring.push(line)
    if (ring.length > LOG_RING_SIZE) ring.shift()
    console.log(line)
  }

  function lines() {
    return ring.slice()
  }

  return { log, lines, short, redact }
}

module.exports = { createLogger, redact, short }
