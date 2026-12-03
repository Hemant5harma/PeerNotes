function safeFormat(date: Date, options: Intl.DateTimeFormatOptions): string {
  try {
    return new Intl.DateTimeFormat(undefined, options).format(date)
  } catch {
    return date.toLocaleString(undefined, options)
  }
}

export function formatTime(ts: number): string {
  const date = new Date(ts)
  const now = new Date()
  const sameDay = (a: Date, b: Date) =>
    a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()
  const yesterday = new Date(now)
  yesterday.setDate(yesterday.getDate() - 1)
  const timeOnly = safeFormat(date, { hour: '2-digit', minute: '2-digit', hour12: false })
  if (sameDay(date, now)) return `Today ${timeOnly}`
  if (sameDay(date, yesterday)) return `Yesterday ${timeOnly}`
  const full = safeFormat(date, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  })
  return full
}

export function formatRelativeTime(ts: number): string {
  const seconds = Math.floor((Date.now() - ts) / 1000)
  if (seconds < 60) return 'Just now'
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes} min ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours} hr ago`
  const days = Math.floor(hours / 24)
  if (days < 7) return `${days} day${days === 1 ? '' : 's'} ago`
  return formatTime(ts)
}

export function stripMarkdown(text: string, title: string): string {
  const lines = text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
  const lowerTitle = title.toLowerCase()
  for (const line of lines) {
    const cleaned = line
      .replace(/^#{1,6}\s+/, '')
      .replace(/^\s*[-*]\s+(\[[ x]\]\s+)?/, '')
      .replace(/^\s*\d+\.\s+/, '')
      .replace(/!?\[([^\]]*)\]\([^)]+\)/g, '$1')
      .replace(/(\*\*|__|\*_|~~|==|`)/g, '')
      .trim()
    if (cleaned && cleaned.toLowerCase() !== lowerTitle) return cleaned
  }
  return ''
}
