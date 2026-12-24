// Construct at most two formatters per time zone, even for a large folder.
const clock: Intl.DateTimeFormatOptions = { hour: '2-digit', minute: '2-digit', hour12: false }
let offset: number | undefined
let short: Intl.DateTimeFormat | undefined
let full: Intl.DateTimeFormat | undefined

export function formatTime(ts: number): string {
  const date = new Date(ts)
  const now = new Date()
  if (now.getTimezoneOffset() !== offset) {
    offset = now.getTimezoneOffset()
    short = full = undefined
  }
  const sameDay = (a: Date, b: Date) =>
    a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()
  if (sameDay(date, now)) {
    short ??= new Intl.DateTimeFormat(undefined, clock)
    return `Today ${short.format(date)}`
  }
  const yesterday = new Date(now)
  yesterday.setDate(yesterday.getDate() - 1)
  if (sameDay(date, yesterday)) {
    short ??= new Intl.DateTimeFormat(undefined, clock)
    return `Yesterday ${short.format(date)}`
  }
  full ??= new Intl.DateTimeFormat(undefined, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    ...clock
  })
  return full.format(date)
}
