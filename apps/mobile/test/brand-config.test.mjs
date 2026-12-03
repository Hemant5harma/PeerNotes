// Launcher icon and splash screen

import assert from 'node:assert/strict'
import test from 'node:test'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { themeFamilies } from '@peernotes/shared/palette'

const require = createRequire(import.meta.url)
const { expo } = require('../app.json')
const mobileDir = fileURLToPath(new URL('..', import.meta.url))
const assetsDir = path.join(mobileDir, 'assets')
const splashPlugins = expo.plugins.filter(
  (plugin) => (Array.isArray(plugin) ? plugin[0] : plugin) === 'expo-splash-screen'
)
const splash = splashPlugins[0]?.[1]

test('Icon and splash paths resolve', () => {
  const images = {
    icon: expo.icon,
    foregroundImage: expo.android.adaptiveIcon.foregroundImage,
    backgroundImage: expo.android.adaptiveIcon.backgroundImage,
    monochromeImage: expo.android.adaptiveIcon.monochromeImage,
    'splash.image': splash?.image,
    'splash.dark.image': splash?.dark?.image,
    favicon: expo.web.favicon
  }
  for (const [name, image] of Object.entries(images)) {
    assert.equal(typeof image, 'string', `${name} must specify an asset path`)
    assert.ok(image.startsWith('./assets/'), `${name} must live under ./assets/`)
    const resolved = path.resolve(mobileDir, image)
    assert.ok(resolved.startsWith(assetsDir + path.sep), `${name} must stay inside assets/`)
    assert.ok(existsSync(resolved), `${name} asset must exist: ${image}`)
  }
})

test('Splash backgrounds follow the theme', () => {
  assert.equal(splash?.backgroundColor, themeFamilies.default.light.paper)
  assert.equal(splash?.dark?.backgroundColor, themeFamilies.default.dark.paper)
})

test('Splash plugin is registered exactly once and adaptive background uses dark paper', () => {
  assert.equal(splashPlugins.length, 1, 'expo-splash-screen must be listed exactly once')
  assert.equal(splash?.imageWidth, 160)
  assert.equal(splash?.resizeMode, 'contain')
  assert.match(expo.android.adaptiveIcon.backgroundColor, /^#15191f$/i)
})
