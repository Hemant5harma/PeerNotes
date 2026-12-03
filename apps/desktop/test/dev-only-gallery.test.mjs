// The UI gallery (command `ui.gallery`, route `#/__ui`) is a developer tool.
// Production builds must not offer it:
//   - desktopCommands() drops dev-only commands unless told otherwise (under
//     Node there is no `import.meta.env`, so the default is the production list);
//   - every use of the gallery in App.tsx sits behind `import.meta.env.DEV`,
//     which Vite replaces with `false` so the code and its CSS are not shipped.
//
//   cd apps/desktop && npm test
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))

const commands = await import('../src/commands.ts')

// ---------- the command list ----------
assert.equal(commands.isDevBuild(), false, 'Node has no import.meta.env.DEV, so it behaves like production')
const prod = commands.desktopCommands()
const dev = commands.desktopCommands(true)
assert.ok(!prod.some((c) => c.id === 'ui.gallery'), 'production command list has no ui.gallery')
assert.ok(
  dev.some((c) => c.id === 'ui.gallery'),
  'development command list has ui.gallery'
)
assert.deepEqual(
  commands.desktopCommands(false).map((c) => c.id),
  prod.map((c) => c.id),
  'false matches the default'
)
assert.deepEqual(
  dev.filter((c) => !prod.includes(c)).map((c) => c.id),
  ['ui.gallery'],
  'ui.gallery is the only dev-only desktop command'
)

// every consumer of the list honours it: register a handler, then look for the command
let opened = 0
commands.registerCommand('ui.gallery', () => {
  opened++
})
assert.ok(!commands.availableCommands().some((c) => c.id === 'ui.gallery'), 'the palette does not offer ui.gallery')
assert.ok(![...commands.buildKeymap().values()].includes('ui.gallery'), 'the keymap has no ui.gallery')
assert.equal(commands.run('ui.gallery'), false, 'run(ui.gallery) does nothing in production')
assert.equal(opened, 0, 'the handler did not run')
assert.ok(!commands.missingHandlers().includes('ui.gallery'), 'ui.gallery is not reported as a missing handler')

// ---------- App.tsx guards ----------
const GALLERY = /UiGallery|ui\.gallery|__ui/

/**
 * Lines that mention the gallery with no dev flag on the same line or in the 3 lines above it
 * (comments excluded). The window allows for a guarded statement that is wrapped over several lines.
 */
export function unguardedGalleryLines(text) {
  return text
    .split('\n')
    .map((line, i, all) => ({ line: i + 1, text: line, nearby: all.slice(Math.max(0, i - 3), i + 1).join(' ') }))
    .filter(
      ({ text, nearby }) =>
        GALLERY.test(text) && !text.trim().startsWith('//') && !nearby.includes('import.meta.env.DEV')
    )
    .map(({ line, text }) => ({ line, text }))
}

const app = fs.readFileSync(path.join(here, '..', 'src', 'App.tsx'), 'utf8')
assert.deepEqual(unguardedGalleryLines(app), [], 'every gallery use in App.tsx is behind import.meta.env.DEV')
assert.ok(GALLERY.test(app) && app.includes('import.meta.env.DEV'), 'the gallery is still wired for development')
assert.ok(!/^import .*UiGallery/m.test(app), 'UiGallery is not imported statically')
// negative control: an unguarded use is reported
assert.equal(
  unguardedGalleryLines(
    "registerCommand('ui.gallery', open)\nif (import.meta.env.DEV) registerCommand('ui.gallery', open)"
  ).length,
  1
)
// a guard wrapped onto the lines above the use still counts (the shape Prettier produces)
const wrapped = [
  'const UiGallery = import.meta.env.DEV',
  "  ? React.lazy(() => import('./screens/UiGallery'))",
  '  : null',
  '{import.meta.env.DEV && galleryOpen ? (',
  '  <Suspense>',
  '    <UiGallery />'
].join('\n')
assert.deepEqual(unguardedGalleryLines(wrapped), [])
// ...but a guard further than 3 lines away does not
assert.equal(unguardedGalleryLines('if (import.meta.env.DEV) {}\na\nb\nc\nd\nopenGallery(UiGallery)').length, 1)

console.log('dev-only gallery tests passed')
