// Group 4 regressions: run the actual screens with controlled RPCs and native UI.
import assert from 'node:assert/strict'
import { component, nodes, find, text, flush, compile, read } from './component-harness.mjs'

class ApiError extends Error {
  constructor(code) {
    super(code)
    this.code = code
  }
}
const labels = {}
new Function('require', 'exports', compile(read('../src/labels.ts')))(() => ({ ApiError }), labels)
const { userMessage, errorMessages } = labels
for (const code of [
  'WRONG_CODE_TYPE',
  'OWNER_PROTECTED',
  'OWNER_ONLY',
  'LAST_ADMIN',
  'ALREADY_MEMBER',
  'DEVICE_CAP',
  'NOT_ADMIN',
  'NOT_READY'
]) {
  assert.equal(userMessage(new ApiError(code)), errorMessages[code])
  assert.ok(errorMessages[code])
}
assert.ok(errorMessages.LAST_ADMIN.includes('Only the owner'))

const theme = { colors: new Proxy({}, { get: () => 'theme-color' }), elevation: { raised: {}, overlay: {} } }
const alerts = []
const appState = { currentState: 'active', addEventListener: () => ({ remove() {} }) }
const native = {
  View: 'View',
  Text: 'Text',
  TextInput: 'TextInput',
  TouchableOpacity: 'TouchableOpacity',
  ScrollView: 'ScrollView',
  ActivityIndicator: 'ActivityIndicator',
  Modal: 'Modal',
  KeyboardAvoidingView: 'KeyboardAvoidingView',
  Platform: { OS: 'android' },
  StyleSheet: { create: (s) => s, hairlineWidth: 1 },
  AppState: appState,
  Alert: { alert: (...args) => alerts.push(args) },
  Share: { share: async () => {} }
}
const ui = Object.fromEntries(['Screen', 'Header', 'Body', 'Title', 'Button', 'Notice'].map((name) => [name, name]))
const nav = {
  current: { name: 'members', params: { spaceId: 'team', spaceName: 'Team' } },
  push() {},
  pop() {},
  reset() {}
}
const events = {}
const common = {
  '../updates/useDeviceVersions': { useDeviceVersions: () => [] },
  '../components/DeviceKindIcon': { DeviceKindIcon: 'DeviceKindIcon' },
  '../updates/UpdateRequired': { __esModule: true, default: 'UpdateRequired' },
  'react-native': native,
  'react-native-safe-area-context': { SafeAreaView: 'SafeAreaView', useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) },
  'lucide-react-native': {},
  '../theme': { useTheme: () => theme },
  '../labels': { userMessage },
  '../canWrite': { canWrite: (space) => space?.writable === true },
  '../newNote': {},
  '../account/ui': ui,
  './RecoveryPhrase': { RecoveryWords: 'RecoveryWords' },
  './AccountSection': {
    SettingsHeading: 'SettingsHeading',
    SettingsHeader: 'SettingsHeader',
    SettingsRow: 'SettingsRow'
  },
  '../settings': { useSetting: () => [true, async () => {}] },
  '../foreground': {
    isBackgroundSyncEnabled: () => true,
    onBackgroundSyncEnabledChanged: () => () => {}
  },
  '../hooks/useBackendEvent': {
    useBackendEvent: (name, cb) => {
      events[name] = cb
    }
  },
  '../nav': { useNav: () => nav, useBackHandler() {} },
  '@peernotes/shared/logout': { stopSyncingParams: (deviceId, erase) => ({ deviceId, erase }) },
  'expo-sharing': { shareAsync: async () => {} },
  'expo-document-picker': { getDocumentAsync: async () => ({ canceled: true }) },
  'expo-file-system': {
    Paths: { cache: 'cache:' },
    File: class {
      constructor(uri) {
        this.uri = uri
      }
    }
  }
}
const button = (tree, label) =>
  find(
    tree,
    (n) =>
      (n.type === 'Button' && n.props.label === label) ||
      (n.type === 'TouchableOpacity' && (n.props.accessibilityLabel === label || text(n) === label))
  )
const hasButton = (tree, label) =>
  nodes(tree).some(
    (n) =>
      (n.type === 'Button' && n.props.label === label) ||
      (n.type === 'TouchableOpacity' && (n.props.accessibilityLabel === label || text(n) === label))
  )
const press = async (tree, label) => {
  button(tree, label).props.onPress()
  await flush()
}
const noticeText = (tree) =>
  nodes(tree)
    .filter((n) => n.type === 'Notice')
    .map((n) => n.props.text)
    .join(' ')
const person = (personId, role, extra = {}) => ({ personId, displayName: personId, role, status: 'active', ...extra })
const link = { linkId: 'code-1', code: '1234 5678', expires: Date.now() + 600000, role: 'editor' }
const phraseMocks = {
  PhraseInput: 'PhraseInput',
  PhraseWords: 'PhraseWords',
  emptyWords: () => Array(24).fill(''),
  completeWords: (w) => (w.length === 24 ? w : null)
}

{
  const account = {}
  new Function('require', 'exports', compile(read('../src/account/index.ts')))(() => ({}), account)
  assert.match(account.PHRASE_REMINDER, /account/)
  assert.doesNotMatch(account.PHRASE_REMINDER, /notes/)
}

// Settings labels and device actions use the account flow's wording and RPCs.
{
  const status = {
    displayName: 'Alex',
    phraseSaved: true,
    devices: [
      { deviceId: 'local', name: 'Phone', thisDevice: true },
      { deviceId: 'remote', name: 'Mac', thisDevice: false }
    ]
  }
  const account = {
    useAccountStatus: () => ({ status, error: null, refresh: async () => {} }),
    unnamedLabel: () => 'Unnamed',
    lastSeenText: () => 'This device'
  }
  const calls = []
  const api = {
    call: async (method, params) => {
      calls.push({ method, params })
      return {}
    }
  }
  const settings = component('../src/screens/AccountSection.tsx', {
    ...common,
    '../api': api,
    '../account': account,
    '../account/Reminder': { PhraseReminder: 'PhraseReminder' }
  })
  const settingsTree = settings.render({ status, refresh: async () => {} })
  assert.ok(
    text(settingsTree).includes(
      'Add and manage your own devices. Never use this to give someone else access — share a space instead.'
    )
  )
  assert.equal(find(settingsTree, (n) => n.props?.label === 'Add a device').props.label, 'Add a device')
  const devices = component('../src/screens/Devices.tsx', { ...common, '../api': api, '../account': account })
  const deviceTree = devices.render()
  assert.deepEqual(
    nodes(deviceTree)
      .filter((node) => node.type?.name === 'DeviceRow')
      .map((node) => node.props.device.name),
    ['Phone', 'Mac']
  )
  assert.equal(nodes(deviceTree).filter((node) => node.type?.name === 'BackgroundSync').length, 1)
  const destinations = {
    'Add a device': 'linkDevice',
    'View recovery phrase': 'phrase',
    'Log out of this device': 'logout'
  }
  const pushed = []
  const push = nav.push
  nav.push = (route) => pushed.push(route)
  for (const label of Object.keys(destinations)) {
    find(deviceTree, (n) => n.type?.name === 'DeviceAction' && n.props.label === label).props.onPress()
  }
  nav.push = push
  assert.deepEqual(pushed, Object.values(destinations))
  const local = component(
    '../src/screens/Devices.tsx',
    { ...common, '../api': api, '../account': account },
    'DeviceRow',
    true
  )
  const remote = component(
    '../src/screens/Devices.tsx',
    { ...common, '../api': api, '../account': account },
    'DeviceRow',
    true
  )
  const localProps = find(deviceTree, (n) => n.type?.name === 'DeviceRow' && n.props.device.thisDevice).props
  const remoteProps = find(deviceTree, (n) => n.type?.name === 'DeviceRow' && !n.props.device.thisDevice).props
  const openOptions = (harness, props, label) => {
    find(harness.render(props), (n) => n.props.accessibilityLabel === 'Options for ' + label).props.onPress()
    return harness.render(props)
  }
  const localMenu = openOptions(local, localProps, 'Phone')
  assert.ok(nodes(localMenu).some((n) => n.props.accessibilityLabel === 'Rename device Phone'))
  assert.equal(
    nodes(localMenu).some((n) => n.props.accessibilityLabel === 'Remove device Phone'),
    false
  )
  const removeMac = () =>
    find(
      openOptions(remote, remoteProps, 'Mac'),
      (n) => n.props.accessibilityLabel === 'Remove device Mac'
    ).props.onPress()
  removeMac()
  assert.ok(alerts.at(-1)[1].includes("Mac will stop receiving new changes and can't send you edits."))
  assert.ok(alerts.at(-1)[1].includes('If it was lost or stolen, treat your notes as exposed.'))
  assert.ok(alerts.at(-1)[1].includes('erases its notes the next time it connects'))
  alerts
    .at(-1)[2]
    .find((b) => b.text === 'Remove and erase')
    .onPress()
  await flush()
  assert.deepEqual(calls.at(-1), { method: 'account.stopSyncing', params: { deviceId: 'remote', erase: true } })
  removeMac()
  alerts
    .at(-1)[2]
    .find((b) => b.text === 'Remove only')
    .onPress()
  await flush()
  assert.deepEqual(calls.at(-1), { method: 'account.stopSyncing', params: { deviceId: 'remote', erase: false } })
  assert.ok(
    nodes(settingsTree).some((n) => n.props?.label === 'Log out of this device'),
    'settings offers log out'
  )
  find(remote.render(remoteProps), (n) => n.props?.accessibilityLabel === 'Rename Mac').props.onPress()
  let tree = remote.render(remoteProps)
  find(tree, (n) => n.type === 'TextInput').props.onChangeText('Office Mac')
  const input = find(remote.render(remoteProps), (n) => n.type === 'TextInput')
  input.props.onSubmitEditing()
  input.props.onBlur()
  await flush()
  assert.deepEqual(calls.at(-1), {
    method: 'account.device.rename',
    params: { deviceId: 'remote', name: 'Office Mac' }
  })
  assert.equal(calls.filter(({ method }) => method === 'account.device.rename').length, 1)
}

// Devices updates the shared background preference and follows the effective service state.
{
  let changeEffective
  let preference = true
  const toggle = component(
    '../src/screens/Devices.tsx',
    {
      ...common,
      '../api': {},
      '../account': {},
      '../settings': {
        useSetting: (key) => {
          assert.equal(key, 'sync.backgroundSync')
          return [
            preference,
            async (next) => {
              preference = next
            }
          ]
        }
      },
      '../foreground': {
        isBackgroundSyncEnabled: () => true,
        onBackgroundSyncEnabledChanged: (listener) => {
          changeEffective = listener
          return () => {}
        }
      }
    },
    'BackgroundSync',
    true
  )
  const switchIn = (tree) => find(tree, (n) => n.props.accessibilityRole === 'switch')
  let tree = toggle.render()
  toggle.effects()
  assert.equal(switchIn(tree).props.accessibilityState.checked, true)
  assert.ok(text(tree).includes('Background sync is on'))
  await switchIn(tree).props.onPress()
  assert.equal(preference, false)
  changeEffective(false)
  tree = toggle.render()
  assert.equal(switchIn(tree).props.accessibilityState.checked, false)
  assert.ok(text(tree).includes('Background sync is off'))
}

{
  const settings = component(
    '../src/screens/Settings.tsx',
    {
      ...common,
      '@peernotes/shared/tokens': {},
      '@peernotes/shared/settings': { settingsSchema: {} },
      '@peernotes/shared/format-toolbar': {},
      '@peernotes/shared/palette': {},
      '@peernotes/shared/custom-theme': {},
      '../account': {},
      '../updates': {},
      './Profile': { useProfileSync: () => ({}) },
      '../ai/AiSettings': { AiSettings: 'AiSettings' }
    },
    'SyncDetails',
    true
  )
  const row = find(settings.render(), (n) => n.type === 'SettingsRow' && n.props.label === 'Background sync')
  assert.match(row.props.detail, /^On.*may pause/)
}

// A failed own-device code leaves an explicit Retry rather than a spinner.
{
  let attempt = 0
  const calls = []
  const screen = component('../src/screens/LinkDevice.tsx', {
    ...common,
    'react-native-qrcode-svg': { __esModule: true, default: 'QRCode' },
    'expo-clipboard': { setStringAsync: async () => {} },
    '../qr': { LINK_QR_PREFIX: 'peernotes://link?c=' },
    '../api': {
      call: async (method, params) => {
        calls.push({ method, params })
        if (method === 'account.link.create' && ++attempt === 1) throw new ApiError('NOT_READY')
        return link
      }
    }
  })
  screen.render()
  const cleanup = screen.effects()
  await flush()
  let tree = screen.render()
  assert.ok(noticeText(tree).includes(errorMessages.NOT_READY))
  await press(tree, 'Retry')
  tree = screen.render()
  assert.ok(text(tree).includes(link.code))
  assert.equal(find(tree, (n) => n.type === 'Header').props.title, 'Add a device')
  assert.ok(hasButton(tree, 'Cancel'))
  await press(tree, 'Copy')
  assert.ok(hasButton(screen.render(), 'Copied'))
  cleanup.forEach((fn) => fn())
  await flush()
  assert.equal(calls.at(-1).method, 'link.cancel')
}

// Phrase RPC never runs before successful authentication, including cancellation,
// a native failure and a successful unlock after the screen was already closed.
for (const outcome of ['ok', 'cancelled', 'failed', 'unmounted', 'background']) {
  let finishAuth
  const calls = []
  const words = Array(24).fill('secret')
  const screen = component('../src/screens/RecoveryPhrase.tsx', {
    ...common,
    '../api': {
      ApiError,
      call: async (method) => {
        calls.push(method)
        return method === 'account.verifyPhrase' ? { ok: true } : { words }
      }
    },
    '../account': { useAccountStatus: () => ({ status: { phraseSaved: false }, refresh: async () => {} }) },
    '../account/phrase': phraseMocks,
    '../account/deviceAuth': {
      useBlockScreenCapture() {},
      requireDeviceAuth: () =>
        new Promise((resolve, reject) => {
          finishAuth = { resolve, reject }
        })
    }
  })
  const tree = screen.render()
  const cleanup = screen.effects()
  button(tree, 'Show my recovery phrase').props.onPress()
  assert.deepEqual(calls, [])
  if (outcome === 'unmounted') cleanup.forEach((fn) => fn())
  if (outcome === 'background') appState.currentState = 'background'
  if (outcome === 'failed') finishAuth.reject(new Error('native failure'))
  else finishAuth.resolve(outcome === 'cancelled' ? 'cancelled' : 'ok')
  await flush()
  const shown = nodes(screen.render()).some((n) => n.type?.name === 'RecoveryWords' && n.props.words[0] === 'secret')
  assert.equal(shown, outcome === 'ok', outcome)
  assert.equal(calls.includes('account.showPhrase'), outcome === 'ok' || outcome === 'background')
  if (outcome === 'ok') {
    await press(screen.render(), "I've written it down")
    find(screen.render(), (n) => n.type === 'PhraseInput').props.onChange(words)
    await press(screen.render(), 'Check phrase')
    assert.match(
      noticeText(screen.render()),
      /recover your account.*another device or your own server that still has them/
    )
  }
  appState.currentState = 'active'
}

// Once authenticated, a late phrase response must not redisplay words after a
// background/foreground round trip has already hidden the screen.
{
  let onState
  let release
  const screen = component('../src/screens/RecoveryPhrase.tsx', {
    ...common,
    'react-native': {
      ...native,
      AppState: {
        currentState: 'active',
        addEventListener: (_name, cb) => {
          onState = cb
          return { remove() {} }
        }
      }
    },
    '../api': {
      ApiError,
      call: () =>
        new Promise((resolve) => {
          release = resolve
        })
    },
    '../account': { useAccountStatus: () => ({ status: { phraseSaved: true }, refresh: async () => {} }) },
    '../account/phrase': phraseMocks,
    '../account/deviceAuth': { useBlockScreenCapture() {}, requireDeviceAuth: async () => 'ok' }
  })
  const tree = screen.render()
  screen.effects()
  await press(tree, 'Show my recovery phrase')
  onState('background')
  onState('active')
  release({ words: ['secret'] })
  await flush()
  assert.equal(
    nodes(screen.render()).some((n) => n.type?.name === 'RecoveryWords'),
    false
  )
}

// Profile save refusals stay visible and editing remains available for retry.
{
  const screen = component('../src/screens/Profile.tsx', {
    ...common,
    '../updates': {
      installedVersion: '0.1.0',
      useUpdates: () => ({}),
      updates: {}
    },
    '../api': {
      call: async (method) => {
        if (method === 'account.profile.set') throw new ApiError('NOT_READY')
        return []
      }
    },
    '../account': {
      useAccountStatus: () => ({
        status: { displayName: 'Alex', devices: [], phraseSaved: true },
        error: null,
        refresh: async () => {}
      }),
      unnamedLabel: () => 'Unnamed'
    }
  })
  let tree = screen.render()
  find(tree, (n) => n.props?.accessibilityLabel === 'Change your name').props.onPress()
  tree = screen.render()
  find(tree, (n) => n.type === 'TextInput').props.onChangeText('Sam')
  await press(screen.render(), 'Save')
  tree = screen.render()
  assert.ok(text(tree).includes(errorMessages.NOT_READY))
  assert.ok(hasButton(tree, 'Save'))
}

// Role table, device counts and management permissions for every viewer role.
const memberUpdates = []
for (const viewer of ['owner', 'admin', 'editor', 'viewer']) {
  const persons = [
    person('Owner', 'admin', { owner: true, isMe: viewer === 'owner' }),
    person('Admin', 'admin', { isMe: viewer === 'admin' }),
    person('Editor', 'editor', { isMe: viewer === 'editor' }),
    person('Viewer', 'viewer', { isMe: viewer === 'viewer' })
  ]
  const calls = []
  const screen = component('../src/screens/Members.tsx', {
    ...common,
    '../account': { unnamedLabel: () => 'Unnamed' },
    './Invite': { InviteCode: 'InviteCode' },
    '../components/DeleteSpaceModal': { DeleteSpaceModal: 'DeleteSpaceModal' },
    '../confirm': { confirmLeaveSpace() {} },
    '../spaceActions': { PENDING_REMOVAL_MESSAGE: 'Pending' },
    '../api': {
      call: async (method, params) => {
        calls.push(method)
        if (method === 'member.update') memberUpdates.push(params)
        if (method === 'members.list')
          return {
            persons,
            devices: persons.flatMap((p) => [
              { person: p.personId, status: 'active' },
              { person: p.personId, status: 'removed' }
            ])
          }
        if (method === 'member.update' || method === 'member.remove') throw new ApiError('OWNER_ONLY')
        return [{ spaceId: 'team', name: 'Team', kind: 'shared' }]
      }
    }
  })
  screen.render()
  screen.effects()
  await flush()
  const tree = screen.render()
  assert.equal(hasButton(tree, 'Delete space'), viewer === 'owner')
  assert.equal(hasButton(tree, 'Leave space'), viewer !== 'owner')
  assert.equal(hasButton(tree, 'Invite someone'), viewer === 'owner' || viewer === 'admin')
  assert.equal(calls.includes('link.create'), false)
  assert.equal(nodes(tree).filter((n) => n.type?.name === 'MemberSummary' && n.props.deviceCount === 1).length, 4)
  assert.equal(/online|presence/i.test(text(tree)), false)
  await press(tree, 'What each role can do')
  assert.ok(text(screen.render()).includes("Owner: Everything, can't be removed"))
  assert.ok(text(screen.render()).includes('Editor: Edit notes and folders'))

  if (hasButton(tree, 'Invite someone')) {
    await press(tree, 'Invite someone')
    const invite = screen.render()
    assert.equal(find(invite, (n) => n.type === 'Header').props.title, 'Invite someone')
    assert.equal(find(invite, (n) => n.type === 'InviteCode').props.spaceId, 'team')
    find(invite, (n) => n.type === 'Header').props.onBack()
    await flush()
    assert.equal(find(screen.render(), (n) => n.type === 'Header').props.title, 'Share & members')
  }

  for (const p of persons) {
    const canChange =
      ['owner', 'admin'].includes(viewer) && !p.owner && (p.role !== 'admin' || viewer === 'owner' || p.isMe)
    const manage = nodes(screen.render()).find((n) => n.props?.accessibilityLabel === 'Manage ' + p.displayName)
    assert.equal(!!manage, canChange)
    if (!manage) continue
    manage.props.onPress()
    const sheet = screen.render()
    assert.ok(nodes(sheet).some((n) => n.props?.accessibilityLabel === 'Viewer for ' + p.displayName))
    assert.equal(
      nodes(sheet).some((n) => n.props?.accessibilityLabel === 'Remove ' + p.displayName),
      !p.isMe
    )
    find(sheet, (n) => n.props?.accessibilityLabel === 'Close member actions').props.onPress()
  }
  if (viewer === 'owner') {
    const openEditorActions = () => {
      find(screen.render(), (n) => n.props?.accessibilityLabel === 'Manage Editor').props.onPress()
      return screen.render()
    }
    find(openEditorActions(), (n) => n.props?.accessibilityLabel === 'Viewer for Editor').props.onPress()
    await flush()
    assert.deepEqual(memberUpdates, [{ spaceId: 'team', person: 'Editor', role: 'viewer' }])
    assert.ok(noticeText(screen.render()).includes(errorMessages.OWNER_ONLY))
    find(openEditorActions(), (n) => n.props?.accessibilityLabel === 'Remove Editor').props.onPress()
    alerts
      .at(-1)[2]
      .find((b) => b.text === 'Remove')
      .onPress()
    await flush()
    assert.ok(noticeText(screen.render()).includes(errorMessages.OWNER_ONLY))
  }
}

const codeMocks = {
  ...common,
  'react-native-qrcode-svg': { __esModule: true, default: 'QRCode' },
  'expo-clipboard': { setStringAsync: async () => {} },
  '../qr': { LINK_QR_PREFIX: 'peernotes://link?c=' }
}
const codeProps = { spaceId: 'team', spaceName: 'Team', onMembersChanged() {} }
// Code role is locked, cancellation precedes replacement, expiry/ended disables
// the old QR and New code retries. Unmount cleans up active and late responses.
{
  const calls = []
  let tick
  let fail = false
  const screen = component(
    '../src/screens/Invite.tsx',
    {
      ...codeMocks,
      setInterval: (cb) => {
        tick = cb
        return 1
      },
      '../api': {
        call: async (method, params) => {
          calls.push({ method, params })
          if (method === 'link.create') {
            if (fail) throw new ApiError('NOT_READY')
            return { ...link, role: params.role }
          }
          return []
        }
      }
    },
    'InviteCode'
  )
  screen.render(codeProps)
  const cleanup = screen.effects()
  await flush()
  assert.equal(
    calls.some((c) => c.method === 'link.create'),
    false
  )
  const invite = screen.render(codeProps)
  assert.ok(text(invite).includes('Everyone you invite can see every note in Team.'))
  await press(invite, 'Create code')
  assert.equal(calls.find((entry) => entry.method === 'link.create').params.role, 'editor')
  let tree = screen.render(codeProps)
  screen.effects()
  assert.equal(find(tree, (n) => n.props?.accessibilityLabel === 'Viewer').props.disabled, true)
  assert.equal(find(tree, (n) => n.type === 'QRCode').props.value, 'peernotes://link?c=12345678')
  assert.ok(text(tree).includes('Expires in'))
  // Branded QR ignores the theme (every theme colour here is 'theme-color'): dark on a white card, level H, tile logo.
  const qr = find(tree, (n) => n.type === 'QRCode').props
  assert.deepEqual(
    [qr.ecl, qr.color, qr.backgroundColor, qr.logoBackgroundColor],
    ['H', '#15191F', '#FFFFFF', '#FFFFFF']
  )
  assert.ok(qr.logoSVG.includes('viewBox="0 0 1024 1024"') && qr.logoSize / qr.size <= 0.25)
  const card = find(
    tree,
    (n) =>
      n.type === 'View' &&
      nodes(n).some((c) => c.type === 'QRCode') &&
      [n.props.style].flat(2).some((st) => st?.backgroundColor === '#FFFFFF')
  )
  assert.ok(card)
  await press(tree, 'Cancel code')
  tree = screen.render(codeProps)
  assert.ok(text(tree).includes('This code is no longer active.'))
  find(tree, (n) => n.props?.accessibilityLabel === 'Viewer').props.onPress()
  await flush()
  screen.render(codeProps)
  assert.equal(calls.filter((c) => c.method === 'link.create').at(-1).params.role, 'viewer')
  const mutations = calls.filter((c) => c.method === 'link.create' || c.method === 'link.cancel')
  assert.deepEqual(
    mutations.map((c) => c.method),
    ['link.create', 'link.cancel', 'link.create']
  )
  events['link.ended']({ linkId: 'unrelated' })
  assert.equal(hasButton(screen.render(codeProps), 'New code'), false)
  events['link.ended']({ linkId: link.linkId })
  assert.ok(hasButton(screen.render(codeProps), 'New code'))
  assert.equal(
    nodes(screen.render(codeProps)).some((n) => n.type === 'QRCode'),
    false
  )
  fail = true
  await press(screen.render(codeProps), 'New code')
  assert.ok(noticeText(screen.render(codeProps)).includes(errorMessages.NOT_READY))
  fail = false
  await press(screen.render(codeProps), 'Create code')
  const realNow = Date.now
  Date.now = () => link.expires + 1
  tick()
  assert.ok(text(screen.render(codeProps)).includes('This code is no longer active.'))
  Date.now = realNow
  cleanup.forEach((fn) => fn())
  await flush()
  assert.equal(calls.at(-1).method, 'link.cancel')
}
{
  let release
  const calls = []
  const screen = component(
    '../src/screens/Invite.tsx',
    {
      ...codeMocks,
      '../api': {
        call: (method, params) => {
          calls.push({ method, params })
          return method === 'link.create'
            ? new Promise((resolve) => {
                release = resolve
              })
            : Promise.resolve([])
        }
      }
    },
    'InviteCode'
  )
  screen.render(codeProps)
  const cleanup = screen.effects()
  button(screen.render(codeProps), 'Create code').props.onPress()
  cleanup.forEach((fn) => fn())
  release(link)
  await flush()
  assert.deepEqual(calls.at(-1), { method: 'link.cancel', params: { linkId: link.linkId } })
}

// Concurrent requests on the same link are distinct, duplicates cannot replace
// the text under review, and ending a link clears only that link's requests.
{
  const calls = []
  const screen = component('../src/screens/LinkApprovalPrompt.tsx', {
    ...common,
    '../api': {
      call: async (method, params) => {
        calls.push({ method, params })
        return []
      }
    }
  })
  screen.render()
  const first = {
    linkId: 'same',
    requestId: 'first',
    account: false,
    spaceName: 'Team',
    role: 'viewer',
    displayName: 'Alex',
    deviceLabel: 'Mac'
  }
  events['link.request'](first)
  events['link.request']({ ...first, requestId: 'second', displayName: 'Sam', role: 'editor' })
  events['link.request']({ ...first, displayName: 'Changed duplicate' })
  let tree = screen.render()
  assert.ok(text(tree).includes('Alex wants to join “Team” as Viewer.'))
  await press(tree, 'Deny')
  tree = screen.render()
  assert.ok(text(tree).includes('Sam wants to join “Team” as Editor.'))
  assert.equal(calls.at(-1).params.requestId, 'first')
  events['link.request-ended']({ linkId: 'same', requestId: 'second' })
  assert.equal(screen.render(), null)
  events['link.request']({ ...first, requestId: 'third' })
  events['link.request']({ ...first, linkId: 'own', requestId: 'own', account: true })
  events['link.ended']({ linkId: 'same' })
  tree = screen.render()
  assert.ok(
    text(tree).includes('Check that this is your device.') && text(tree).includes('Allow Mac to join your account?')
  )
  await press(tree, 'Allow')
  assert.equal(calls.at(-1).params.requestId, 'own')
  assert.equal(screen.render(), null)
}

for (const choice of ['write', 'note failure', 'save']) {
  const actions = []
  const words = Array(24).fill('secret')
  const target = { spaceId: 'personal', noteId: 'first', focus: 'body', draft: true }
  const alertCount = alerts.length
  const screen = component('../src/screens/Onboarding.tsx', {
    ...common,
    '../api': {
      ApiError,
      call: async (method, params) => {
        actions.push([method, params])
        if (method === 'spaces.list') {
          return [
            { kind: 'shared', spaceId: 'team', writable: true },
            { kind: 'personal', spaceId: 'personal', writable: true }
          ]
        }
        if (method === 'account.createPhrase') return { words }
        if (method === 'account.verifyPhrase') return { ok: true }
        return {}
      }
    },
    '../newNote': {
      createNewNote: async (...args) => {
        actions.push(['createNewNote', ...args])
        if (choice === 'note failure') throw new Error('create failed')
        return target
      }
    },
    '../nav': {
      ...common['../nav'],
      useNav: () => ({
        reset: (name) => actions.push(['reset', name]),
        push: (name, params) => actions.push(['push', name, params])
      })
    },
    '../account': {
      defaultDeviceName: () => 'Phone',
      markOnboarded: async () => actions.push(['markOnboarded']),
      useAccountStatus: () => ({ status: null, refresh: async () => {} })
    },
    '../account/phrase': phraseMocks,
    '../account/deviceAuth': { useBlockScreenCapture() {} }
  })
  let tree = screen.render({})
  assert.ok(text(tree).includes('Your notes sync directly, end-to-end encrypted.'))
  await press(tree, 'Start fresh')
  tree = screen.render({})
  assert.equal(find(tree, (n) => n.type === 'Header').props.title, 'Start fresh')
  assert.equal(button(tree, 'Continue').props.disabled, true)
  find(tree, (n) => n.props?.accessibilityLabel === 'Your name').props.onChangeText('Alex')
  await press(screen.render(), 'Continue')
  tree = screen.render()
  assert.match(text(tree), /Settings/)
  assert.equal(
    nodes(tree).some((n) => n.type === 'RecoveryWords'),
    false
  )
  assert.deepEqual(actions, [['account.profile.set', { displayName: 'Alex', deviceName: 'Phone' }], ['markOnboarded']])
  actions.length = 0
  if (choice === 'save') {
    await press(tree, 'Save recovery phrase now')
    assert.deepEqual(find(screen.render(), (n) => n.type === 'RecoveryWords').props.words, words)
    await press(screen.render(), "I've written it down")
    find(screen.render(), (n) => n.type === 'PhraseInput').props.onChange(words)
    await press(screen.render(), 'Check phrase')
    assert.deepEqual(actions, [
      ['account.createPhrase', { confirm: true }],
      ['account.verifyPhrase', { words }],
      ['reset', 'home']
    ])
  } else {
    await press(tree, 'Write my first note')
    assert.deepEqual(actions, [
      ['spaces.list', {}],
      ['createNewNote', 'personal', null, 'note'],
      ['reset', 'home'],
      ...(choice === 'write' ? [['push', 'editor', target]] : [])
    ])
  }
  assert.equal(alerts.length, alertCount)
}

// The scanner offers the right manual fallback with camera access.
for (const space of [true, false]) {
  const navigation = []
  const scanner = component('../src/screens/ScanQr.tsx', {
    ...common,
    '../api': { ApiError },
    '../selectedSpace': { setSelectedSpace() {} },
    '../nav': {
      ...common['../nav'],
      useNav: () => ({
        current: { params: { space } },
        pop: () => navigation.push('pop'),
        replace: (route) => navigation.push(route)
      })
    },
    '../account': {},
    '../qr': { parseLinkQr: () => null },
    'expo-camera': {
      CameraView: 'CameraView',
      useCameraPermissions: () => [{ granted: true }, () => {}]
    }
  })
  const tree = scanner.render()
  assert.ok(text(tree).includes('Point your camera at the PeerNotes QR code.'))
  await press(tree, 'Enter the code instead')
  assert.deepEqual(navigation, [space ? 'pop' : 'join'])
}

// Restoring never offers Start fresh, even after the slow-wait timer. An
// interrupted restore clears the old attempt before asking for the phrase.
for (const state of ['restoring', 'interrupted', 'waiting-for-devices']) {
  let slow
  const calls = []
  const screen = component('../src/screens/Onboarding.tsx', {
    ...common,
    setTimeout: (fn) => {
      slow = fn
      return 1
    },
    '../api': {
      ApiError,
      call: async (method) => {
        calls.push(method)
        return {}
      }
    },
    '../account': {
      defaultDeviceName: () => 'Phone',
      markOnboarded: async () => {},
      useAccountStatus: () => ({ status: { account: { state } }, refresh: async () => {} })
    },
    '../account/phrase': phraseMocks,
    '../account/deviceAuth': { useBlockScreenCapture() {} }
  })
  screen.render({ step: 'waiting' })
  screen.effects()
  slow()
  let tree = screen.render({ step: 'waiting' })
  assert.equal(hasButton(tree, 'Start fresh on this device'), state === 'waiting-for-devices')
  if (state === 'restoring') assert.ok(text(tree).includes('Downloading your notes…'))
  if (state === 'interrupted') {
    await press(tree, 'Enter recovery phrase again')
    assert.deepEqual(calls, ['account.restore.cancel'])
    tree = screen.render({ step: 'waiting' })
    assert.ok(nodes(tree).some((n) => n.type === 'PhraseInput'))
  }
}

// Drawer uses the creator identity, never an admin role, for Delete.
for (const personId of ['owner', 'admin', null]) {
  alerts.length = 0
  const screen = component(
    '../src/components/Drawer.tsx',
    {
      ...common,
      '../theme': { useTheme: () => ({ ...theme, reduceMotion: true }) },
      'react-native': {
        ...native,
        Pressable: 'Pressable',
        Animated: {
          Value: class {
            interpolate() {}
            setValue(value) {
              assert.equal(value, 1, 'reduced motion opens the drawer immediately')
            }
          },
          View: 'Animated.View'
        },
        useWindowDimensions: () => ({ width: 360 })
      },
      // The drawer takes Home's status as a prop instead of a second request.
      '../account': {
        useAccountStatus() {
          throw new Error('Drawer must not fetch account status')
        }
      },
      '../confirm': { confirmLeaveSpace() {} },
      '../folderTree': { indexFolderTree: () => ({ children: new Map(), byId: new Map() }) },
      './DeleteSpaceModal': { DeleteSpaceModal: 'DeleteSpaceModal' }
    },
    'Drawer'
  )
  const props = {
    open: true,
    spaces: [{ spaceId: 'team', name: 'Team', kind: 'shared', role: 'admin', person: 'owner' }],
    folders: [],
    currentSpaceId: 'team',
    account: personId ? { personId } : null,
    onClose() {}
  }
  screen.render(props)
  screen.effects()
  await flush()
  const tree = screen.render(props)
  find(tree, (n) => n.props?.onLongPress).props.onLongPress()
  const choices = alerts.at(-1)[2].map((c) => c.text)
  assert.ok(choices.includes('Share & members'))
  assert.equal(choices.includes('Delete space'), personId === 'owner')
  assert.equal(choices.includes('Leave space'), personId === 'admin')
  assert.ok(choices.includes('Cancel'))
}

// Recovery file: create needs device unlock,
// the password rules hold, the file goes to the share sheet and the cache copy is deleted.
for (const outcome of ['cancelled', 'ok', 'engineError']) {
  const calls = []
  const files = []
  const shared = []
  let finishAuth
  const screen = component('../src/screens/RecoveryPhrase.tsx', {
    ...common,
    '../api': {
      ApiError,
      call: async (method, params) => {
        calls.push({ method, params })
        if (outcome === 'engineError') throw new ApiError('WEAK_PASSWORD')
        return { file: { kind: 'peernotes-recovery', version: 1 } }
      }
    },
    '../account': { useAccountStatus: () => ({ status: { phraseSaved: false }, refresh: async () => {} }) },
    '../account/phrase': phraseMocks,
    '../account/deviceAuth': {
      useBlockScreenCapture() {},
      requireDeviceAuth: (reason) =>
        new Promise((resolve) => {
          finishAuth = { resolve, reason }
        })
    },
    'expo-sharing': {
      shareAsync: async (uri, opts) => {
        shared.push({ uri, opts })
      }
    },
    'expo-file-system': {
      Paths: { cache: 'cache:' },
      File: class {
        constructor(dir, name) {
          this.uri = dir + '/' + name
          this.deleted = false
          files.push(this)
        }
        async write(text) {
          this.text = text
        }
        delete() {
          this.deleted = true
        }
      }
    }
  })
  let tree = screen.render()
  screen.effects()
  button(tree, 'Create recovery file instead').props.onPress()
  assert.equal(finishAuth.reason, 'Create recovery file')
  finishAuth.resolve(outcome === 'cancelled' ? 'cancelled' : 'ok')
  await flush()
  tree = screen.render()
  if (outcome === 'cancelled') {
    assert.equal(
      nodes(tree).some((n) => n.props?.accessibilityLabel === 'Recovery file password'),
      false,
      'no password screen without unlock'
    )
    assert.deepEqual(calls, [])
    continue
  }
  const input = (t, label) => find(t, (n) => n.type === 'TextInput' && n.props.accessibilityLabel === label)
  assert.equal(input(tree, 'Recovery file password').props.secureTextEntry, true)
  input(tree, 'Recovery file password').props.onChangeText('short1234')
  tree = screen.render()
  input(tree, 'Type the password again').props.onChangeText('short1234')
  tree = screen.render()
  assert.equal(button(tree, 'Create and share file').props.disabled, true, '9 characters')
  input(tree, 'Recovery file password').props.onChangeText('long enough pw')
  tree = screen.render()
  input(tree, 'Type the password again').props.onChangeText('long enough pX')
  tree = screen.render()
  assert.equal(button(tree, 'Create and share file').props.disabled, true, 'mismatch')
  input(tree, 'Type the password again').props.onChangeText('long enough pw')
  tree = screen.render()
  assert.equal(button(tree, 'Create and share file').props.disabled, false)
  await press(tree, 'Create and share file')
  await flush()
  tree = screen.render()
  assert.deepEqual(calls, [{ method: 'account.recoveryFile.create', params: { password: 'long enough pw' } }])
  if (outcome === 'ok') {
    assert.equal(files.length, 1)
    assert.ok(/^cache:\/PeerNotes recovery \d{4}-\d{2}-\d{2}\.peernotes-recovery$/.test(files[0].uri))
    assert.equal(JSON.parse(files[0].text).kind, 'peernotes-recovery')
    assert.deepEqual(
      shared.map((x) => x.uri),
      [files[0].uri]
    )
    assert.equal(files[0].deleted, true, 'cache copy deleted after sharing')
    assert.ok(noticeText(tree).includes('Recovery file created.'))
  } else {
    assert.equal(files.length, 0)
    assert.ok(noticeText(tree).includes(errorMessages.WEAK_PASSWORD))
  }
}

// Onboarding: restore from a recovery file reads the picked file, sends it with the
// password, and refuses files that are not recovery files.
for (const pickedKind of ['peernotes-recovery', 'something-else']) {
  const calls = []
  const deleted = []
  let restoreError = new ApiError('BAD_RECOVERY_FILE')
  const fileText = JSON.stringify({ kind: pickedKind, version: 1 })
  const screen = component('../src/screens/Onboarding.tsx', {
    ...common,
    '../api': {
      ApiError,
      call: async (method, params) => {
        calls.push({ method, params })
        if (method === 'account.restore' && restoreError) throw restoreError
        return {}
      }
    },
    '../account': {
      defaultDeviceName: () => 'Phone',
      markOnboarded: async () => {},
      useAccountStatus: () => ({ status: { account: { state: 'waiting-for-devices' } }, refresh: async () => {} })
    },
    '../account/phrase': phraseMocks,
    '../account/deviceAuth': { useBlockScreenCapture() {} },
    'expo-document-picker': {
      getDocumentAsync: async () => ({
        canceled: false,
        assets: [{ uri: 'cache:/picked', name: 'mine.peernotes-recovery', size: fileText.length }]
      })
    },
    'expo-file-system': {
      File: class {
        constructor(uri) {
          this.uri = uri
        }
        async text() {
          return fileText
        }
        delete() {
          deleted.push(this.uri)
        }
      }
    }
  })
  let tree = screen.render({ step: 'existing' })
  screen.effects()
  find(tree, (n) => n.type?.name === 'RestoreRow' && n.props.label === 'Restore from recovery file').props.onPress()
  await flush()
  tree = screen.render({ step: 'existing' })
  assert.equal(button(tree, 'Restore').props.disabled, true, 'nothing picked yet')
  await press(tree, 'Choose file')
  await flush()
  tree = screen.render({ step: 'existing' })
  assert.deepEqual(deleted, ['cache:/picked'], 'picker cache copy deleted')
  if (pickedKind !== 'peernotes-recovery') {
    assert.ok(noticeText(tree).includes('That is not a PeerNotes recovery file.'))
    assert.equal(button(tree, 'Restore').props.disabled, true)
    continue
  }
  assert.ok(text(tree).includes('mine.peernotes-recovery'))
  find(
    tree,
    (n) => n.type === 'TextInput' && n.props.accessibilityLabel === 'Recovery file password'
  ).props.onChangeText('the password')
  tree = screen.render({ step: 'existing' })
  await press(tree, 'Restore')
  await flush()
  tree = screen.render({ step: 'existing' })
  assert.deepEqual(calls.at(-1), {
    method: 'account.restore',
    params: { file: fileText, password: 'the password', deviceName: 'Phone' }
  })
  assert.ok(noticeText(tree).includes(errorMessages.BAD_RECOVERY_FILE))
  restoreError = null
  await press(tree, 'Restore')
  await flush()
  assert.ok(
    text(screen.render({ step: 'existing' })).includes('Looking for your other devices…'),
    'goes to the waiting screen'
  )
}

// Device keys: phrase screen and settings on a
// device without the account key; removing the key; a fallback link warns.
for (const hasAccountKey of [true, false]) {
  alerts.length = 0
  const calls = []
  const status = {
    displayName: 'Alex',
    phraseSaved: true,
    hasAccountKey,
    devices: [{ deviceId: 'local', name: 'Phone', thisDevice: true }]
  }
  const account = {
    useAccountStatus: () => ({ status, error: null, refresh: async () => {} }),
    unnamedLabel: () => 'Unnamed',
    lastSeenText: () => 'This device'
  }
  const settings = component('../src/screens/AccountSection.tsx', {
    ...common,
    '../api': {
      call: async (method, params) => {
        calls.push({ method, params })
        return {}
      }
    },
    '../account': account,
    '../account/Reminder': { PhraseReminder: 'PhraseReminder' }
  })
  const tree = settings.render({ status, refresh: async () => {} })
  const phraseRow = find(tree, (n) => n.props?.label === 'View recovery phrase')
  assert.equal(phraseRow.props.detail, hasAccountKey ? 'Saved' : 'Not on this device')
  const drop = nodes(tree).find((n) => n.props?.label === 'Remove the account key from this device')
  assert.equal(!!drop, hasAccountKey)
  if (hasAccountKey) {
    drop.props.onPress()
    const [title, , buttons] = alerts.at(-1)
    assert.equal(title, 'Remove the account key from this device')
    buttons.find((b) => b.text === 'Remove key').onPress()
    await flush()
    assert.deepEqual(calls.at(-1), { method: 'account.dropAccountKey', params: {} })
    assert.equal(alerts.at(-1)[0], 'Account key removed from this device')
  }

  const calls2 = []
  const screen = component('../src/screens/RecoveryPhrase.tsx', {
    ...common,
    '../api': {
      ApiError,
      call: async (method) => {
        calls2.push(method)
        return { words: ['secret'] }
      }
    },
    '../account': {
      useAccountStatus: () => ({ status: { phraseSaved: true, hasAccountKey }, refresh: async () => {} })
    },
    '../account/phrase': phraseMocks,
    '../account/deviceAuth': { useBlockScreenCapture() {}, requireDeviceAuth: async () => 'ok' }
  })
  const phraseTree = screen.render()
  screen.effects()
  assert.equal(hasButton(phraseTree, 'Show my recovery phrase'), hasAccountKey)
  assert.equal(hasButton(phraseTree, 'Create recovery file instead'), hasAccountKey)
  assert.equal(noticeText(phraseTree).includes("This device doesn't hold your account key"), !hasAccountKey)
}
{
  alerts.length = 0
  const screen = component('../src/screens/LinkApprovalPrompt.tsx', {
    ...common,
    '../api': { call: async (method) => (method === 'link.respond' ? {} : []) }
  })
  screen.render()
  events['link.request']({ linkId: 'acct', requestId: 'acct-1', account: true, role: 'admin', deviceLabel: 'Tablet' })
  await press(screen.render(), 'Allow')
  assert.equal(alerts.length, 0, 'approving an account link shows no extra alert')
}
for (const code of ['NO_ACCOUNT_KEY', 'LAST_ACCOUNT_KEY']) {
  assert.ok(errorMessages[code])
  assert.equal(userMessage(new ApiError(code)), errorMessages[code])
}

console.log('account-sharing.test: all mobile group 4 regressions passed')
