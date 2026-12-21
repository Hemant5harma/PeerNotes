// Desktop group 3: execute the real components with controlled RPCs and events.
import assert from 'node:assert/strict'
import ts from 'typescript'
import { component, nodes, find, text, flush, compile, read } from './sharing-ui.test.mjs'
import { ApiError } from '../src/api.ts'
import { errorMessages, userMessage } from '../src/labels.ts'
import { defaultDeviceName } from '../src/screens/account/useAccount.ts'
import { availableCommands, registerCommand } from '../src/commands.ts'

const button = (tree, label) => find(tree, (n) => n.type === 'button' && text(n).trim() === label)
const hasButton = (tree, label) => nodes(tree).some((n) => n.type === 'button' && text(n).trim() === label)
const events = {}
const eventMock = {
  useBackendEvent: (name, callback) => {
    events[name] = callback
  }
}
const link = { linkId: 'code-1', code: '1234 5678', expires: Date.now() + 600000, role: 'editor' }
const qrCalls = []
const common = {
  '../components/DeviceVersion': { DeviceVersion: 'DeviceVersion', useDeviceVersions: () => [] },
  'lucide-react': {},
  qrcode: {
    toDataURL: async (value, options) => {
      qrCalls.push({ value, options })
      return 'data:image/png;base64,qr'
    }
  },
  '../components/Modal': { Modal: 'Modal' },
  '../hooks/useBackendEvent': eventMock,
  '../hooks/useToasts': { useToasts: () => ({ add: () => {} }) },
  '../labels': { userMessage },
  '../ui/ConfirmDialog': { ConfirmDialog: 'ConfirmDialog' }
}
const person = (personId, role, extra = {}) => ({
  personId,
  displayName: personId,
  role,
  status: 'active',
  addedAt: 1,
  ...extra
})
const props = { spaceId: 'team', spaceName: 'Team', onClose() {}, onLeave() {}, onDelete() {} }
const rowTrees = (tree) =>
  nodes(tree)
    .filter((n) => n.type?.name === 'PersonRow')
    .map((n) => n.type(n.props))

// Every viewer role sees the list; owner and admin management rules differ.
for (const viewer of ['owner', 'admin', 'editor', 'viewer']) {
  const calls = []
  const persons = [
    person('Owner', 'admin', { owner: true, isMe: viewer === 'owner' }),
    person('Admin', 'admin', { isMe: viewer === 'admin' }),
    person('Editor', 'editor', { isMe: viewer === 'editor' }),
    person('Viewer', 'viewer', { isMe: viewer === 'viewer' })
  ]
  const devices = persons.flatMap((p) => [
    { writer: p.personId, person: p.personId, status: 'active', thisDevice: p.isMe },
    { writer: p.personId + '-other', person: p.personId, status: 'active', thisDevice: false },
    { writer: p.personId + '-removed', person: p.personId, status: 'removed', thisDevice: false }
  ])
  const ui = component(
    '../src/screens/ShareDialog.tsx',
    {
      ...common,
      '../api': {
        call: async (method) => {
          calls.push(method)
          if (method === 'members.list') return { persons, devices }
          if (method === 'link.create') return link
          return []
        }
      }
    },
    'ShareDialog'
  )
  ui.render(props)
  ui.effects()
  await flush()
  ui.render(props)
  ui.effects()
  await flush()
  let tree = ui.render(props)
  assert.equal(calls.includes('link.create'), false, 'opening members never creates an invite')
  assert.equal(hasButton(tree, 'Create code'), viewer === 'owner' || viewer === 'admin')
  assert.equal(hasButton(tree, 'Delete space'), viewer === 'owner')
  assert.equal(hasButton(tree, 'Leave space'), viewer !== 'owner')
  assert.ok(text(tree).includes('Edit notes and folders'))
  const rows = rowTrees(tree)
  for (let i = 0; i < rows.length; i++) {
    const allowed = i !== 0 && (viewer === 'owner' || (viewer === 'admin' && i !== 1))
    const select = nodes(rows[i]).find((n) => n.type?.name === 'RoleSelect')
    assert.equal(
      !!select,
      allowed || (viewer === 'admin' && i === 1),
      `${viewer}: role control on ${persons[i].personId}`
    )
    assert.equal(hasButton(rows[i], 'Remove'), allowed && !persons[i].isMe)
    assert.ok(text(rows[i]).includes('2 devices'), 'removed devices are excluded')
    assert.ok(!/online/i.test(text(rows[i])), 'no online status: the engine does not know remote presence')
  }
  if (viewer === 'editor' || viewer === 'viewer') {
    assert.deepEqual(calls, ['members.list'], 'read-only users never fetch or create invites')
  } else {
    await button(tree, 'Create code').props.onClick()
    await flush()
    tree = ui.render(props)
    ui.effects()
    await flush()
    const picker = find(tree, (n) => n.type?.name === 'RolePicker')
    assert.equal(picker.props.disabled, true, 'shown code locks the role')
    assert.ok(text(tree).includes('Expires in'))
    await button(tree, 'Cancel code').props.onClick()
    await flush()
    tree = ui.render(props)
    assert.equal(find(tree, (n) => n.type?.name === 'RolePicker').props.disabled, false)
    assert.ok(calls.includes('link.cancel'))
  }
}

// Member RPC refusals stay visible and do not optimistically change the role.
{
  const persons = [person('Owner', 'admin', { owner: true, isMe: true }), person('Editor', 'editor')]
  let fail = false
  const memberUpdates = []
  const ui = component(
    '../src/screens/ShareDialog.tsx',
    {
      ...common,
      '../api': {
        call: async (method, params) => {
          if (method === 'member.update') memberUpdates.push(params)
          if (method === 'members.list') return { persons, devices: [] }
          if (method === 'member.update' || method === 'member.remove') throw new ApiError('OWNER_ONLY', 'refused')
          if (method === 'link.create') {
            if (fail) throw new ApiError('NOT_READY', 'starting')
            return link
          }
          return []
        }
      }
    },
    'ShareDialog'
  )
  ui.render(props)
  ui.effects()
  await flush()
  ui.render(props)
  ui.effects()
  await flush()
  let tree = ui.render(props)
  await find(rowTrees(tree)[1], (n) => n.type?.name === 'RoleSelect').props.onChange('viewer')
  assert.deepEqual(memberUpdates, [{ spaceId: 'team', person: 'Editor', role: 'viewer' }])
  tree = ui.render(props)
  assert.ok(text(find(tree, (n) => n.props?.role === 'alert')).includes(errorMessages.OWNER_ONLY))
  assert.equal(find(rowTrees(tree)[1], (n) => n.type?.name === 'RoleSelect').props.value, 'editor')
  await button(rowTrees(tree)[1], 'Remove').props.onClick()
  tree = ui.render(props)
  await find(
    tree,
    (n) => n.type === 'ConfirmDialog' && n.props.title !== 'Remove the account key from this device'
  ).props.onConfirm()
  tree = ui.render(props)
  assert.ok(text(tree).includes(errorMessages.OWNER_ONLY))
  fail = true
  await button(tree, 'Create code').props.onClick()
  await flush()
  tree = ui.render(props)
  assert.ok(text(tree).includes(errorMessages.NOT_READY))
  assert.ok(hasButton(tree, 'Create code'), 'failed code creation is retryable')
}

// Device creation failure must leave the spinner and permit a real retry.
const accountCommon = {
  '../../components/Modal': { Modal: 'Modal' },
  '../../hooks/useBackendEvent': eventMock,
  '../../labels': { userMessage },
  qrcode: common.qrcode
}
{
  let attempts = 0
  const calls = []
  const ui = component(
    '../src/screens/account/AddDeviceDialog.tsx',
    {
      ...accountCommon,
      '../../api': {
        call: async (method, params) => {
          calls.push({ method, params })
          if (method === 'account.link.create' && ++attempts === 1) throw new ApiError('NOT_READY', 'starting')
          return link
        }
      }
    },
    'AddDeviceDialog'
  )
  ui.render(props)
  const cleanup = ui.effects()
  await flush()
  let tree = ui.render(props)
  assert.ok(text(tree).includes(errorMessages.NOT_READY))
  assert.equal(
    nodes(tree).some((n) => n.props?.className === 'spinner'),
    false
  )
  await button(tree, 'Retry').props.onClick()
  await flush()
  tree = ui.render(props)
  assert.ok(text(tree).includes('1234 5678'))
  assert.ok(text(tree).includes("Never add another person's device"))
  // Branded add-device QR: unchanged value, level H, dark on white, logo in the centre.
  ui.effects()
  await flush()
  tree = ui.render(props)
  assert.deepEqual(qrCalls.at(-1), {
    value: 'peernotes://link?c=12345678',
    options: { errorCorrectionLevel: 'H', margin: 1, width: 560, color: { dark: '#15191F', light: '#FFFFFF' } }
  })
  assert.ok(nodes(tree).some((n) => n.props?.className === 'link-qr-logo' && n.props['aria-hidden'] === 'true'))
  cleanup.forEach((fn) => fn())
  await flush()
  assert.deepEqual(calls.at(-1), { method: 'link.cancel', params: { linkId: link.linkId } })
}
// Closing while a create is pending also cancels the late code.
{
  let release
  const calls = []
  const ui = component(
    '../src/screens/account/AddDeviceDialog.tsx',
    {
      ...accountCommon,
      '../../api': {
        call: (method, params) => {
          calls.push({ method, params })
          return method === 'account.link.create'
            ? new Promise((resolve) => {
                release = resolve
              })
            : Promise.resolve({})
        }
      }
    },
    'AddDeviceDialog'
  )
  ui.render(props)
  ui.effects().forEach((fn) => fn())
  release(link)
  await flush()
  assert.equal(calls.at(-1).method, 'link.cancel')
}

// Two requests on the same link remain separate and retain the first text.
{
  const responses = []
  const ui = component(
    '../src/screens/LinkApprovalPrompt.tsx',
    {
      ...common,
      '@radix-ui/react-dialog': {
        Root: 'Root',
        Portal: 'Portal',
        Overlay: 'Overlay',
        Content: 'Content',
        Title: 'Title',
        Close: 'Close'
      },
      '../api': {
        call: async (method, params) => {
          responses.push({ method, params })
        }
      }
    },
    'LinkApprovalPrompt'
  )
  ui.render()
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
  events['link.request']({ ...first, requestId: 'second', displayName: 'Sam', deviceLabel: 'Linux PC', role: 'editor' })
  events['link.request']({ ...first, displayName: 'Changed duplicate' })
  let tree = ui.render()
  assert.ok(text(tree).includes('Alex (Mac) wants to join “Team” as Viewer.'))
  assert.equal(text(tree).includes('Sam'), false)
  await button(tree, 'Deny').props.onClick()
  tree = ui.render()
  assert.ok(text(tree).includes('Sam (Linux PC) wants to join “Team” as Editor.'))
  assert.deepEqual(responses[0], {
    method: 'link.respond',
    params: { linkId: 'same', requestId: 'first', allow: false }
  })
  events['link.request-ended']({ linkId: 'same', requestId: 'second' })
  assert.equal(ui.render(), null)
  events['link.request']({ ...first, requestId: 'third' })
  events['link.ended']({ linkId: 'same' })
  assert.equal(ui.render(), null)
  events['link.request']({ ...first, requestId: 'device', account: true })
  tree = ui.render()
  assert.ok(
    text(tree).includes('Mac wants to be added as one of YOUR devices. Only allow this if it is your own device.')
  )
  await button(tree, 'Allow').props.onClick()
  assert.equal(responses.at(-1).params.requestId, 'device')
}

// Restore polls distinguish waiting, downloading, interrupted and ready.
{
  let state = 'waiting-for-devices'
  let tick, slow, releaseCancel
  let done = 0,
    entered = 0
  const calls = []
  const ui = component(
    '../src/screens/account/FirstRun.tsx',
    {
      '../../api': {
        ApiError,
        call: async (method) => {
          calls.push(method)
          if (method === 'account.status') return { account: { state } }
          return new Promise((resolve) => {
            releaseCancel = resolve
          })
        }
      },
      '../../hooks/useBackendEvent': eventMock,
      '../../labels': { userMessage },
      './PhraseEntry': {},
      './PhraseFlow': {},
      './useAccount': { defaultDeviceName },
      setInterval: (fn) => {
        tick = fn
      },
      setTimeout: (fn) => {
        slow = fn
      }
    },
    'RestoringStep',
    true
  )
  const restoreProps = {
    onDone: () => {
      done++
    },
    onStartFresh() {},
    onEnterPhrase: () => {
      entered++
    }
  }
  ui.render(restoreProps)
  ui.effects()
  await flush()
  slow()
  let tree = ui.render(restoreProps)
  assert.ok(hasButton(tree, 'Start fresh on this device'))
  state = 'restoring'
  tick()
  await flush()
  tree = ui.render(restoreProps)
  assert.ok(text(tree).includes('Downloading your notes…'))
  assert.equal(hasButton(tree, 'Start fresh on this device'), false)
  state = 'interrupted'
  tick()
  await flush()
  tree = ui.render(restoreProps)
  assert.ok(text(tree).includes('The restore was interrupted. Enter your recovery phrase again.'))
  button(tree, 'Enter recovery phrase again').props.onClick()
  await flush()
  assert.equal(calls.at(-1), 'account.restore.cancel')
  assert.equal(entered, 0, 'do not leave before cancel completes')
  releaseCancel({})
  await flush()
  assert.equal(entered, 1)
  state = 'ready'
  tick()
  await flush()
  assert.equal(done, 1)
}

// Platform naming and labels do not depend on a hardcoded Windows assumption.
for (const [platform, expected] of [
  ['windows', 'Windows PC'],
  ['Win32', 'Windows PC'],
  ['darwin', 'Mac'],
  ['MacIntel', 'Mac'],
  ['linux', 'Linux PC']
]) {
  assert.equal(defaultDeviceName('', platform), expected)
  assert.equal(defaultDeviceName(' Alex ', platform), `Alex's ${expected}`)
}
for (const code of [
  'WRONG_CODE_TYPE',
  'OWNER_PROTECTED',
  'OWNER_ONLY',
  'LAST_ADMIN',
  'ALREADY_MEMBER',
  'DEVICE_CAP',
  'PERSONAL_SPACE',
  'NOT_READY',
  'NOT_ADMIN'
]) {
  assert.equal(userMessage(new ApiError(code, 'raw engine message')), errorMessages[code])
  assert.ok(errorMessages[code])
}

// Desktop command offers match owner-only Delete, non-owner Leave and Personal.
for (const id of ['space.share', 'members.open', 'space.delete', 'space.leave']) registerCommand(id, () => {})
const ctx = {
  space: true,
  note: false,
  editable: false,
  navBack: false,
  navForward: false,
  spaceAdmin: true,
  sharedSpace: true
}
for (const owner of [false, true]) {
  const ids = availableCommands({ ...ctx, spaceOwner: owner }).map((c) => c.id)
  assert.equal(ids.includes('space.delete'), owner)
  assert.equal(ids.includes('space.leave'), !owner)
}
assert.equal(
  availableCommands({ ...ctx, sharedSpace: false }).some((c) =>
    ['space.share', 'members.open', 'space.delete', 'space.leave'].includes(c.id)
  ),
  false
)

// Sidebar and command handlers share the same owner guards, even if invoked
// directly or from a stale menu. Exercise the actual App functions.
{
  const source = ts.createSourceFile('App.tsx', read('../src/App.tsx'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const visit = (node, name) =>
    ts.isFunctionDeclaration(node) && node.name?.text === name
      ? node
      : ts.forEachChild(node, (child) => visit(child, name))
  for (const action of ['Leave', 'Delete']) {
    const name = `request${action}Space`
    const declaration = visit(source, name)
    const confirmations = [],
      toasts = []
    const request = new Function(
      'account',
      'setSpaceConfirm',
      'addToast',
      'errorMessages',
      compile(declaration.getText(source)) + `\nreturn ${name}`
    )(
      { personId: 'owner' },
      (value) => confirmations.push(value),
      (value) => toasts.push(value.message),
      errorMessages
    )
    request({ spaceId: 'personal', kind: 'personal', person: 'owner' })
    assert.equal(confirmations.length, 0)
    request({ spaceId: 'owned', kind: 'shared', person: 'owner' })
    request({ spaceId: 'joined', kind: 'shared', person: 'someone-else' })
    assert.deepEqual(
      confirmations.map((c) => c.spaceId),
      [action === 'Delete' ? 'owned' : 'joined']
    )
    assert.equal(toasts.length, 1)
  }
}

// Account controls rename and remove the intended device, retain the removal
// warning, and keep recovery phrase access in the account section.
{
  const calls = []
  const status = {
    displayName: 'Alex',
    phraseSaved: true,
    devices: [
      { deviceId: 'current', name: 'Windows PC', thisDevice: true, online: true },
      { deviceId: 'other', name: 'Mac', thisDevice: false, online: false }
    ]
  }
  const ui = component(
    '../src/screens/account/AccountSection.tsx',
    {
      '../../components/DeviceVersion': common['../components/DeviceVersion'],
      'lucide-react': {},
      '../../api': {
        call: async (method, params) => {
          calls.push({ method, params })
          return {}
        }
      },
      '../../components/Modal': { Modal: 'Modal' },
      '../../hooks/useToasts': common['../hooks/useToasts'],
      '../../labels': { userMessage },
      '../../ui/ConfirmDialog': { ConfirmDialog: 'ConfirmDialog' },
      './AddDeviceDialog': { AddDeviceDialog: 'AddDeviceDialog' },
      './LogoutDialog': { LogoutDialog: 'LogoutDialog' },
      '@peernotes/shared/logout': { stopSyncingParams: (deviceId, erase) => ({ deviceId, erase }) },
      './PhraseFlow': { PhraseFlow: 'PhraseFlow' },
      './RecoveryFileDialog': { RecoveryFileDialog: 'RecoveryFileDialog' },
      './ServerAiAccessDialog': {},
      './useAccount': { useAccountStatus: () => ({ status, refresh: async () => status }) }
    },
    'AccountSection'
  )
  const accountProps = { onOverlayChange() {} }
  let tree = ui.render(accountProps)
  assert.ok(text(tree).includes('Your account & devices'))
  assert.ok(
    text(tree).includes(
      'Add and manage your own devices. Never use this to give someone else access — share a space instead.'
    )
  )
  // Recovery file entry opens its dialog.
  assert.equal(
    nodes(tree).some((n) => n.type === 'RecoveryFileDialog'),
    false
  )
  button(tree, 'Create recovery file…').props.onClick()
  tree = ui.render(accountProps)
  assert.ok(nodes(tree).some((n) => n.type === 'RecoveryFileDialog'))
  find(tree, (n) => n.type === 'RecoveryFileDialog').props.onClose()
  tree = ui.render(accountProps)
  const other = find(tree, (n) => n.type === 'li' && text(n).includes('Mac'))
  button(other, 'Rename').props.onClick()
  tree = ui.render(accountProps)
  find(tree, (n) => n.type === 'input' && n.props['aria-label'] === 'Device name').props.onChange({
    target: { value: 'Travel Mac' }
  })
  tree = ui.render(accountProps)
  find(tree, (n) => n.type === 'input' && n.props['aria-label'] === 'Device name').props.onBlur()
  await flush()
  assert.deepEqual(calls.at(-1), { method: 'account.device.rename', params: { deviceId: 'other', name: 'Travel Mac' } })
  tree = ui.render(accountProps)
  assert.equal(
    nodes(tree).filter((n) => n.type === 'button' && text(n) === 'Remove device').length,
    1,
    'cannot remove this device'
  )
  button(tree, 'Remove device').props.onClick()
  tree = ui.render(accountProps)
  const confirm = find(
    tree,
    (n) => n.type === 'ConfirmDialog' && n.props.title !== 'Remove the account key from this device'
  )
  assert.ok(text(confirm.props.message).includes('will stop receiving new changes'))
  assert.ok(text(confirm.props.message).includes('the notes it already downloaded'))
  confirm.props.onConfirm()
  await flush()
  assert.deepEqual(
    calls.at(-1),
    { method: 'account.stopSyncing', params: { deviceId: 'other', erase: true } },
    'remote erase is on by default'
  )
  // Unticking "Also erase" removes the device without the erase request.
  button(ui.render(accountProps), 'Remove device').props.onClick()
  tree = ui.render(accountProps)
  const box = find(
    find(tree, (n) => n.type === 'ConfirmDialog' && n.props.title !== 'Remove the account key from this device').props
      .message,
    (n) => n.type === 'input' && n.props.type === 'checkbox'
  )
  assert.equal(box.props.checked, true, 'the erase option starts ticked')
  box.props.onChange({ target: { checked: false } })
  tree = ui.render(accountProps)
  find(
    tree,
    (n) => n.type === 'ConfirmDialog' && n.props.title !== 'Remove the account key from this device'
  ).props.onConfirm()
  await flush()
  assert.deepEqual(calls.at(-1), { method: 'account.stopSyncing', params: { deviceId: 'other', erase: false } })
  // Log out of this device opens its dialog.
  button(ui.render(accountProps), 'Log out of this device…').props.onClick()
  assert.ok(
    nodes(ui.render(accountProps)).some((n) => n.type === 'LogoutDialog'),
    'log out dialog opens'
  )
  button(ui.render(accountProps), 'Add a device').props.onClick()
  assert.ok(nodes(ui.render(accountProps)).some((n) => n.type === 'AddDeviceDialog'))
  button(ui.render(accountProps), 'View recovery phrase').props.onClick()
  assert.ok(nodes(ui.render(accountProps)).some((n) => n.type === 'Modal' && n.props.title === 'Recovery phrase'))
}

// Both settings and Profile surface name-save failures (rather than success).
{
  const status = { displayName: 'Alex', devices: [], phraseSaved: true }
  const ui = component(
    '../src/screens/account/AccountSection.tsx',
    {
      '../../components/DeviceVersion': common['../components/DeviceVersion'],
      'lucide-react': {},
      '../../api': {
        call: async () => {
          throw new ApiError('NOT_WRITABLE', 'read only')
        }
      },
      '../../components/Modal': { Modal: 'Modal' },
      '../../hooks/useToasts': common['../hooks/useToasts'],
      '../../labels': { userMessage },
      '../../ui/ConfirmDialog': { ConfirmDialog: 'ConfirmDialog' },
      './AddDeviceDialog': {},
      './PhraseFlow': {},
      './RecoveryFileDialog': {},
      './LogoutDialog': { LogoutDialog: 'LogoutDialog' },
      '@peernotes/shared/logout': { stopSyncingParams: (deviceId, erase) => ({ deviceId, erase }) },
      './ServerAiAccessDialog': {},
      './useAccount': { useAccountStatus: () => ({ status, refresh: async () => status }) }
    },
    'AccountSection'
  )
  const accountProps = { onOverlayChange() {} }
  let tree = ui.render(accountProps)
  find(tree, (n) => n.type === 'input').props.onChange({ target: { value: 'New name' } })
  tree = ui.render(accountProps)
  await find(tree, (n) => n.type === 'input').props.onBlur()
  tree = ui.render(accountProps)
  assert.ok(text(tree).includes(errorMessages.NOT_WRITABLE))
  assert.equal(find(tree, (n) => n.type === 'input').props.value, 'New name')
  const profile = component(
    '../src/screens/ProfileDialog.tsx',
    {
      ...common,
      '../commands': {},
      '@peernotes/shared/note-save-receipt': { SYNC_RECEIPT_REFRESH_MS: 5000 },
      './account/useAccount': {},
      '../api': {
        call: async (method) => {
          if (method === 'account.status') return status
          if (method === 'account.profile.set') throw new ApiError('NOT_WRITABLE', 'read only')
          return []
        }
      }
    },
    'ProfileDialog'
  )
  profile.render(props)
  profile.effects()
  await flush()
  tree = profile.render(props)
  find(tree, (n) => n.type === 'input').props.onChange({ target: { value: 'New name' } })
  tree = profile.render(props)
  await button(tree, 'Save').props.onClick()
  assert.ok(text(profile.render(props)).includes(errorMessages.NOT_WRITABLE))
}

// Recovery file: create dialog password rules and calls.
{
  const calls = []
  let reply = { canceled: false, fileName: 'PeerNotes recovery 2026-11-30.peernotes-recovery' }
  const saved = []
  const ui = component(
    '../src/screens/account/RecoveryFileDialog.tsx',
    {
      '../../api': {
        call: async (method, params) => {
          calls.push({ method, params })
          if (reply instanceof Error) throw reply
          return reply
        }
      },
      '../../components/Modal': { Modal: 'Modal' },
      '../../labels': { userMessage }
    },
    'RecoveryFileDialog'
  )
  const props = { onClose() {}, onSaved: (name) => saved.push(name) }
  const all = (tree) => [tree, ...nodes(tree).flatMap((n) => [n.props?.actions].filter(Boolean))]
  const findAll = (tree, fn) => {
    for (const t of all(tree)) {
      const hit = nodes(t).find(fn)
      if (hit) return hit
    }
    return undefined
  }
  const modalButton = (tree, label) => findAll(tree, (n) => n.type === 'button' && text(n).trim() === label)
  const typeInto = (tree, id, value) =>
    findAll(tree, (n) => n.type === 'input' && n.props.id === id).props.onChange({ target: { value } })
  let tree = ui.render(props)
  assert.ok(text(tree).includes('cannot recover'), 'warning shown before anything else')
  modalButton(tree, 'Continue').props.onClick()
  tree = ui.render(props)
  assert.equal(modalButton(tree, 'Create file').props.disabled, true, 'empty password')
  typeInto(tree, 'rf-password', 'short1234')
  tree = ui.render(props)
  typeInto(tree, 'rf-confirm', 'short1234')
  tree = ui.render(props)
  assert.equal(modalButton(tree, 'Create file').props.disabled, true, '9 characters')
  assert.ok(text(tree).includes('Use at least 10 characters (9 so far).'))
  typeInto(tree, 'rf-password', 'long enough pw')
  tree = ui.render(props)
  typeInto(tree, 'rf-confirm', 'long enough pX')
  tree = ui.render(props)
  assert.equal(modalButton(tree, 'Create file').props.disabled, true, 'mismatch')
  assert.ok(text(tree).includes("The two passwords don't match."))
  typeInto(tree, 'rf-confirm', 'long enough pw')
  tree = ui.render(props)
  assert.equal(modalButton(tree, 'Create file').props.disabled, false)
  reply = { canceled: true }
  await modalButton(tree, 'Create file').props.onClick()
  await flush()
  tree = ui.render(props)
  assert.deepEqual(calls.at(-1), { method: 'app.recoveryFile.save', params: { password: 'long enough pw' } })
  assert.deepEqual(saved, [], 'cancelled save dialog does not count')
  reply = new ApiError('WEAK_PASSWORD', 'raw')
  await modalButton(tree, 'Create file').props.onClick()
  await flush()
  tree = ui.render(props)
  assert.ok(text(tree).includes(errorMessages.WEAK_PASSWORD))
  reply = { canceled: false, fileName: 'PeerNotes recovery 2026-11-30.peernotes-recovery' }
  await modalButton(tree, 'Create file').props.onClick()
  await flush()
  assert.deepEqual(saved, ['PeerNotes recovery 2026-11-30.peernotes-recovery'])
  assert.equal(
    calls.every((c) => c.method === 'app.recoveryFile.save'),
    true,
    'only the main-process save is called'
  )
}

// First run: restore from a recovery file picks in the main process, then restores with the password.
{
  const calls = []
  let restoreReply = new ApiError('BAD_RECOVERY_FILE', 'raw')
  let started = 0
  const ui = component(
    '../src/screens/account/FirstRun.tsx',
    {
      '../../api': {
        ApiError,
        call: async (method, params) => {
          calls.push({ method, params })
          if (method === 'app.recoveryFile.pick') return { canceled: false, fileName: 'my.peernotes-recovery' }
          if (method === 'app.recoveryFile.restore') {
            if (restoreReply instanceof Error) throw restoreReply
            return restoreReply
          }
          return {}
        }
      },
      '../../hooks/useBackendEvent': eventMock,
      '../../labels': { userMessage },
      './PhraseEntry': {},
      './PhraseFlow': {},
      './useAccount': { defaultDeviceName }
    },
    'FileStep',
    true
  )
  const props = {
    initialDevice: 'Work PC',
    onBack() {},
    onStarted: () => {
      started++
    }
  }
  let tree = ui.render(props)
  const submit = (t) => find(t, (n) => n.type === 'button' && n.props.type === 'submit')
  assert.equal(submit(tree).props.disabled, true, 'no file yet')
  assert.equal(find(tree, (n) => n.type === 'input' && n.props.id === 'fr-file-password').props.disabled, true)
  await button(tree, 'Choose file…').props.onClick()
  await flush()
  tree = ui.render(props)
  assert.ok(text(tree).includes('my.peernotes-recovery'))
  find(tree, (n) => n.type === 'input' && n.props.id === 'fr-file-password').props.onChange({
    target: { value: 'the password' }
  })
  tree = ui.render(props)
  await find(tree, (n) => n.type === 'form').props.onSubmit({ preventDefault() {} })
  await flush()
  tree = ui.render(props)
  assert.deepEqual(calls.at(-1), {
    method: 'app.recoveryFile.restore',
    params: { password: 'the password', deviceName: 'Work PC' }
  })
  assert.ok(text(tree).includes('The password is wrong or the file is damaged.'))
  assert.equal(started, 0)
  restoreReply = { state: 'waiting-for-devices' }
  await find(tree, (n) => n.type === 'form').props.onSubmit({ preventDefault() {} })
  await flush()
  assert.equal(started, 1, 'goes to the restore progress screen')
  assert.equal(
    calls.some((c) => c.method === 'account.restore'),
    false,
    'the renderer never sends the file itself'
  )
}
for (const code of ['WEAK_PASSWORD', 'BAD_RECOVERY_FILE', 'RECOVERY_FILE_TOO_NEW', 'NOT_RECOVERY_FILE']) {
  assert.equal(userMessage(new ApiError(code, 'raw engine message')), errorMessages[code])
}

// Device keys: devices without the account key
// hide phrase actions; seed holders can remove the key; a fallback link warns.
for (const hasAccountKey of [true, false]) {
  const calls = []
  const toasts = []
  const status = {
    displayName: 'Alex',
    phraseSaved: true,
    hasAccountKey,
    devices: [{ deviceId: 'current', name: 'Windows PC', thisDevice: true, online: true }]
  }
  const ui = component(
    '../src/screens/account/AccountSection.tsx',
    {
      '../../components/DeviceVersion': common['../components/DeviceVersion'],
      'lucide-react': {},
      '../../api': {
        call: async (method, params) => {
          calls.push({ method, params })
          return { removed: true, hasAccountKey: false }
        }
      },
      '../../components/Modal': { Modal: 'Modal' },
      '../../hooks/useToasts': { useToasts: () => ({ add: (t) => toasts.push(t.message) }) },
      '../../labels': { userMessage },
      '../../ui/ConfirmDialog': { ConfirmDialog: 'ConfirmDialog' },
      './AddDeviceDialog': {},
      './LogoutDialog': { LogoutDialog: 'LogoutDialog' },
      '@peernotes/shared/logout': { stopSyncingParams: (deviceId, erase) => ({ deviceId, erase }) },
      './PhraseFlow': {},
      './RecoveryFileDialog': {},
      './ServerAiAccessDialog': {},
      './useAccount': { useAccountStatus: () => ({ status, refresh: async () => status }) }
    },
    'AccountSection'
  )
  const props = { onOverlayChange() {} }
  let tree = ui.render(props)
  const has = (label) => nodes(tree).some((n) => n.type === 'button' && text(n).trim() === label)
  assert.equal(has('View recovery phrase'), hasAccountKey)
  assert.equal(has('Create recovery file…'), hasAccountKey)
  assert.equal(has('Remove account key…'), hasAccountKey)
  assert.equal(text(tree).includes("This device doesn't hold your account key"), !hasAccountKey)
  if (hasAccountKey) {
    const dialog = () =>
      find(
        ui.render(props),
        (n) => n.type === 'ConfirmDialog' && n.props.title === 'Remove the account key from this device'
      )
    assert.equal(dialog().props.open, false)
    button(tree, 'Remove account key…').props.onClick()
    tree = ui.render(props)
    assert.equal(dialog().props.open, true)
    dialog().props.onConfirm()
    await flush()
    assert.deepEqual(calls.at(-1), { method: 'account.dropAccountKey', params: {} })
    assert.deepEqual(toasts, ['Account key removed from this device'])
  }
}
{
  const toasts = []
  const handlers = {}
  const ui = component(
    '../src/screens/LinkApprovalPrompt.tsx',
    {
      '../api': { call: async () => ({}) },
      '@radix-ui/react-dialog': {
        Root: 'Root',
        Portal: 'Portal',
        Overlay: 'Overlay',
        Content: 'Content',
        Title: 'Title',
        Description: 'Description',
        Close: 'Close'
      },
      '../hooks/useBackendEvent': {
        useBackendEvent: (name, cb) => {
          handlers[name] = cb
        }
      },
      '../hooks/useToasts': { useToasts: () => ({ add: (t) => toasts.push(t.message) }) },
      '../labels': { userMessage }
    },
    'LinkApprovalPrompt'
  )
  ui.render({})
  ui.effects()
  handlers['link.request']({ linkId: 'l', requestId: 'r', account: true, deviceLabel: 'Laptop', role: 'admin' })
  const tree = ui.render({})
  const allow = find(tree, (n) => n.type === 'button' && /^(Allow|Add device|Add this device)/.test(text(n).trim()))
  await allow.props.onClick()
  await flush()
  assert.deepEqual(toasts, [], 'approving an account link shows no extra notice')
}
for (const code of ['NO_ACCOUNT_KEY', 'LAST_ACCOUNT_KEY']) {
  assert.equal(userMessage(new ApiError(code, 'raw engine message')), errorMessages[code])
}

{
  const reads = []
  const toasts = []
  const clipboard = []
  let saveReady
  let closed = 0
  let failSave = false
  const ui = component(
    '../src/screens/ExportDialog.tsx',
    {
      '@peernotes/editor': {
        exportNoteAs: async (format, input) => {
          assert.equal(input.webImages, false)
          assert.equal(input.body, 'saved Markdown')
          assert.equal(await input.loadAttachment('abc'), 'data:image/png;base64,aA==')
          return { content: 'embedded images', missing: format === 'txt' ? 2 : 0 }
        }
      },
      '../components/Modal': { Modal: 'Modal' },
      '../hooks/useToasts': { useToasts: () => ({ add: (toast) => toasts.push(toast) }) },
      '../settings-runtime': { useSetting: () => [false] },
      '../labels': { userMessage: (e) => e.message },
      '../api': {
        call: async (method, params) => {
          reads.push([method, params])
          if (method === 'notes.get') return { name: 'Quarterly', body: 'saved Markdown' }
          if (method === 'attachments.list') return []
          if (method === 'attachment.get') return { mime: 'image/png', data: 'aA==' }
          if (method === 'app.noteFile') {
            if (failSave) throw new Error('Drive unavailable')
            return { fileName: 'Quarterly.txt' }
          }
        }
      },
      navigator: { clipboard: { writeText: async (content) => clipboard.push(content) } }
    },
    'ExportDialog'
  )
  const props = {
    spaceId: 'space',
    noteId: 'opened-note',
    noteTitles: [],
    flush: () =>
      new Promise((resolve) => {
        saveReady = resolve
      }),
    onClose: () => closed++
  }
  const save = () => find(ui.render(props), (node) => node.props['aria-label'] === 'Save Plain text')
  failSave = true
  save().props.onClick()
  assert.equal(save().props['aria-disabled'], true)
  save().props.onClick()
  assert.deepEqual(reads, [], 'no data is read before pending edits are flushed')
  saveReady(true)
  await flush()
  assert.deepEqual(reads[0], ['notes.get', { spaceId: 'space', noteId: 'opened-note' }])
  assert.equal(reads.filter(([method]) => method === 'app.noteFile').length, 1)
  assert.equal(text(find(ui.render(props), (node) => node.props.role === 'alert')), 'Drive unavailable')
  assert.equal(closed, 0)

  failSave = false
  save().props.onClick()
  saveReady(true)
  await flush()
  assert.equal(closed, 1)
  assert.equal(toasts[0].message, 'Saved Quarterly.txt 2 images not on this device were left out.')
  assert.equal(toasts[0].action.label, 'Show in folder')
  toasts[0].action.onClick()
  assert.deepEqual(reads.at(-1), ['app.showNoteFile', undefined])

  button(ui.render(props), 'Copy as Markdown text').props.onClick()
  saveReady(true)
  await flush()
  assert.deepEqual(clipboard, ['saved Markdown'], 'copied text never carries embedded image data')
  assert.equal(closed, 2)
}

console.log('account-sharing desktop regressions passed')
