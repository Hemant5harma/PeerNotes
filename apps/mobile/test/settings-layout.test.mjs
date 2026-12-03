// Regression tests for fix-mobile-settings-scroll: the mobile Settings screen
// is one scrolling page with search pinned on top, the theme picker gets the
// full width, the recovery reminder says "Save it now" once, and device rows
// show their kind.
import assert from 'node:assert/strict'
import { component, nodes, find, text, read } from './component-harness.mjs'

const theme = {
  colors: new Proxy({}, { get: () => 'theme-color' }),
  elevation: { raised: {}, overlay: {} },
  accent: 'teal',
  family: 'default',
  variant: 'light'
}
const native = Object.fromEntries(
  ['View', 'Text', 'TextInput', 'TouchableOpacity', 'ScrollView', 'Switch'].map((n) => [n, n])
)
Object.assign(native, { StyleSheet: { create: (s) => s, hairlineWidth: 1 }, Platform: { OS: 'android' } })
const icons = new Proxy({}, { get: (_, k) => k })
const nav = { useNav: () => ({ pop() {}, push() {} }), useBackHandler: () => {} }
const common = {
  'react-native': native,
  'react-native-safe-area-context': { SafeAreaView: 'SafeAreaView' },
  'lucide-react-native': icons,
  '../nav': nav,
  '../theme': { useTheme: () => theme }
}
const styleOf = (node) =>
  [node.props?.style]
    .flat(Infinity)
    .filter(Boolean)
    .reduce((a, s) => ({ ...a, ...s }), {})

// ---------- Settings: one scrolling page ----------
const byCategory = [
  [
    'Appearance',
    [
      { key: 'appearance.theme', label: 'Theme', description: 'Colours of the app', type: 'enum', control: 'cards' },
      { key: 'appearance.mode', label: 'Mode', description: 'Light or dark', type: 'enum', control: 'segmented' },
      { key: 'appearance.density', label: 'Density', description: 'Spacing', type: 'enum', control: 'segmented' }
    ]
  ],
  ['Editor', [{ key: 'editor.spellcheck', label: 'Spell check', description: 'Underline typos', type: 'boolean' }]]
]
const settings = component('../src/screens/Settings.tsx', {
  ...common,
  '../settings': {
    useSetting: () => [undefined, async () => {}],
    useSettingsEntries: () => ({ byCategory }),
    setSetting: async () => {}
  },
  '@peernotes/shared/settings': { settingsSchema: {} },
  '@peernotes/shared/tokens': { accentIds: [], fontIds: [] },
  '@peernotes/shared/palette': {
    themeFamilyList: [],
    hasVariant: () => true,
    resolveVariant: () => ({}),
    resolveFamilyAccent: () => ({})
  },
  './AccountSection': { __esModule: true, default: 'AccountSection' },
  '../updates/UpdatesSection': { __esModule: true, default: 'UpdatesSection', matchesUpdatesQuery: () => false }
})

let tree = settings.render()
const scroll = find(tree, (n) => n.type === 'ScrollView')
const inScroll = new Set(nodes(scroll))
const outside = nodes(tree).filter((n) => !inScroll.has(n))

// Nothing but the header sits outside the ScrollView: no fixed account block or search.
for (const n of outside) {
  assert.notEqual(n.type, 'AccountSection', 'account section must scroll with the page')
  assert.notEqual(n.type, 'TextInput', 'search box must be inside the scrolling page')
  assert.notEqual(n.props?.accessibilityLabel, 'Profile', 'Profile row must scroll with the page')
}
assert.ok(
  nodes(scroll).some((n) => n.type === 'AccountSection'),
  'account section is in the page'
)
assert.ok(
  nodes(scroll).some((n) => n.props?.accessibilityLabel === 'Profile'),
  'Profile row is in the page'
)
assert.ok(
  nodes(scroll).some((n) => n.type === 'UpdatesSection'),
  'Updates is in the page'
)

// Search is the first child and pinned.
assert.deepEqual(scroll.props.stickyHeaderIndices, [0])
const firstChild = scroll.props.children.flat().find((c) => c && typeof c === 'object')
assert.ok(
  nodes(firstChild).some((n) => n.type === 'TextInput' && n.props.placeholder === 'Search settings'),
  'search box is the pinned first child'
)
// A fixed height clipped the top of the search text on a phone; it must grow with the font.
const searchStyle = styleOf(find(tree, (n) => n.type === 'TextInput' && n.props.placeholder === 'Search settings'))
assert.equal(searchStyle.height, undefined, 'search box has no fixed height')
assert.ok(searchStyle.minHeight >= 44, 'search box is at least 44px tall')

// Wide controls (theme cards, segmented buttons) stack under the label at full
// width. Beside the label they squeezed it to zero width and the row became a
// tall empty block on a phone (seen on a Redmi Note 10, 2026-12-01). Switch rows
// stay side by side.
const rowWith = (key) =>
  nodes(tree).find(
    (n) => n.type === 'View' && [n.props?.children].flat(Infinity).some((c) => c?.props?.entry?.key === key)
  )
assert.equal(styleOf(rowWith('appearance.theme')).flexDirection, 'column', 'theme row is stacked')
assert.equal(styleOf(rowWith('appearance.mode')).flexDirection, 'column', 'segmented mode row is stacked')
assert.equal(styleOf(rowWith('appearance.density')).flexDirection, 'column', 'every segmented row is stacked')
assert.equal(
  styleOf(rowWith('editor.spellcheck')).flexDirection,
  'row',
  'switch rows keep label and control side by side'
)

// Searching for something unrelated hides Profile and the account section.
find(tree, (n) => n.type === 'TextInput').props.onChangeText('spell')
tree = settings.render()
assert.ok(!nodes(tree).some((n) => n.type === 'AccountSection'), 'account hidden for unrelated query')
assert.ok(!nodes(tree).some((n) => n.props?.accessibilityLabel === 'Profile'), 'Profile hidden for unrelated query')
assert.ok(text(tree).includes('Spell check'), 'matching setting still shown')
find(tree, (n) => n.type === 'TextInput').props.onChangeText('devices')
tree = settings.render()
assert.ok(
  nodes(tree).some((n) => n.type === 'AccountSection'),
  'account shown when the query matches'
)

// ---------- Device kind icons ----------
const kindIcon = component('../src/components/DeviceKindIcon.tsx', { 'lucide-react-native': icons }, 'DeviceKindIcon')
assert.equal(kindIcon.render({ kind: 'desktop', color: 'c' }).type, 'Monitor')
assert.equal(kindIcon.render({ kind: 'server', color: 'c' }).type, 'Server')
assert.equal(kindIcon.render({ kind: 'phone', color: 'c' }).type, 'Smartphone')
assert.equal(kindIcon.render({ kind: undefined, color: 'c' }).type, 'Smartphone')

const account = component('../src/screens/AccountSection.tsx', {
  ...common,
  '../api': { call: async () => ({}) },
  '../account': {
    lastSeenText: () => 'Last seen',
    unnamedLabel: () => 'Unnamed',
    useAccountStatus: () => ({
      status: {
        phraseSaved: false,
        displayName: 'Alex',
        devices: [
          { deviceId: 'pc', name: 'Windows PC', kind: 'desktop', thisDevice: false },
          { deviceId: 'ph', name: 'My Phone', kind: 'phone', thisDevice: true }
        ]
      },
      refresh: async () => {}
    })
  },
  '../account/Reminder': { PhraseReminder: 'PhraseReminder' },
  '../components/DeviceKindIcon': { DeviceKindIcon: 'DeviceKindIcon' },
  '../account/ui': { Button: 'Button', Notice: 'Notice' },
  '../labels': { userMessage: String }
})
const accountTree = account.render()
const kinds = nodes(accountTree)
  .filter((n) => n.type === 'DeviceKindIcon')
  .map((n) => n.props.kind)
assert.deepEqual(kinds, ['desktop', 'phone'], 'each device row shows its own kind')
const renameRow = nodes(accountTree).find((n) => n.props?.label === 'Rename or remove a device')
assert.ok(renameRow, 'rename row present')
assert.equal(renameRow.props.icon.type, 'Pencil', 'rename row uses an edit icon, not a device icon')

// ---------- Reminder says "Save it now" once ----------
const reminderText = /export const PHRASE_REMINDER = "([^"]+)"/.exec(read('../src/account/index.ts'))?.[1]
assert.ok(reminderText, 'PHRASE_REMINDER found')
assert.doesNotMatch(reminderText, /save it now/i, 'reminder text leaves the call to action to the button')
const reminder = component(
  '../src/account/Reminder.tsx',
  {
    ...common,
    '../theme': { useTheme: () => theme },
    './index': { PHRASE_REMINDER: reminderText, dismissReminder: () => {} }
  },
  'PhraseReminder'
)
const reminderTree = reminder.render({ onSave() {} })
assert.equal(text(reminderTree).match(/Save it now/g)?.length, 1, '"Save it now" appears exactly once')
assert.ok(text(reminderTree).includes("can't be recovered"), 'reminder still explains the risk')

console.log('settings-layout OK')
