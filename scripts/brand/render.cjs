process.on('uncaughtException', (e) => {
  console.error(e)
  process.exit(1)
})
process.on('unhandledRejection', (e) => {
  console.error(e)
  process.exit(1)
})
const electron = require('electron')
electron.dialog.showErrorBox = (t, c) => {
  console.error(t, c)
}

const { app, BrowserWindow } = electron
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

app.commandLine.appendSwitch('force-device-scale-factor', '1')

function escapeHtml(value) {
  return String(value).replace(
    /[&<>"']/g,
    (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]
  )
}

async function main() {
  let tempDir
  let window
  try {
    const jobs = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'))
    if (!Array.isArray(jobs)) throw new Error('Render jobs must be an array')
    const { pngSize } = await import('./containers.mjs')
    await app.whenReady()
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'peernotes-brand-render-'))
    window = new BrowserWindow({
      show: false,
      transparent: true,
      backgroundColor: '#00000000',
      webPreferences: { offscreen: true, backgroundThrottling: false }
    })
    for (const [index, job] of jobs.entries()) {
      const { svg, out, size, background = 'transparent', scale = 1 } = job
      if (
        !path.isAbsolute(svg) ||
        !path.isAbsolute(out) ||
        !Number.isInteger(size) ||
        size < 1 ||
        !Number.isFinite(scale) ||
        scale <= 0
      )
        throw new Error(`Invalid render job ${index}`)
      window.setContentSize(size, size)
      const html = path.join(tempDir, `${index}.html`)
      fs.writeFileSync(
        html,
        `<!doctype html><html><head><meta charset="utf-8"><style>
        html,body{margin:0;width:${size}px;height:${size}px;overflow:hidden;background:${escapeHtml(background)}}
        body{display:flex;align-items:center;justify-content:center}
        img{display:block;flex:none;width:${size * scale}px;height:${size * scale}px}
      </style></head><body><img src="${escapeHtml(pathToFileURL(svg).href)}"></body></html>`
      )
      await window.loadURL(pathToFileURL(html).href)
      await window.webContents.executeJavaScript(`new Promise((resolve, reject) => {
        const img = document.querySelector('img')
        const loaded = () => img.naturalWidth
          ? requestAnimationFrame(() => resolve())
          : reject(new Error('SVG image failed to load'))
        if (img.complete) loaded()
        else {
          img.addEventListener('load', loaded, { once: true })
          img.addEventListener('error', () => reject(new Error('SVG image failed to load')), { once: true })
        }
      })`)
      let image = await window.webContents.capturePage({ x: 0, y: 0, width: size, height: size })
      let png = image.toPNG()
      let actual = pngSize(png)
      if (actual.width !== size || actual.height !== size) {
        image = image.resize({ width: size, height: size, quality: 'best' })
        png = image.toPNG()
        actual = pngSize(png)
      }
      if (actual.width !== size || actual.height !== size) throw new Error(`Render size mismatch for ${out}`)
      fs.writeFileSync(out, png)
      fs.unlinkSync(html)
    }
  } finally {
    if (window) window.destroy()
    if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true })
  }
}

main()
  .then(() => app.exit(0))
  .catch((error) => {
    console.error('Brand rendering failed:', error)
    app.exit(1)
  })
