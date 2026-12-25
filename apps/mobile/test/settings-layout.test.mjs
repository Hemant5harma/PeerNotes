import assert from 'node:assert/strict'
import { register } from 'node:module'
import { component, nodes, find, text, read, flush } from './component-harness.mjs'
import { routedNames } from '../../../scripts/qa/route-coverage.mjs'

register('../../../packages/shared/test/ts-extension-loader.mjs', import.meta.url)
const schema = await import('@peernotes/shared/settings')
const palette = await import('@peernotes/shared/palette')
const custom = await import('@peernotes/shared/custom-theme')
const studio = await import('@peernotes/shared/theme-studio')
const tokens = await import('@peernotes/shared/tokens')
const formatToolbar = await import('@peernotes/shared/format-toolbar')
const { createUpdateStore } = await import('../src/updates/store.ts')

const theme = {
  colors: new Proxy({}, { get: (_, role) => String(role) }),
  elevation: { raised: {}, overlay: {} },
  accent: 'teal',
  family: 'default',
  variant: 'light'
}
const assignments = []
const calls = []
const share = []
let update = { status: { state: 'idle' }, available: { version: '0.1.1' }, enabled: true, lastCheck: null }
const profileUpdater = createUpdateStore({
  enabled: true,
  version: '0.1.0',
  initialize: async () => calls.push(['check']),
  get: (_key, fallback) => fallback,
  set: async () => {},
  now: () => 1234,
  fetchText: async (url) =>
    url.endsWith('.sig')
      ? 'a'.repeat(128)
      : JSON.stringify({
          app: 'mobile',
          version: '0.1.1',
          channel: 'stable',
          artifacts: [
            {
              platform: 'android-apk',
              url: 'https://github.com/Hemant5harma/PeerNotes/releases/download/v0.1.1/test.apk'
            }
          ]
        }),
  canDownload: async () => true,
  download: async () => 'file:///cache/test.apk',
  remove: async () => {},
  listDownloads: async () => [],
  verifyFeed: async () => {},
  verify: async () => {},
  install: async () => calls.push(['install'])
})
const status = {
  phraseSaved: false,
  displayName: 'Alex',
  devices: [
    { deviceId: 'pc', name: 'Windows PC', kind: 'desktop', thisDevice: false },
    { deviceId: 'ph', name: 'My Phone', kind: 'phone', thisDevice: true }
  ]
}
const values = new Map(Object.values(schema.settingsSchema).map((entry) => [entry.key, entry.default]))
const storeSetting = async (key, value) => {
  assignments.push([key, value])
  values.set(key, value)
}
const native = Object.fromEntries(
  ['View', 'Text', 'TextInput', 'TouchableOpacity', 'ScrollView', 'Switch', 'ActivityIndicator'].map((name) => [
    name,
    name
  ])
)
Object.assign(native, {
  StyleSheet: { create: (styles) => styles, hairlineWidth: 1 },
  Platform: { OS: 'android' },
  useColorScheme: () => 'light',
  Keyboard: { dismiss() {} },
  Alert: { alert: (...args) => calls.push(['alert', ...args]) },
  Share: {
    share: async (snapshot) => {
      share.push(snapshot)
    }
  }
})
let back
const navigation = []
let current = { name: 'settings', params: {} }
const nav = {
  useNav: () => ({
    current,
    pop: () => navigation.push(['pop']),
    push: (...args) => navigation.push(args)
  }),
  useBackHandler: (handler) => {
    back = handler
  }
}
const icons = new Proxy({}, { get: (_, key) => key })
const byCategory = new Map()
for (const entry of schema.settingsFor('mobile')) {
  if (!byCategory.has(entry.category)) byCategory.set(entry.category, [])
  byCategory.get(entry.category).push(entry)
}
const sync = [{ spaceId: 'family', name: 'Family', state: 'update-required' }]
const common = {
  'react-native': native,
  'react-native-safe-area-context': { SafeAreaView: 'SafeAreaView' },
  'lucide-react-native': icons,
  '../nav': nav,
  '../theme': { useTheme: () => theme },
  '../api': {
    call: async (...args) => {
      calls.push(args)
      return args[0] === 'sync.status' ? sync : {}
    }
  },
  '../account': {
    lastSeenText: () => 'Last seen',
    unnamedLabel: () => 'Unnamed',
    useAccountStatus: () => ({ status, refresh: async () => {}, error: null })
  },
  '../labels': { userMessage: String },
  '../hooks/useBackendEvent': { useBackendEvent() {} },
  '../components/DeviceKindIcon': { DeviceKindIcon: 'DeviceKindIcon' },
  '../account/Reminder': { PhraseReminder: 'PhraseReminder' },
  '../account/ui': { Button: 'Button', Notice: 'Notice' },
  '../foreground': { isBackgroundSyncEnabled: () => true, onBackgroundSyncEnabledChanged: () => () => {} },
  '../updates': {
    installedVersion: '0.1.0',
    useUpdates: () => update,
    updateResult: () => '',
    updates: {
      ...Object.fromEntries(['check', 'download', 'install'].map((action) => [action, () => calls.push([action])])),
      runRequiredUpdate: profileUpdater.runRequiredUpdate
    }
  },
  '../ai/AiSettings': { AiSettings: 'AiSettings' },
  '../settings': {
    useSetting: (key, fallback) => [values.get(key) ?? fallback, (value) => storeSetting(key, value)],
    useSettingsEntries: () => ({ byCategory }),
    getSetting: (key) => values.get(key),
    setSetting: storeSetting
  },
  '@peernotes/shared/settings': schema,
  '@peernotes/shared/format-toolbar': formatToolbar,
  '@peernotes/shared/tokens': tokens,
  '@peernotes/shared/palette': palette,
  '@peernotes/shared/custom-theme': custom,
  '@peernotes/shared/theme-studio': studio,
  './AccountSection': {
    __esModule: true,
    default: 'AccountSection',
    SettingsHeader: 'SettingsHeader',
    SettingsHeading: 'SettingsHeading',
    SettingsRow: 'SettingsRow',
    accountRows: [
      { id: 'account-logout', label: 'Log out of this device', description: 'Erase local notes from this phone' }
    ]
  },
  './Profile': {
    ProfileSyncRows: 'ProfileSyncRows',
    useProfileSync: () => ({ sync, syncError: null })
  }
}
const settingsFile = '../src/screens/Settings.tsx'
const styleOf = (node) => Object.assign({}, ...[node.props?.style].flat(Infinity).filter(Boolean))
const local = (name) => component(settingsFile, common, name, true)
const has = (tree, predicate) => nodes(tree).some(predicate)
const labelled = (tree, label) => find(tree, (node) => node.props?.accessibilityLabel === label)
const row = (tree, label) => find(tree, (node) => node.props?.label === label)
const header = (tree) => find(tree, (node) => node.type === 'SettingsHeader')
const search = (tree) => labelled(tree, 'Search settings')
const entries = (tree) => nodes(tree).flatMap((node) => node.props?.entry?.key ?? [])

const settings = component(settingsFile, common)
let tree = settings.render()
let scroll = find(tree, (node) => node.type === 'ScrollView')
assert.deepEqual(scroll.props.stickyHeaderIndices, [0])
assert.ok(nodes(scroll.props.children[0]).includes(search(tree)), 'search is pinned above the group rows')
assert.ok(styleOf(search(tree)).minHeight >= 48)
assert.equal(styleOf(search(tree)).height, undefined, 'search can grow with system text size')
assert.deepEqual(
  nodes(tree)
    .filter((node) => node.type === 'SettingsRow')
    .map((node) => node.props.label),
  [
    'Profile',
    'Account & devices',
    'Appearance',
    'Editor',
    'AI writing',
    'Devices & sync',
    'Privacy',
    'Updates',
    'About'
  ]
)
assert.equal(row(tree, 'Profile').props.value, 'Alex')
assert.equal(row(tree, 'Account & devices').props.value, '2 devices')
assert.equal(row(tree, 'Editor').props.value, 'Live')
assert.equal(row(tree, 'Updates').props.value, 'Stable')
update = { ...update, enabled: false }
values.set('updates.channel', 17)
assert.equal(row(settings.render(), 'Updates').props.value, 'Stable', 'a store build can open malformed Settings')
values.delete('updates.channel')
update = { ...update, enabled: true }
assert.equal(row(tree, 'About').props.value, '0.1.0')
assert.deepEqual(entries(tree), ['beta.penDrawing'], 'only the Android beta is a live form control at the root')
assert.ok(text(tree).includes('Beta'))
native.Platform.OS = 'ios'
assert.deepEqual(entries(settings.render()), [])
search(settings.render()).props.onChangeText('pen drawing')
assert.deepEqual(entries(settings.render()), [])
native.Platform.OS = 'android'
assert.deepEqual(entries(settings.render()), ['beta.penDrawing'])
search(settings.render()).props.onChangeText('')
assert.ok(!has(tree, (node) => node.type === 'AccountSection'))
for (const name of ['spaces', 'invite', 'noteInfo']) assert.equal(routedNames(read('../App.tsx')).has(name), false)

row(tree, 'Profile').props.onPress()
assert.deepEqual(navigation.pop(), ['profile'])

row(tree, 'Appearance').props.onPress()
tree = settings.render()
assert.equal(header(tree).props.title, 'Appearance')
assert.ok(!has(tree, (node) => node.type === 'TextInput'), 'page scroll has no root search field')
const themeKeys = ['appearance.theme', 'appearance.mode', 'appearance.accent']
assert.deepEqual(
  entries(tree),
  byCategory
    .get('Appearance')
    .filter((e) => !themeKeys.includes(e.key))
    .map((e) => e.key)
)
assert.ok(has(tree, (n) => n.type === 'LazyComponent'))
labelled(tree, 'Reset Appearance settings').props.onPress()
assert.deepEqual(
  assignments.splice(0).sort(),
  [...byCategory.get('Appearance'), schema.settingsSchema['appearance.accent']].map((e) => [e.key, e.default]).sort()
)
await flush()
header(tree).props.onBack()
assert.equal(header(settings.render()).props.title, 'Settings')

for (const [query, label, page, key] of [
  ['accent', 'Accent colour', 'Appearance', 'appearance.accent'],
  ['misspelled', 'Spell check', 'Editor', 'editor.spellCheck'],
  ['line spacing', 'Line spacing', 'Appearance', 'appearance.lineSpacing']
]) {
  search(settings.render()).props.onChangeText(query)
  tree = settings.render()
  assert.ok(!has(tree, (node) => node.props?.label === 'Profile'))
  row(tree, label).props.onPress()
  tree = settings.render()
  assert.equal(header(tree).props.title, page)
  const match = find(tree, (node) =>
    themeKeys.includes(key) ? node.type === 'LazyComponent' : node.props?.entry?.key === key
  )
  assert.equal(match.props.highlighted, true)
  scroll = find(tree, (node) => node.type === 'ScrollView')
  const jumps = []
  scroll.props.ref.current = { scrollTo: (position) => jumps.push(position) }
  match.props.onLayout({ nativeEvent: { layout: { y: 180 } } })
  assert.deepEqual(jumps, [{ y: 180, animated: false }])
  assert.equal(back(), true, 'hardware Back closes the result destination')
  assert.equal(header(settings.render()).props.title, 'Settings')
  assert.equal(search(settings.render()).props.value, query)
  assert.ok(row(settings.render(), label), 'search results remain visible')
  header(settings.render()).props.onBack()
  assert.equal(search(settings.render()).props.value, '')
}

search(settings.render()).props.onChangeText('log out')
row(settings.render(), 'Log out of this device').props.onPress()
tree = settings.render()
assert.equal(header(tree).props.title, 'Account & devices')
assert.equal(find(tree, (node) => node.type === 'AccountSection').props.target, 'account-logout')
header(tree).props.onBack()
assert.equal(header(settings.render()).props.title, 'Settings')
assert.equal(search(settings.render()).props.value, 'log out')
assert.ok(row(settings.render(), 'Log out of this device'))
assert.equal(back(), true)
assert.equal(search(settings.render()).props.value, '')
assert.equal(back(), false, 'hardware Back leaves an unfiltered root to the router')
header(settings.render()).props.onBack()
assert.deepEqual(navigation.pop(), ['pop'])

search(settings.render()).props.onChangeText('no such setting')
assert.match(text(settings.render()), /No settings match/)
labelled(settings.render(), 'Clear search').props.onPress()
assert.equal(search(settings.render()).props.value, '')
search(settings.render()).props.onChangeText('profile')
row(settings.render(), 'Profile').props.onPress()
assert.deepEqual(navigation.pop(), ['profile'])
assert.equal(search(settings.render()).props.value, 'profile')
assert.doesNotMatch(text(settings.render()), /No settings match/)
assert.equal(back(), true)
for (const page of ['Editor', 'AI writing', 'Devices & sync', 'Privacy', 'Updates', 'About']) {
  row(settings.render(), page).props.onPress()
  assert.equal(header(settings.render()).props.title, page)
  header(settings.render()).props.onBack()
}

row(settings.render(), 'Editor').props.onPress()
tree = settings.render()
assert.deepEqual(
  nodes(tree).flatMap((node) =>
    node.type === 'SettingsHeading'
      ? [text(node)]
      : (node.props?.entry?.key ?? (node.type === 'SettingsRow' ? node.props.label : []))
  ),
  [
    'While writing',
    'editor.spellCheck',
    'editor.showCursors',
    'editor.originalImages',
    'notes.confirmDelete',
    'editor.defaultView',
    'editor.newNote',
    'Writing tools',
    'Keyboard toolbar',
    'editor.typewriterScrolling',
    'editor.focusMode'
  ]
)
const defaultView = schema.settingsSchema['editor.defaultView']
const viewSegments = () => {
  const control = local('Control').render({ entry: defaultView })
  return local('Segments').render(control.props)
}
assert.equal(labelled(viewSegments(), 'Live').props.accessibilityState.checked, true)
const reading = labelled(viewSegments(), 'Reading')
assert.equal(reading.props.accessibilityRole, 'radio')
assert.ok(styleOf(reading).minHeight >= 48 && styleOf(reading).minWidth >= 48)
reading.props.onPress()
assert.deepEqual(assignments.pop(), ['editor.defaultView', 'reading'])
assert.equal(labelled(viewSegments(), 'Reading').props.accessibilityState.checked, true)

const toolbarRow = row(tree, 'Keyboard toolbar')
assert.equal(toolbarRow.props.detail, 'Reorder or hide tools')
toolbarRow.props.onPress()
assert.equal(header(settings.render()).props.title, 'Keyboard toolbar')
assert.equal(back(), true)
assert.equal(header(settings.render()).props.title, 'Editor')
header(settings.render()).props.onBack()
assert.equal(row(settings.render(), 'Editor').props.value, 'Reading')
search(settings.render()).props.onChangeText('reading')
assert.equal(row(settings.render(), 'Editor').props.detail, 'Reading')
assert.equal(back(), true)

search(settings.render()).props.onChangeText('reorder or hide')
row(settings.render(), 'Keyboard toolbar').props.onPress()
const toolbarMatch = row(settings.render(), 'Keyboard toolbar')
assert.equal(toolbarMatch.props.highlighted, true)
toolbarMatch.props.onPress()
header(settings.render()).props.onBack()
assert.equal(header(settings.render()).props.title, 'Editor')
assert.equal(back(), true)
assert.equal(header(settings.render()).props.title, 'Settings')
assert.equal(search(settings.render()).props.value, 'reorder or hide')
assert.equal(back(), true)
assert.equal(search(settings.render()).props.value, '')
assert.deepEqual(navigation, [], 'keyboard toolbar uses internal Settings navigation')

const toolbar = local('KeyboardToolbarPage')
const toolbarKey = schema.settingsSchema['editor.keyboardTools'].key
const toolSwitch = (label) => find(toolbar.render(), (node) => node.props?.label === 'Show ' + label)
const pressSwitch = (label) => labelled(local('SettingToggle').render(toolSwitch(label).props), 'Show ' + label)
const toolRows = () =>
  nodes(toolbar.render()).flatMap((node) => {
    if (node.type === 'SettingsHeading') return [text(node)]
    const label = node.props?.label
    return node.type === 'SettingsRow' || label?.startsWith('Show ') ? [label.replace(/^Show /, '')] : []
  })
assert.deepEqual(toolRows(), [
  'Insert',
  'Undo',
  'Redo',
  'Bold',
  'Italic',
  'Checklist',
  'Bullet list',
  'Heading',
  'Hide keyboard',
  'Overflow only',
  'Numbered list',
  'Outdent',
  'Indent',
  'Highlight',
  'Link',
  'Strike',
  'Inline code',
  'Quote',
  'Code block',
  'Photo'
])
assert.match(text(toolbar.render()), /Insert stays first/)
assert.equal(row(toolbar.render(), 'Insert').props.icon.type, 'Plus')
assert.equal(row(toolbar.render(), 'Hide keyboard').props.icon.type, 'KeyboardOff')
assert.equal(row(toolbar.render(), 'Insert').props.onPress, undefined)
assert.equal(row(toolbar.render(), 'Hide keyboard').props.onPress, undefined)

const move = (direction, label) => labelled(toolbar.render(), 'Move ' + direction + ' for ' + label)
assert.equal(move('up', 'Undo').props.disabled, true)
assert.equal(move('down', 'Heading').props.disabled, true)
move('up', 'Undo').props.onPress()
assert.deepEqual(assignments, [])
const down = move('down', 'Undo')
assert.equal(down.props.accessibilityRole, 'button')
assert.ok(styleOf(down).minHeight >= 48 && styleOf(down).minWidth >= 48)
down.props.onPress()
assert.deepEqual(assignments.pop(), [toolbarKey, ['redo', 'undo', 'bold', 'italic', 'checklist', 'bullet', 'heading']])
const undo = pressSwitch('Undo')
assert.equal(undo.props.accessibilityRole, 'switch')
assert.ok(styleOf(undo).minHeight >= 48 && styleOf(undo).minWidth >= 48)
assert.deepEqual(
  undo.props.accessibilityActions.map(({ name }) => name),
  ['moveUp', 'moveDown']
)
undo.props.onAccessibilityAction({ nativeEvent: { actionName: 'moveUp' } })
assert.deepEqual(assignments.pop(), [toolbarKey, formatToolbar.DEFAULT_KEYBOARD_TOOLS])

pressSwitch('Undo').props.onPress()
assert.deepEqual(assignments.pop(), [toolbarKey, ['redo', 'bold', 'italic', 'checklist', 'bullet', 'heading']])
assert.equal(toolRows().indexOf('Undo'), toolRows().indexOf('Overflow only') + 1)
assert.equal(pressSwitch('Undo').props.accessibilityState.checked, false)
assert.ok(!has(toolbar.render(), (node) => node.props?.accessibilityLabel === 'Move up for Undo'))
pressSwitch('Undo').props.onPress()
assert.deepEqual(assignments.pop(), [toolbarKey, ['redo', 'bold', 'italic', 'checklist', 'bullet', 'heading', 'undo']])

values.set(toolbarKey, ['hide', 'photo', 'photo', 'missing'])
assert.deepEqual(toolRows().slice(0, 4), ['Insert', 'Photo', 'Hide keyboard', 'Overflow only'])
pressSwitch('Photo').props.onPress()
assert.deepEqual(assignments.pop(), [toolbarKey, []])
assert.deepEqual(toolRows().slice(0, 3), ['Insert', 'Hide keyboard', 'Overflow only'])
const resetToolbar = labelled(toolbar.render(), 'Reset to default')
assert.ok(styleOf(resetToolbar).minHeight >= 48 && styleOf(resetToolbar).minWidth >= 48)
resetToolbar.props.onPress()
assert.deepEqual(assignments.pop(), [toolbarKey, formatToolbar.DEFAULT_KEYBOARD_TOOLS])

row(settings.render(), 'Devices & sync').props.onPress()
tree = settings.render()
assert.ok(!entries(tree).includes('sync.backgroundSync'))
assert.ok(!has(tree, (node) => ['Windows PC', 'My Phone'].includes(node.props?.label)))
row(tree, 'Keep syncing in the background').props.onPress()
assert.deepEqual(navigation.pop(), ['devices'])
header(tree).props.onBack()
search(settings.render()).props.onChangeText('mobile data')
row(settings.render(), 'Download over mobile data').props.onPress()
assert.equal(header(settings.render()).props.title, 'Updates')
assert.equal(find(settings.render(), (node) => node.props?.target === 'update-data').props.target, 'update-data')
assert.equal(back(), true)
assert.equal(header(settings.render()).props.title, 'Settings')
assert.equal(search(settings.render()).props.value, 'mobile data')
assert.equal(back(), true)
assert.equal(search(settings.render()).props.value, '')

const rootRoute = current
row(settings.render(), 'Account & devices').props.onPress()
current = { name: 'settings', params: { page: 'updates' } }
assert.equal(
  header(settings.render()).props.title,
  'Updates',
  'a Settings deep link can open over another Settings page'
)
current = rootRoute
assert.equal(header(settings.render()).props.title, 'Account & devices', 'Back restores the earlier Settings page')
header(settings.render()).props.onBack()
current = { name: 'settings', params: { page: 'ai' } }
assert.equal(header(settings.render()).props.title, 'AI writing')
assert.ok(find(settings.render(), (node) => node.type === 'AiSettings'))
current = { name: 'settings', params: { page: 'account' } }
assert.equal(header(settings.render()).props.title, 'Account & devices')
current = rootRoute

const controls = local('Control')
const rowLayout = local('SettingRow')
for (const [key, direction] of [
  ['appearance.theme', 'column'],
  ['appearance.mode', 'column'],
  ['appearance.writingFont', 'column'],
  ['editor.spellCheck', 'row']
]) {
  assert.equal(styleOf(rowLayout.render({ entry: schema.settingsSchema[key] })).flexDirection, direction)
}
const spell = labelled(
  local('SettingToggle').render(
    find(
      controls.render({ entry: schema.settingsSchema['editor.spellCheck'] }),
      (node) => node.props?.label === 'Spell check'
    ).props
  ),
  'Spell check'
)
assert.equal(spell.props.accessibilityRole, 'switch')
assert.ok(styleOf(spell).minHeight >= 48 && styleOf(spell).minWidth >= 48)
spell.props.onPress()
assert.deepEqual(assignments.pop(), ['editor.spellCheck', false])

const gallery = component('../src/screens/ThemeGallery.tsx', common)
let galleryTree = gallery.render({})
gallery.effects()
const cards = (tree) => nodes(tree).filter((n) => n.props?.accessibilityLabel?.startsWith('Select theme '))
assert.equal(cards(galleryTree).length, 4)
labelled(galleryTree, 'Expand preview').props.onPress()
assert.match(text(gallery.render({})), /Book the train/)
labelled(gallery.render({}), 'Collapse preview').props.onPress()
labelled(galleryTree, 'Dark').props.onPress()
galleryTree = gallery.render({})
labelled(galleryTree, 'Select theme Harbour').props.onPress()
labelled(gallery.render({}), 'See all').props.onPress()
galleryTree = gallery.render({})
assert.equal(cards(galleryTree).length, palette.themeFamilyList.length)
assert.equal(cards(galleryTree).filter((n) => n.props.accessibilityState.checked).length, 1)
assert.ok(cards(galleryTree).every((n) => styleOf(n).minHeight >= 48))
labelled(galleryTree, 'Create theme').props.onPress()
galleryTree = gallery.render({})
labelled(galleryTree, 'Choose Sidebar colour').props.onPress()
labelled(gallery.render({}), 'Dusk Sidebar colour').props.onPress()
assert.equal(
  labelled(gallery.render({}), 'Sidebar hex colour').props.value,
  palette.resolveVariant('dusk', 'dark').paper2
)
labelled(galleryTree, 'Text hex colour').props.onChangeText('#162526')
assert.ok(labelled(gallery.render({}), 'Save & apply').props.disabled)
labelled(gallery.render({}), 'Fix contrast').props.onPress()
assert.equal(labelled(gallery.render({}), 'Save & apply').props.disabled, false)
labelled(gallery.render({}), 'Cancel').props.onPress()
assert.deepEqual(assignments.splice(0), [], 'previews and cancelled drafts do not write')
labelled(gallery.render({}), 'Select theme Clay').props.onPress()
labelled(gallery.render({}), 'Apply theme').props.onPress()
await flush()
assert.deepEqual(assignments.splice(0), [['appearance.theme', 'clay']])

const updatesPage = local('UpdatesPage')
const updateProps = { scroll: { current: null }, onTargetLayout() {}, onContentSizeChange() {} }
const updateTree = updatesPage.render(updateProps)
const updateScroll = find(updateTree, (node) => node.type === 'ScrollView')
assert.equal(row(updateScroll, 'Installed version').props.value, '0.1.0')
assert.match(text(updateScroll), /Beta gets new versions earlier, with less testing/)
assert.match(text(updateScroll), /Last checked: Never/)
find(updateScroll, (node) => node.props?.label === 'Channel').props.select('beta')
find(updateScroll, (node) => node.props?.label === 'Check for updates automatically').props.select(false)
find(updateScroll, (node) => node.props?.label === 'Download over mobile data').props.select(true)
assert.deepEqual(assignments.splice(0), [
  ['updates.channel', 'beta'],
  ['updates.autoCheck', false],
  ['updates.mobileData', true]
])
labelled(updateTree, 'Check for updates').props.onPress()
assert.deepEqual(calls.pop(), ['check'])
const download = labelled(updateTree, 'Download update')
assert.ok(!nodes(updateScroll).includes(download), 'actions sit below the scrollable updater settings')
download.props.onPress()
assert.deepEqual(calls.pop(), ['download'])
assert.ok(styleOf(download).minHeight >= 48)
update = { ...update, status: { state: 'downloading', percent: 48 } }
const downloading = updatesPage.render(updateProps)
assert.equal(labelled(downloading, 'Check for updates').props.disabled, true)
assert.equal(labelled(downloading, 'Download update').props.accessibilityValue.now, 48)
update = { ...update, status: { state: 'ready' } }
labelled(updatesPage.render(updateProps), 'Install update').props.onPress()
assert.deepEqual(calls.pop(), ['install'])
update = { ...update, enabled: false }
assert.match(text(updatesPage.render(updateProps)), /managed by your app store/)
assert.ok(!has(updatesPage.render(updateProps), (node) => node.props?.accessibilityLabel === 'Check for updates'))
update = { ...update, enabled: true, status: { state: 'idle' } }

const stepper = local('NumberStepper')
for (const key of ['appearance.mobileTextSize', 'appearance.lineSpacing', 'appearance.margins']) {
  const entry = schema.settingsSchema[key]
  const changed = []
  const stops = entry.allowedValues
  const step = stepper.render({ entry, value: stops[0], select: (value) => changed.push(value) })
  assert.equal(labelled(step, 'Decrease ' + entry.label).props.disabled, true)
  labelled(step, 'Increase ' + entry.label).props.onPress()
  assert.equal(changed[0], stops[1])
  const max = stepper.render({ entry, value: stops.at(-1), select: (value) => changed.push(value) })
  assert.equal(labelled(max, 'Increase ' + entry.label).props.disabled, true)
  labelled(max, 'Decrease ' + entry.label).props.onPress()
  assert.equal(changed[1], stops.at(-2))
}

const privacy = local('PrivacyDetails')
const privacyProps = { onTargetLayout() {} }
labelled(privacy.render(privacyProps), 'View diagnostics').props.onPress()
assert.match(text(privacy.render(privacyProps)), /PeerNotes 0\.1\.0/)
row(privacy.render(privacyProps), 'Export diagnostics').props.onPress()
assert.match(share[0].message, /Platform · Android/)
assert.doesNotMatch(share[0].message, /Alex|Windows PC|My Phone/)

const accountFile = '../src/screens/AccountSection.tsx'
const kindIcon = component('../src/components/DeviceKindIcon.tsx', { 'lucide-react-native': icons }, 'DeviceKindIcon')
assert.equal(kindIcon.render({ kind: 'desktop', color: 'c' }).type, 'Monitor')
assert.equal(kindIcon.render({ kind: 'server', color: 'c' }).type, 'Server')
assert.equal(kindIcon.render({ kind: 'phone', color: 'c' }).type, 'Smartphone')
assert.equal(kindIcon.render({ kind: undefined, color: 'c' }).type, 'Smartphone')

const account = component(accountFile, common)
const accountProps = { status, refresh: async () => {}, target: 'account-logout', onTargetLayout() {} }
const accountTree = account.render(accountProps)
assert.ok(!has(accountTree, (node) => ['Windows PC', 'My Phone'].includes(node.props?.label)))
row(accountTree, 'Rename or remove a device').props.onPress()
assert.deepEqual(navigation.pop(), ['devices'])
assert.equal(row(accountTree, 'Log out of this device').props.highlighted, true)
assert.equal(row(accountTree, 'Log out of this device').props.onLayout, accountProps.onTargetLayout)
find(accountTree, (node) => node.type === 'PhraseReminder').props.onSave()
assert.deepEqual(navigation.pop(), ['phrase'])
row(accountTree, 'Log out of this device').props.onPress()
assert.deepEqual(navigation.pop(), ['logout'])
assert.ok(
  !has(
    account.render({ ...accountProps, status: { ...status, hasAccountKey: false } }),
    (node) => node.props?.label === 'Remove the account key from this device'
  )
)

const reminderText = /export const PHRASE_REMINDER = "([^"]+)"/.exec(read('../src/account/index.ts'))?.[1]
assert.ok(reminderText, 'PHRASE_REMINDER found')
assert.doesNotMatch(reminderText, /save it now/i)
const reminder = component(
  '../src/account/Reminder.tsx',
  {
    ...common,
    './index': { PHRASE_REMINDER: reminderText, dismissReminder() {} }
  },
  'PhraseReminder'
)
const reminderTree = reminder.render({ onSave() {} })
assert.equal(text(reminderTree).match(/Save it now/g)?.length, 1)
assert.ok(text(reminderTree).includes("can't be recovered"))

const profile = component('../src/screens/Profile.tsx', common)
const profileTree = profile.render()
assert.deepEqual(
  nodes(profileTree)
    .filter((node) => node.type === 'SettingsHeading')
    .map(text),
  ['Your name', 'Your devices', 'Recovery phrase', 'Sync']
)
assert.ok(!has(profileTree, (node) => ['Windows PC', 'My Phone'].includes(node.props?.label)))
row(profileTree, 'Account & devices').props.onPress()
assert.deepEqual(navigation.pop(), ['settings', { page: 'account' }])
row(profileTree, 'Not saved yet').props.onPress()
assert.deepEqual(navigation.pop(), ['phrase'])
labelled(profileTree, 'Change your name').props.onPress()
const name = labelled(profile.render(), 'Your name')
assert.equal(name.props.maxLength, 60)
name.props.onChangeText('  Sam  ')
labelled(profile.render(), 'Your name').props.onSubmitEditing()
profile.effects()
await flush()
assert.ok(calls.some(([method, args]) => method === 'account.profile.set' && args.displayName === 'Sam'))
const profileSync = find(profile.render(), (node) => node.props?.sync === sync)
const synced = component('../src/screens/Profile.tsx', common, 'ProfileSyncRows').render(profileSync.props)
assert.equal(row(synced, 'Family').props.detail, 'Update required')
const syncAction = component('../src/screens/Profile.tsx', common, 'SyncUpdateAction', true)
await labelled(syncAction.render(), 'Update to keep syncing this space').props.onPress()
assert.deepEqual(navigation.pop(), ['settings', { page: 'updates' }])
assert.deepEqual(calls.pop(), ['check'])
assert.equal(profileUpdater.getSnapshot().status.state, 'ready')
await labelled(syncAction.render(), 'Update to keep syncing this space').props.onPress()
assert.deepEqual(calls.pop(), ['install'])
assert.deepEqual(navigation, [])
labelled(profile.render(), 'Change your name').props.onPress()
profile.render()
assert.equal(back(), true)
assert.ok(!has(profile.render(), (node) => node.type === 'TextInput'))

console.log('settings-layout OK')
