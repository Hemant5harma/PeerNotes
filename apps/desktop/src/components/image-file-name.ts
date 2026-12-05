// Attachments come from other space members, so the stored name is untrusted:
// `photo.js` with mime image/gif must not be saved as `photo.js` (Windows runs
// it on double-click). The extension comes only from an allowlisted image mime.
const IMAGE_EXTENSIONS = new Map([
  ['image/png', 'png'],
  ['image/jpeg', 'jpg'],
  ['image/gif', 'gif'],
  ['image/webp', 'webp'],
  ['image/svg+xml', 'svg'],
  ['image/avif', 'avif'],
  ['image/bmp', 'bmp']
])

/** File name for "Save image", or null when the mime is not a known image type. */
export function imageDownloadName(name: string, mime: string): string | null {
  const ext = IMAGE_EXTENSIONS.get((mime ?? '').split(';', 1)[0]?.trim().toLowerCase() ?? '')
  if (!ext) return null
  const stem = (name ?? '')
    .replace(/\.[^.]*$/, '')
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .replace(/[. ]+$/, '')
    .trim()
  return `${stem || 'Image'}.${ext}`
}
