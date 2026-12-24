import assert from 'node:assert/strict'
import fs from 'node:fs'
import { register } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

import { component, find, flush } from './component-harness.mjs'

const mobile = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const sharedSettings = path.join(mobile, '..', '..', 'packages', 'shared', 'src', 'settings.ts')
const appliersSource = path.join(mobile, 'src', 'settings.tsx')

function extractMobileKeys(source) {
  const text = fs.readFileSync(source, 'utf8')
  // Each schema entry is a top-level object value inside `settingsSchema`.
  const keys = []
  const blockRe = /^ {2}'([^']+)':\s*\{[\s\S]*?^ {2}\}/gm
  let m
  while ((m = blockRe.exec(text)) !== null) {
    const block = m[0]
    const platforms = block.match(/platforms:\s*\[([^\]]*)\]/)?.[1] ?? ''
    if (/'mobile'/.test(platforms)) {
      const key = block.match(/key:\s*'([^']+)'/)?.[1]
      if (key) keys.push(key)
    }
  }
  return keys
}

function extractApplierKeys(source) {
  const text = fs.readFileSync(source, 'utf8')
  const keys = []
  const re = /registerApplier\s*\(\s*['"]([^'"]+)['"]/g
  let m
  while ((m = re.exec(text)) !== null) {
    keys.push(m[1])
  }
  return keys
}

const mobileKeys = extractMobileKeys(sharedSettings)
const applierKeys = new Set(extractApplierKeys(appliersSource))
const missing = mobileKeys.filter((k) => !applierKeys.has(k))

if (missing.length > 0) {
  console.error(`settings-coverage: missing appliers for ${missing.join(', ')}`)
  process.exit(1)
}

register('../../../packages/shared/test/ts-extension-loader.mjs', import.meta.url)
const schema = await import('@peernotes/shared/settings')
const palette = await import('@peernotes/shared/palette')
const { DEFAULT_KEYBOARD_TOOLS } = await import('@peernotes/shared/format-toolbar')
const { normalizeUpdateChannel } = await import('../src/updates/store.ts')
let stored = {
  'appearance.mobileTextSize': 99,
  'appearance.lineSpacing': 1.36,
  'appearance.margins': 19,
  'appearance.writingFont': 'unavailable',
  'editor.typewriterScrolling': 'true',
  'editor.focusMode': 1,
  'editor.defaultView': 'source',
  'editor.keyboardTools': 'undo',
  'editor.spellCheck': {},
  'privacy.webImages': 'false',
  'updates.channel': 17,
  'updates.autoCheck': null,
  'updates.mobileData': 'false',
  'updates.lastCheck': { toString: null, valueOf: null }
}
let writePermission = Promise.resolve()
const mocks = {
  react: { createContext: () => ({}) },
  'expo-file-system/legacy': {
    documentDirectory: 'memory://',
    readAsStringAsync: async () => JSON.stringify(stored),
    writeAsStringAsync: async (_, json) => {
      await writePermission
      stored = JSON.parse(json)
    }
  },
  '@peernotes/shared/settings': schema,
  '@peernotes/shared/palette': palette,
  './foreground': {
    readBackgroundSyncPreference: async () => null,
    setBackgroundSyncEnabled: async (enabled) => enabled
  },
  './updates/store': { normalizeUpdateChannel }
}
const settings = {}
const compiled = ts.transpileModule(fs.readFileSync(appliersSource, 'utf8'), {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
    jsx: ts.JsxEmit.React,
    esModuleInterop: true
  }
}).outputText
new Function('require', 'exports', compiled)((id) => mocks[id], settings)

await settings.initializeSettings()
assert.equal(settings.getSetting('appearance.mobileTextSize'), 24)
assert.equal(settings.getSetting('appearance.lineSpacing'), 1.4)
assert.equal(settings.getSetting('appearance.margins'), 20)
assert.equal(settings.getSetting('appearance.writingFont'), 'serif')
assert.equal(settings.getSetting('editor.typewriterScrolling'), false)
assert.equal(settings.getSetting('editor.focusMode'), false)
assert.equal(settings.getSetting('editor.defaultView'), 'live')
assert.deepEqual(settings.getSetting('editor.keyboardTools'), DEFAULT_KEYBOARD_TOOLS)
assert.equal(settings.getSetting('editor.spellCheck'), true)
assert.equal(settings.getSetting('privacy.webImages'), false)
const drawingSetting = schema.settingsSchema['beta.penDrawing']
assert.equal(settings.getSetting(drawingSetting.key), false)
assert.equal(drawingSetting.scope, 'device')
assert.equal(drawingSetting.mcp, 'hidden')
assert.deepEqual(drawingSetting.platforms, ['mobile'])
assert.equal(settings.getSetting('updates.channel'), 'stable')
assert.equal(settings.getSetting('updates.autoCheck'), true)
assert.equal(settings.getSetting('updates.mobileData'), false)
assert.equal(settings.getSetting('updates.lastCheck'), null)

const notified = []
const unsubscribe = settings.watchSetting('appearance.mobileTextSize', (value) => notified.push(value))
let allowWrite
writePermission = new Promise((resolve) => {
  allowWrite = resolve
})
const firstWrite = settings.setSetting('appearance.mobileTextSize', 15)
const secondWrite = settings.setSetting('appearance.mobileTextSize', 16)
await flush()
assert.deepEqual(notified, [15, 16])
assert.equal(stored['appearance.mobileTextSize'], 99, 'subscribers update before the file write completes')
allowWrite()
await Promise.all([firstWrite, secondWrite])
assert.equal(stored['appearance.mobileTextSize'], 16)
unsubscribe()
await settings.setSetting(drawingSetting.key, true)
assert.equal(stored[drawingSetting.key], true)
await settings.setSetting(drawingSetting.key, false)

await settings.setSetting('updates.channel', 'beta')
assert.equal(settings.getSetting('updates.channel'), 'beta')
await settings.setSetting('updates.channel', { toString: null })
assert.equal(settings.getSetting('updates.channel'), 'stable')

for (const [key, value] of [
  ['editor.defaultView', 'reading'],
  ['editor.keyboardTools', ['undo', 'heading']],
  ['editor.keyboardTools', []]
]) {
  assert.deepEqual(schema.settingsSchema[key].platforms, ['mobile'])
  assert.equal(schema.settingsSchema[key].scope, 'device')
  assert.ok(settings.appliers.has(key))
  await settings.setSetting(key, value)
  assert.deepEqual(settings.getSetting(key), value)
  assert.deepEqual(stored[key], value)
}

const sheet = component(
  '../src/components/TypographySheet.tsx',
  {
    'react-native': {
      AccessibilityInfo: {
        isReduceMotionEnabled: async () => true,
        addEventListener: () => ({ remove() {} })
      },
      Animated: {
        View: 'Animated.View',
        Value: class {
          setValue() {}
          stopAnimation() {}
        },
        timing: () => assert.fail('Reduced motion must skip the transition')
      },
      PanResponder: { create: (panHandlers) => ({ panHandlers }) },
      StyleSheet: { create: (styles) => styles, absoluteFill: {} },
      Modal: 'Modal',
      Pressable: 'Pressable',
      ScrollView: 'ScrollView',
      Text: 'Text',
      View: 'View'
    },
    'lucide-react-native': { Check: 'Check', Minus: 'Minus', Plus: 'Plus', X: 'X' },
    '@peernotes/shared/settings': schema,
    '../settings': {
      ...settings,
      useSetting: (key) => [settings.getSetting(key), (value) => settings.setSetting(key, value)]
    },
    '../theme': { useTheme: () => ({ colors: {}, reduceMotion: true }) }
  },
  'TypographySheet'
)
let closed = 0
const onClose = () => closed++
const renderSheet = () => sheet.render({ open: true, onClose })
const control = (label) => find(renderSheet(), (node) => node.props?.accessibilityLabel === label)
assert.equal(sheet.render({ open: false, onClose }), null)
sheet.effects()
await flush()
assert.equal(renderSheet().type, 'Modal')
sheet.effects()

for (const [label, key, min, next, max, prev] of [
  ['text size', 'appearance.mobileTextSize', 14, 15, 24, 23],
  ['line spacing', 'appearance.lineSpacing', 1.3, 1.4, 2, 1.9],
  ['margins', 'appearance.margins', 12, 16, 32, 24]
]) {
  await settings.setSetting(key, -100)
  const decrease = control('Decrease ' + label).props
  assert.equal(decrease.disabled, true, label + ' disables decrease at the minimum')
  decrease.onPress()
  await flush()
  assert.equal(settings.getSetting(key), min)
  control('Increase ' + label).props.onPress()
  await flush()
  assert.equal(settings.getSetting(key), next)

  await settings.setSetting(key, 100)
  const increase = control('Increase ' + label).props
  assert.equal(increase.disabled, true, label + ' disables increase at the maximum')
  increase.onPress()
  await flush()
  assert.equal(settings.getSetting(key), max)
  control('Decrease ' + label).props.onPress()
  await flush()
  assert.equal(settings.getSetting(key), prev)
}

control('Mono').props.onPress()
control('Typewriter scrolling').props.onPress()
control('Focus mode').props.onPress()
await flush()
assert.equal(control('Mono').props.accessibilityState.checked, true)
assert.equal(control('Typewriter scrolling').props.accessibilityState.checked, true)
assert.equal(control('Focus mode').props.accessibilityState.checked, true)
const typography = renderSheet()
const preview = find(typography, (node) => node.props?.children?.[0]?.startsWith?.('Take the first ferry'))
assert.equal(preview.props.style.fontFamily, 'monospace')
assert.equal(preview.props.style.fontSize, 23)
assert.equal(preview.props.style.lineHeight, 23 * 1.9)
const previewCard = find(typography, (node) => node.props?.children?.includes(preview))
assert.equal(previewCard.props.style.at(-1).paddingHorizontal, 24)
renderSheet().props.onRequestClose()
control('Dismiss Typography').props.onPress()
control('Close Typography').props.onPress()
const header = find(renderSheet(), (node) => typeof node.props?.onPanResponderRelease === 'function')
header.props.onPanResponderRelease(null, { dy: 52, vy: 0 })
assert.equal(closed, 4)

console.log(
  `settings-coverage OK (${mobileKeys.length} mobile settings, ${applierKeys.size} appliers and Typography sheet)`
)
