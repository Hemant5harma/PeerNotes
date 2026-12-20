#!/usr/bin/env node
// Build the single-file Android WebView editor bundle.
//
//   node packages/editor/build-html.mjs
//
// Bundles src/shell.ts + the CodeMirror editor + markdown renderer into one
// self-contained dist/editor.html file and prints its byte size.

import { build } from 'esbuild'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const outDir = path.join(__dirname, 'dist')
const outHtml = path.join(outDir, 'editor.html')
// Host apps inject this file when the page asks for it, so a note without diagrams never loads it.
const outMermaid = path.join(outDir, 'mermaid.js')

export function buildEditorHtml(js) {
  const readingStyles = fs.readFileSync(path.join(__dirname, 'src', 'reading.css'), 'utf8')
  const printStyles = fs.readFileSync(path.join(__dirname, 'src', 'print.css'), 'utf8')
  const FONT_PATH = path.join(__dirname, 'assets', 'SourceSerif4-latin.woff2')
  const FONT_SIZE_LIMIT = 600 * 1024

  let fontFace = ''
  if (fs.existsSync(FONT_PATH)) {
    const stat = fs.statSync(FONT_PATH)
    if (stat.size <= FONT_SIZE_LIMIT) {
      const base64 = fs.readFileSync(FONT_PATH).toString('base64')
      fontFace = `@font-face { font-family: "Source Serif 4 Variable"; src: url("data:font/woff2;base64,${base64}") format("woff2"); font-weight: 200 900; font-display: swap; }`
      console.log(`Inlined Source Serif 4 woff2 (${stat.size} bytes)`)
    } else {
      console.log(`Source Serif 4 woff2 is ${stat.size} bytes (limit ${FONT_SIZE_LIMIT}); skipping inline font`)
    }
  } else {
    console.log(`Source Serif 4 woff2 not found at ${FONT_PATH}; skipping inline font`)
  }

  // The WebView loads a single file and only needs KaTeX's WOFF2 sources.
  const katexCssPath = createRequire(import.meta.url).resolve('katex/dist/katex.min.css')
  const katexStyles = fs
    .readFileSync(katexCssPath, 'utf8')
    .replace(/src:url\(fonts\/([^()]+\.woff2)\)[^;}]+/g, (_, font) => {
      const base64 = fs.readFileSync(path.join(path.dirname(katexCssPath), 'fonts', font)).toString('base64')
      return `src:url("data:font/woff2;base64,${base64}") format("woff2")`
    })

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no">
<title>PeerNotes Editor</title>
<style>
  html, body { height: 100%; margin: 0; overflow: hidden; background: var(--pn-background, #ffffff); color: var(--pn-foreground, #1a1a1a); }
  #app { height: 100%; display: flex; flex-direction: column; }
  .peernotes-toolbar { flex: 0 0 auto; min-height: 44px; background: var(--pn-surface, #f5f5f5); border-bottom: 1px solid var(--pn-border, #dddddd); }
  .peernotes-toolbar-hidden { display: none !important; }
  #editor-root { flex: 1 1 auto; overflow: auto; }
  .peernotes-reading { padding: 1rem; }
  /* Mobile editor chrome: host theming only. Layout, fonts and the live-preview
     look come from the editor package's own theme (src/live-preview-theme.ts),
     which reads these --pn-* variables (set via 'theme' messages). */
  #editor-root { -webkit-tap-highlight-color: transparent; }
  .cm-editor { height: 100%; background: transparent; color: var(--pn-foreground, #1a1a1a); }
  .cm-cursor { border-left-color: var(--pn-foreground, #1a1a1a) !important; }
  .cm-selectionBackground { background: var(--pn-selection, rgba(10,132,255,.25)) !important; }
  ${readingStyles}
</style>
<style id="pn-source-serif">${fontFace}</style>
<style id="pn-katex-css">${katexStyles}</style>
<style id="pn-print-css" media="not all">${printStyles}</style>
</head>
<body>
<div id="app">
  <div data-peernotes="toolbar" class="peernotes-toolbar peernotes-toolbar-hidden"></div>
  <div id="editor-root"></div>
</div>
<script>${js}</script>
</body>
</html>`
}

export async function bundleEditor() {
  const options = {
    bundle: true,
    write: false,
    format: 'iife',
    target: 'es2022',
    minify: true,
    sourcemap: false,
    treeShaking: true
  }
  const [editor, mermaid] = await Promise.all([
    build({
      ...options,
      entryPoints: [path.join(__dirname, 'src', 'shell.ts')],
      plugins: [
        {
          name: 'host-mermaid',
          setup(builder) {
            builder.onResolve({ filter: /^mermaid$/ }, () => ({ path: 'mermaid', namespace: 'host-mermaid' }))
            builder.onLoad({ filter: /^mermaid$/, namespace: 'host-mermaid' }, () => ({
              contents: `
                let config
                let loading
                const load = () => (loading ??= new Promise((resolve) => {
                  window.__pnMermaidLoaded = resolve
                  window.ReactNativeWebView.postMessage(JSON.stringify({ type: 'loadMermaid' }))
                }))
                export default {
                  initialize: (value) => { config = value },
                  async render(...args) {
                    const current = config
                    const mermaid = await load()
                    mermaid.initialize(current)
                    return mermaid.render(...args)
                  }
                }
              `
            }))
          }
        }
      ]
    }),
    build({
      ...options,
      stdin: { contents: 'export { default } from "mermaid"', resolveDir: __dirname },
      globalName: '__pnMermaid'
    })
  ])
  return {
    html: buildEditorHtml(editor.outputFiles[0].text),
    mermaid: `${mermaid.outputFiles[0].text};window.__pnMermaidLoaded(window.__pnMermaid.default);true;`
  }
}

async function main() {
  const { html, mermaid } = await bundleEditor()
  fs.mkdirSync(outDir, { recursive: true })
  fs.writeFileSync(outHtml, html, 'utf8')
  fs.writeFileSync(outMermaid, mermaid, 'utf8')

  const stat = fs.statSync(outHtml)
  console.log(`Wrote ${path.relative(__dirname, outHtml)} — ${stat.size} bytes`)
}

if (import.meta.main ?? (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))) {
  main().catch((err) => {
    console.error(err)
    process.exit(1)
  })
}
