// Generates apps/desktop/src/themes.css from packages/shared/src/palette.ts.
//   node --experimental-strip-types --no-warnings --loader ./packages/shared/test/ts-extension-loader.mjs scripts/gen-theme-css.mjs
// (or: cd apps/desktop && npm run gen:theme). `--check` exits 1 when the file is stale.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { themeCss } from '@peernotes/shared/palette'

const out = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'apps', 'desktop', 'src', 'themes.css')
const css = themeCss()
if (process.argv.includes('--check')) {
  const have = fs.existsSync(out) ? fs.readFileSync(out, 'utf8').replace(/\r\n/g, '\n') : ''
  if (have !== css) {
    console.error('themes.css is stale: run npm run gen:theme in apps/desktop')
    process.exit(1)
  }
  console.log('themes.css is up to date')
} else {
  fs.writeFileSync(out, css)
  console.log('wrote ' + out)
}
