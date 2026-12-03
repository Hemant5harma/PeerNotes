import assert from 'node:assert/strict'
import { component, nodes, find, text, flush } from './sharing-ui.test.mjs'
import { errorMessages, userMessage } from '../src/labels.ts'
import { ApiError } from '../src/api.ts'

const base = { installedVersion: '0.1.0', channel: 'stable', autoCheck: true, lastCheck: null }
const ready = {
  ...base,
  state: 'ready',
  version: '0.9.0',
  notesUrl: 'https://github.com/Hemant5harma/PeerNotes/releases/tag/v0.9.0'
}
const available = { ...ready, state: 'available', action: 'open-release-page' }
const button = (tree, label) => find(tree, (n) => n.type === 'button' && text(n).trim() === label)
const labels = { userMessage, errorMessages }

// Run update result labels and actions from the real module with controlled IPC.
const calls = []
const api = {
  call: async (method, params) => {
    calls.push({ method, params })
    return ready
  }
}
const action = component('../src/updates.ts', { './api': api, './labels': labels }, 'updateAction')
const result = component('../src/updates.ts', { './api': api, './labels': labels }, 'updateResult')
for (const [status, label] of [
  [{ ...base, state: 'checking' }, 'Checking…'],
  [{ ...base, state: 'up-to-date' }, "You're up to date"],
  [ready, 'Update ready'],
  [available, 'Version 0.9.0 is available'],
  [{ ...base, state: 'failed', reason: 'unverified' }, 'The update could not be verified'],
  [{ ...base, state: 'failed', reason: 'network' }, errorMessages.UPDATE_FAILED]
])
  assert.equal(result.render(status), label)
await action.render(null)
await action.render(ready)
await action.render(available)
assert.deepEqual(
  calls.map((c) => c.method),
  ['app.update.check', 'app.update.install', 'app.openExternal']
)
assert.deepEqual(calls.at(-1).params, { url: available.notesUrl })

// Banner states, external release notes, Later, and a new process showing it again.
for (const status of [ready, available]) {
  const actions = []
  const external = []
  const ui = component(
    '../src/components/UpdateBanner.tsx',
    {
      '../updates': { useUpdateStatus: () => ({ status }), updateAction: async (s) => actions.push(s.state) },
      '../api': { call: async (method, params) => external.push({ method, params }) },
      '../labels': labels
    },
    'UpdateBanner'
  )
  let tree = ui.render()
  assert.ok(
    text(tree).includes(status.state === 'ready' ? 'Update ready — version 0.9.0' : 'Version 0.9.0 is available')
  )
  assert.equal(tree.props['aria-live'], 'polite')
  await button(tree, status.state === 'ready' ? 'Restart to update' : 'Download').props.onClick()
  await find(tree, (n) => n.type === 'a').props.onClick({ preventDefault() {} })
  await flush()
  assert.deepEqual(actions, [status.state])
  assert.deepEqual(external, [{ method: 'app.openExternal', params: { url: ready.notesUrl } }])
  button(tree, 'Later').props.onClick()
  tree = ui.render()
  assert.equal(tree, null)
}
for (const state of ['idle', 'checking', 'downloading', 'failed', 'up-to-date']) {
  const ui = component(
    '../src/components/UpdateBanner.tsx',
    {
      '../updates': { useUpdateStatus: () => ({ status: { ...base, state } }) },
      '../api': {},
      '../labels': labels
    },
    'UpdateBanner'
  )
  assert.equal(ui.render(), null)
}

// Real Settings section: defaults, per-device prefs, live results, failure labels.
{
  let status = { ...base, state: 'idle' }
  const requests = []
  let finishCheck
  const ui = component(
    '../src/screens/settings/UpdatesSection.tsx',
    {
      '../../updates': {
        useUpdateStatus: () => ({
          status,
          setStatus: (s) => {
            status = s
          }
        }),
        updateAction: (s) => action.render(s),
        updateResult: (s) => result.render(s)
      },
      '../../api': {
        call: async (method, params) => {
          requests.push({ method, params })
          if (method === 'app.update.check')
            return new Promise((resolve) => {
              finishCheck = resolve
            })
          if (method === 'app.setPref')
            status = { ...status, [params.key === 'updates.channel' ? 'channel' : 'autoCheck']: params.value }
          return status
        }
      },
      '../../labels': labels
    },
    'UpdatesSection'
  )
  let tree = ui.render()
  assert.ok(text(tree).includes('Installed version: 0.1.0'))
  assert.ok(text(tree).includes('Beta gets new versions earlier, with less testing.'))
  assert.ok(text(tree).includes('Last checked: Never'))
  assert.equal(find(tree, (n) => n.type === 'select').props.value, 'stable')
  assert.equal(find(tree, (n) => n.type === 'input').props.checked, true)
  await find(tree, (n) => n.type === 'select').props.onChange({ target: { value: 'beta' } })
  await flush()
  tree = ui.render()
  assert.equal(find(tree, (n) => n.type === 'select').props.value, 'beta')
  await find(tree, (n) => n.type === 'input').props.onChange({ target: { checked: false } })
  await flush()
  assert.deepEqual(
    requests.filter((r) => r.method === 'app.setPref').map((r) => r.params),
    [
      { key: 'updates.channel', value: 'beta' },
      { key: 'updates.autoCheck', value: false }
    ]
  )
  const checking = button(tree, 'Check for updates').props.onClick()
  tree = ui.render()
  assert.equal(button(tree, 'Check for updates').props.disabled, true)
  assert.equal(text(find(tree, (n) => n.props?.role === 'status')), 'Checking…')
  finishCheck({ ...status, state: 'up-to-date', lastCheck: 123456 })
  await checking
  await flush()
  tree = ui.render()
  assert.ok(text(tree).includes("You're up to date"))
  assert.ok(!text(tree).includes('Last checked: Never'))
  status = { ...base, state: 'failed', reason: 'unverified' }
  tree = ui.render()
  assert.equal(text(find(tree, (n) => n.props?.['aria-live'] === 'polite')), 'The update could not be verified')
  status = ready
  tree = ui.render()
  assert.ok(button(tree, 'Restart to update'))
}

// A late status read must not replace a pushed ready state; unsubscribe on unmount.
{
  let resolve
  let event
  let unsubscribed = false
  const ui = component(
    '../src/updates.ts',
    {
      './labels': labels,
      './api': {
        call: () =>
          new Promise((r) => {
            resolve = r
          }),
        onEvent: (cb) => {
          event = cb
          return () => {
            unsubscribed = true
          }
        }
      }
    },
    'useUpdateStatus'
  )
  ui.render()
  const cleanup = ui.effects()
  event('app.update.changed', ready)
  resolve({ ...base, state: 'idle' })
  await flush()
  assert.equal(ui.render().status.state, 'ready')
  cleanup.forEach((fn) => fn())
  assert.equal(unsubscribed, true)
}

// Devices fetch versions, refresh on versions.changed, and omit unknown versions.
let versions = [{ deviceId: 'writer', writer: 'writer', label: 'Laptop', app: '0.0.9', outdated: true }]
{
  let event
  const rpc = []
  const ui = component(
    '../src/components/DeviceVersion.tsx',
    {
      '../api': {
        call: async (method) => {
          rpc.push(method)
          return versions
        },
        onEvent: (cb) => {
          event = cb
          return () => {}
        }
      }
    },
    'useDeviceVersions'
  )
  ui.render()
  ui.effects()
  await flush()
  assert.equal(ui.render()[0].app, '0.0.9')
  versions = [{ ...versions[0], app: '0.9.0', outdated: false }]
  event('versions.changed')
  await flush()
  assert.equal(ui.render()[0].app, '0.9.0')
  assert.deepEqual(rpc, ['devices.versions', 'devices.versions'])
  const badge = component('../src/components/DeviceVersion.tsx', { '../api': {} }, 'DeviceVersion')
  assert.equal(badge.render({ version: undefined }), null)
  assert.equal(badge.render({ version: { app: null, outdated: true } }), null)
  assert.ok(text(badge.render({ version: { app: '0.0.9', outdated: true } })).includes('Update needed'))
  assert.ok(!text(badge.render({ version: versions[0] })).includes('Update needed'))
}

// Stopped spaces expose check, then install, and disappear when switching spaces.
{
  let status = { ...base, state: 'idle' }
  const actions = []
  const ui = component(
    '../src/components/UpdateRequired.tsx',
    {
      '../updates': {
        useUpdateStatus: () => ({
          status,
          setStatus: (s) => {
            status = s
          }
        }),
        updateResult: (s) => result.render(s),
        updateAction: async (s) => {
          actions.push(s.state)
          return ready
        }
      },
      '../api': { call: async () => [{ spaceId: 'team', state: 'update-required' }], onEvent: () => () => {} },
      '../labels': labels
    },
    'UpdateRequired'
  )
  ui.render({ spaceId: 'team' })
  ui.effects()
  await flush()
  let tree = ui.render({ spaceId: 'team' })
  await button(tree, 'Update to keep syncing this space').props.onClick()
  tree = ui.render({ spaceId: 'team' })
  await button(tree, 'Update to keep syncing this space').props.onClick()
  assert.deepEqual(actions, ['idle', 'ready'])
  assert.equal(ui.render({ spaceId: 'other' }), null)
}

// Account rows match device ids; members' known physical devices survive a
// different writer id in another space (including the Personal-space writer).
{
  const version = {
    deviceId: 'personal-writer',
    writer: 'personal-writer',
    personId: 'member',
    label: 'Laptop',
    app: '0.0.9',
    outdated: true
  }
  const deviceUi = { DeviceVersion: 'DeviceVersion', useDeviceVersions: () => [version] }
  const account = component(
    '../src/screens/account/AccountSection.tsx',
    {
      'lucide-react': {},
      '../../api': {},
      '../../components/DeviceVersion': deviceUi,
      '../../components/Modal': {},
      '../../hooks/useToasts': { useToasts: () => ({ add() {} }) },
      '../../labels': labels,
      '../../ui/ConfirmDialog': {},
      './AddDeviceDialog': {},
      './LogoutDialog': {},
      '@peernotes/shared/logout': {},
      './PhraseFlow': {},
      './RecoveryFileDialog': {},
      './ServerAiAccessDialog': {},
      './useAccount': {
        useAccountStatus: () => ({
          status: {
            displayName: 'Member',
            phraseSaved: true,
            devices: [{ deviceId: version.deviceId, name: 'Laptop', thisDevice: true, online: true }]
          },
          refresh: async () => {}
        })
      }
    },
    'AccountSection'
  )
  assert.equal(find(account.render({ onOverlayChange() {} }), (n) => n.type === 'DeviceVersion').props.version, version)
  const member = component(
    '../src/screens/ShareDialog.tsx',
    {
      'lucide-react': {},
      qrcode: {},
      '../api': {},
      '../components/DeviceVersion': deviceUi,
      '../components/Modal': {},
      '../hooks/useBackendEvent': {},
      '../hooks/useToasts': {},
      '../labels': labels,
      '../ui/ConfirmDialog': {}
    },
    'PersonRow',
    true
  )
  const tree = member.render({
    person: { personId: 'member', displayName: 'Member', status: 'active', role: 'editor' },
    devices: [{ writer: 'different-space-writer' }],
    versions: [version, { ...version, deviceId: 'another', personId: 'someone-else', writer: 'elsewhere' }],
    canChange: false,
    disabled: false,
    onRoleChange() {},
    onRemove() {}
  })
  assert.ok(text(tree).includes('1 device'))
  assert.equal(nodes(tree).filter((n) => n.type === 'DeviceVersion').length, 1)
  assert.equal(find(tree, (n) => n.type === 'DeviceVersion').props.version, version)
}

assert.equal(userMessage(new ApiError('UPDATE_UNVERIFIED', 'internal')), 'The update could not be verified')
console.log('PASS updates-ui.test.mjs (banner, settings, IPC actions, device versions, stopped-space action)')
