// Redaction rules copied from packages/core/lib/log.js so the server can use
// the same rules without dragging in CJS/ESM interop friction.
// Source of truth for redaction: packages/core/lib/log.js

export type LogLevel = 'debug' | 'info' | 'warn' | 'error'

const LEVEL_ORDER: Record<LogLevel, number> = {
  debug: 0,
  info: 1,
  warn: 2,
  error: 3
}

export function redact(str: string): string {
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

function redactValue(value: unknown): unknown {
  if (typeof value === 'string') return redact(value)
  if (typeof value === 'number' || typeof value === 'boolean') return value
  if (value == null) return value
  return redact(String(value))
}

function redactFields(fields: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(fields)) {
    out[key] = redactValue(value)
  }
  return out
}

export interface CreateLoggerOptions {
  level: LogLevel
}

export interface Logger {
  log(level: LogLevel, event: string, fields?: Record<string, unknown>): void
}

export function createLogger({ level }: CreateLoggerOptions): Logger {
  return {
    log(levelName, event, fields = {}) {
      if (LEVEL_ORDER[levelName] < LEVEL_ORDER[level]) return
      const line = JSON.stringify({
        time: new Date().toISOString(),
        level: levelName,
        event,
        ...redactFields(fields)
      })
      console.log(line)
    }
  }
}
