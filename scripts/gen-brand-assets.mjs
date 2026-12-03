import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { spawnSync } from 'node:child_process'
import { ICO_SIZES, ICNS_TYPES, pngSize, writeIco, writeIcns } from './brand/containers.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)

function assertSize(file, size) {
  const png = fs.readFileSync(file)
  const actual = pngSize(png)
  if (actual.width !== size || actual.height !== size) {
    throw new Error(`${file}: expected ${size}x${size}, got ${actual.width}x${actual.height}`)
  }
  return png
}

function main() {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'peernotes-brand-'))
  try {
    const master = (name) => path.join(ROOT, 'brand', `peernotes-${name}.svg`)
    const jobs = []
    const summary = []
    const add = (svg, out, size, options = {}) => {
      jobs.push({ svg, out, size, ...options })
    }
    const output = (source, relative, size, options) => {
      add(master(source), path.join(ROOT, relative), size, options)
      summary.push({ output: relative, size: `${size}x${size}` })
    }
    output('tile', 'apps/mobile/assets/icon.png', 1024)
    output('mark-dark', 'apps/mobile/assets/android-icon-foreground.png', 1024, { scale: 0.92 })
    const background = path.join(tempDir, 'background.svg')
    fs.writeFileSync(
      background,
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024"><rect width="1024" height="1024" fill="#15191F"/></svg>'
    )
    add(background, path.join(ROOT, 'apps/mobile/assets/android-icon-background.png'), 1024)
    summary.push({ output: 'apps/mobile/assets/android-icon-background.png', size: '1024x1024' })
    output('mark-mono', 'apps/mobile/assets/android-icon-monochrome.png', 1024, { scale: 0.92 })
    output('mark', 'apps/mobile/assets/splash-icon.png', 1024)
    output('mark-dark', 'apps/mobile/assets/splash-icon-dark.png', 1024)
    output('tile', 'apps/mobile/assets/favicon.png', 48)
    output('tile', 'apps/desktop/build/icon.png', 512)
    output('tile', 'apps/desktop/build/icon-1024.png', 1024)
    output('tile', 'brand/peernotes-logo.png', 256)

    const sizes = [...new Set([...ICO_SIZES, ...Object.values(ICNS_TYPES)])].sort((a, b) => a - b)
    const tilePng = (size) => path.join(tempDir, `tile-${size}.png`)
    for (const size of sizes) add(master('tile'), tilePng(size), size)
    fs.mkdirSync(path.join(ROOT, 'apps/desktop/build'), { recursive: true })
    const jobsJson = path.join(tempDir, 'jobs.json')
    fs.writeFileSync(jobsJson, JSON.stringify(jobs))
    const bin = require(require.resolve('electron', { paths: [path.join(ROOT, 'apps/desktop')] }))
    const result = spawnSync(bin, [path.join(ROOT, 'scripts/brand/render.cjs'), jobsJson], {
      stdio: 'inherit',
      timeout: 120000
    })
    if (result.error || result.status !== 0) {
      throw new Error(
        `Electron brand renderer failed: ${result.error?.message || `exit ${result.status}, signal ${result.signal || 'none'}`} (120000 ms timeout; no retries)`
      )
    }
    for (const { out, size } of jobs) assertSize(out, size)
    const ico = writeIco(ICO_SIZES.map((size) => ({ size, png: assertSize(tilePng(size), size) })))
    const icns = writeIcns(
      Object.entries(ICNS_TYPES).map(([type, size]) => ({ type, png: assertSize(tilePng(size), size) }))
    )
    fs.writeFileSync(path.join(ROOT, 'apps/desktop/build/icon.ico'), ico)
    fs.writeFileSync(path.join(ROOT, 'apps/desktop/build/icon.icns'), icns)
    summary.push({ output: 'apps/desktop/build/icon.ico', size: ICO_SIZES.join(', ') })
    summary.push({ output: 'apps/desktop/build/icon.icns', size: Object.values(ICNS_TYPES).join(', ') })
    console.table(summary)
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true })
  }
}

try {
  main()
} catch (error) {
  console.error('Brand asset generation failed:', error.message)
  process.exit(1)
}
