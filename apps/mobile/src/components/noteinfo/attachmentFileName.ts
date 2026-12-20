// File name for a non-image attachment opened from Note info (audit 0.1.1: it
// was always saved as .jpg). Uses the attachment's own name reduced to safe
// characters (no path separators, control or format characters); without a usable
// extension, one comes from the MIME type, else 'bin'. Pure, so Node can test it.
const EXT_BY_MIME: Record<string, string> = {
  'application/json': 'json',
  'application/pdf': 'pdf',
  'application/zip': 'zip',
  'image/gif': 'gif',
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'text/csv': 'csv',
  'text/markdown': 'md',
  'text/plain': 'txt'
}

export function sanitizeFileName(name: string): string {
  return name.replace(/[^\p{L}\p{M}\p{N} ._()-]/gu, '_').replace(/^[\s.]+|[\s.]+$/g, '')
}

export function attachmentFileName(name: string, mime: string, hash: string): string {
  const base = sanitizeFileName(name.split(/[\\/]/).pop() ?? '')
  const m = /^(.*?)\.([A-Za-z0-9]{1,10})$/.exec(base)
  const stem = (m ? m[1] : base).slice(0, 80) || `attach-${hash.slice(0, 8)}`
  const ext = m ? m[2].toLowerCase() : (EXT_BY_MIME[mime.toLowerCase()] ?? 'bin')
  return `${stem}.${ext}`
}
