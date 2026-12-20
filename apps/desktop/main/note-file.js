const fs = require('fs')
const path = require('path')
const { execFile } = require('child_process')
const { promisify } = require('util')
const { pathToFileURL } = require('url')
const { sanitizeSegment } = require('./export-utils')

const filters = new Map([
  ['pdf', 'PDF'],
  ['md', 'Markdown'],
  ['txt', 'Plain text']
])

function validNoteFile(params) {
  return (
    params &&
    typeof params === 'object' &&
    !Array.isArray(params) &&
    (params.action === 'save' || params.action === 'copy') &&
    filters.has(params.format) &&
    typeof params.name === 'string' &&
    (params.format === 'pdf' ? params.content === undefined : typeof params.content === 'string')
  )
}

function noteFileName(name, format) {
  const extension = '.' + format
  let stem = sanitizeSegment(name.slice(0, 240))
  if (stem.toLowerCase().endsWith(extension)) stem = sanitizeSegment(stem.slice(0, -extension.length))
  while (Buffer.byteLength(stem) > 240) stem = stem.slice(0, -1)
  return (sanitizeSegment(stem) || 'Untitled') + extension
}

async function writeFileClipboard(filePath, { clipboard, platform, run, env }) {
  if (platform === 'win32') {
    if (!env.SystemRoot || !path.win32.isAbsolute(env.SystemRoot)) throw new Error('Windows directory unavailable')
    const executable = path.win32.join(env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    await run(
      executable,
      [
        '-NoProfile',
        '-NonInteractive',
        '-STA',
        '-Command',
        "$ErrorActionPreference = 'Stop'; Set-Clipboard -LiteralPath $env:PN_FILE"
      ],
      { env: { ...env, PN_FILE: filePath }, windowsHide: true, timeout: 30000 }
    )
    return
  }
  const url = pathToFileURL(filePath).href
  if (platform === 'darwin') clipboard.writeBuffer('public.file-url', Buffer.from(url))
  else clipboard.writeBuffer('text/uri-list', Buffer.from(url + '\r\n'))
}

async function printNote(win, locale) {
  const contents = win.webContents
  const zoom = contents.getZoomFactor()
  const margin = 18 / 25.4
  try {
    if (zoom !== 1) contents.setZoomFactor(1)
    return await contents.printToPDF({
      printBackground: true,
      preferCSSPageSize: false,
      pageSize: /-(US|CA|MX)(?:-|$)/i.test(locale) ? 'Letter' : 'A4',
      margins: { top: margin, right: margin, bottom: margin, left: margin },
      generateTaggedPDF: true,
      generateDocumentOutline: true
    })
  } finally {
    if (zoom !== 1 && !contents.isDestroyed()) contents.setZoomFactor(zoom)
  }
}

function createNoteFile({
  app,
  clipboard,
  dialog,
  shell,
  platform = process.platform,
  run = promisify(execFile),
  env = process.env
}) {
  let lastSavedPath
  let busy = false
  let closed = false
  // Inside userData, so another user or --profile never deletes this profile's copied file.
  const shareRoot = () => path.join(app.getPath('userData'), 'shared-notes')

  function cleanupShared() {
    fs.rmSync(shareRoot(), { recursive: true, force: true })
  }

  async function write(params, win) {
    if (!validNoteFile(params)) throw new TypeError('Invalid note file request')
    if (busy || closed) throw new Error('Note export unavailable')
    busy = true
    try {
      const { action, format, name, content } = params
      const fileName = noteFileName(name, format)
      if (action === 'copy') cleanupShared()
      const bytes = format === 'pdf' ? await printNote(win, app.getLocale()) : Buffer.from(content, 'utf8')
      if (closed) return { canceled: true }
      if (action === 'save') {
        const { canceled, filePath } = await dialog.showSaveDialog(win, {
          defaultPath: path.join(app.getPath('downloads'), fileName),
          filters: [{ name: filters.get(format), extensions: [format] }]
        })
        if (closed || canceled || !filePath) return { canceled: true }
        fs.writeFileSync(filePath, bytes)
        lastSavedPath = filePath
        return { fileName: path.basename(filePath) }
      }

      const root = shareRoot()
      fs.mkdirSync(root, { mode: 0o700 })
      try {
        const directory = fs.mkdtempSync(path.join(root, 'note-'))
        const filePath = path.join(directory, fileName)
        fs.writeFileSync(filePath, bytes, { mode: 0o600, flag: 'wx' })
        await writeFileClipboard(filePath, { clipboard, platform, run, env })
        return { fileName }
      } catch (error) {
        cleanupShared()
        throw error
      }
    } finally {
      busy = false
    }
  }

  return {
    write,
    cleanupShared,
    close() {
      closed = true
      cleanupShared()
    },
    showSaved() {
      if (lastSavedPath) shell.showItemInFolder(lastSavedPath)
    }
  }
}

module.exports = { createNoteFile, noteFileName, validNoteFile }
