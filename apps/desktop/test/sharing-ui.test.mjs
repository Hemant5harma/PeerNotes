// Run the actual components with small hook/native stubs, without a GUI or camera.
// Imported by join-link.test.mjs so these regressions run in the normal suite.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import ts from 'typescript'
import * as styleTokens from '../../mobile/src/theme/tokens.ts'
import * as qrStyle from '../../../packages/shared/src/qr-style.ts'
import * as recoveryFileRules from '../../../packages/shared/src/recovery-file.ts'
import * as deviceKeyText from '../../../packages/shared/src/device-keys.ts'
import { parseJoinLink } from '../src/joinLink.ts'
import { parseLinkQr, LINK_QR_PREFIX } from '../../mobile/src/qr.ts'

const read = (file) => fs.readFileSync(new URL(file, import.meta.url), 'utf8')
const compile = (source) =>
  ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React, esModuleInterop: true }
  }).outputText
const flush = async () => {
  for (let i = 0; i < 12; i++) await Promise.resolve()
}
const link = { linkId: 'link-id', code: '1234 5678', expires: Date.now() + 600000, role: 'editor' }
const notice = 'That isn’t a PeerNotes code.'
const scanNotice = "That isn't a PeerNotes code."

function component(file, mocks, name = 'default', exposeLocal = false) {
  const slots = []
  const effects = []
  let cursor = 0
  const memo = (fn, deps) => {
    const index = cursor++
    const previous = slots[index]
    if (!previous || !deps || deps.some((value, i) => value !== previous.deps?.[i])) {
      slots[index] = { value: fn(), deps }
    }
    return slots[index].value
  }
  const react = {
    createElement: (type, props, ...children) => ({ type, props: { ...props, children: children.flat() } }),
    Fragment: 'Fragment',
    useState: (initial) => {
      const index = cursor++
      if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial
      return [
        slots[index],
        (value) => {
          slots[index] = typeof value === 'function' ? value(slots[index]) : value
        }
      ]
    },
    useRef: (value) => memo(() => ({ current: value }), []),
    useMemo: memo,
    useCallback: (fn, deps) => memo(() => fn, deps),
    useEffect: (fn, deps) => {
      const index = cursor++
      const previous = slots[index]
      if (!previous || !deps || deps.some((value, i) => value !== previous.deps?.[i])) {
        previous?.cleanup?.()
        const current = { deps, cleanup: null }
        slots[index] = current
        effects.push(() => {
          current.cleanup = fn()
          return current.cleanup
        })
      }
    }
  }
  const exports = {}
  const require = (id) => {
    if (id === 'react') return { __esModule: true, default: react, ...react }
    // Style tokens are plain values with no native code: serve the real module.
    if (!(id in mocks) && id.endsWith('theme/tokens')) return styleTokens
    if (!(id in mocks) && id === '@peernotes/shared/qr-style') return qrStyle
    if (!(id in mocks) && id === '@peernotes/shared/recovery-file') return recoveryFileRules
    if (!(id in mocks) && id === '@peernotes/shared/device-keys') return deviceKeyText
    assert.ok(id in mocks, `Missing mock for ${id} in ${file}`)
    return mocks[id]
  }
  const source = compile(read(file)) + (exposeLocal ? `\nexports[${JSON.stringify(name)}] = ${name}` : '')
  new Function('require', 'exports', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'navigator', source)(
    require,
    exports,
    mocks.setInterval ?? (() => 1),
    () => {},
    mocks.setTimeout ?? (() => 1),
    () => {},
    mocks.navigator
  )
  return {
    render: (props = {}) => {
      cursor = 0
      return exports[name](props)
    },
    effects: () =>
      effects
        .splice(0)
        .map((effect) => effect())
        .filter((cleanup) => typeof cleanup === 'function')
  }
}

function nodes(tree) {
  if (!tree || typeof tree !== 'object') return []
  if (Array.isArray(tree)) return tree.flatMap(nodes)
  return [tree, ...nodes(tree.props?.children), ...nodes(tree.props?.actions)]
}
const find = (tree, predicate) => {
  const node = nodes(tree).find(predicate)
  assert.ok(node, 'Expected control in rendered component')
  return node
}
const text = (node) =>
  nodes(node)
    .flatMap((n) => n.props?.children ?? [])
    .filter((c) => typeof c === 'string' || typeof c === 'number')
    .join('')
class ApiError extends Error {
  constructor(code) {
    super(code)
    this.code = code
  }
}
const api = { ApiError, call: async () => ({}) }
const events = { useBackendEvent: () => {} }
const deviceVersions = { DeviceVersion: 'DeviceVersion', useDeviceVersions: () => [] }
const labels = { userMessage: (e) => e.message }

// Cancel stays enabled while a code join is pending and suppresses stale success.
for (const closeWith of ['cancel', 'close', 'unmount']) {
  const calls = []
  let resolveJoin
  let closed = 0
  let joined = 0
  const ui = component(
    '../src/screens/JoinModal.tsx',
    {
      '../components/Modal': { Modal: 'Modal' },
      '../hooks/useBackendEvent': events,
      '../labels': labels,
      '../api': {
        ...api,
        call: (method, params) => {
          calls.push({ method, params })
          return method === 'join.withCode'
            ? new Promise((resolve) => {
                resolveJoin = resolve
              })
            : Promise.resolve()
        }
      }
    },
    'JoinModal'
  )
  const props = {
    initialCode: '12345678',
    onClose: () => {
      closed++
    },
    onJoined: () => {
      joined++
    }
  }
  let tree = ui.render(props)
  const cleanups = ui.effects()
  assert.equal(find(tree, (n) => n.type === 'input').props.value, '1234 5678')
  const pending = find(tree, (n) => n.type === 'button' && text(n) === 'Join').props.onClick()
  tree = ui.render(props)
  assert.equal(find(tree, (n) => n.type === 'button' && text(n) === 'Join').props.disabled, true)
  const cancel = find(tree, (n) => n.type === 'button' && text(n) === 'Cancel')
  assert.notEqual(cancel.props.disabled, true)
  if (closeWith === 'cancel') await cancel.props.onClick()
  else if (closeWith === 'close') {
    tree.props.onClose()
    await flush()
  } else cleanups.forEach((cleanup) => cleanup())
  resolveJoin()
  await pending
  assert.deepEqual(calls, [
    { method: 'join.withCode', params: { code: '12345678' } },
    { method: 'join.cancel', params: {} }
  ])
  assert.equal(joined, 0)
  assert.equal(closed, closeWith === 'unmount' ? 0 : 1)
}

// ShareDialog builds a code QR and its copy action copies the formatted code.
const qrValues = []
const qrOptions = []
const copied = []
const share = component(
  '../src/screens/ShareDialog.tsx',
  {
    '../components/DeviceVersion': deviceVersions,
    'lucide-react': { Copy: 'Copy', Link2: 'Link2', UserPlus: 'UserPlus' },
    qrcode: {
      toDataURL: async (value, options) => {
        qrValues.push(value)
        qrOptions.push(options)
        return 'data:image/png;base64,qr'
      }
    },
    '../api': {
      call: async (method) =>
        method === 'link.create'
          ? link
          : method === 'members.list'
            ? { persons: [{ personId: 'me', role: 'admin', status: 'active', isMe: true, owner: true }], devices: [] }
            : []
    },
    '../components/Modal': { Modal: 'Modal' },
    '../hooks/useBackendEvent': events,
    '../hooks/useToasts': { useToasts: () => ({ add: () => {} }) },
    '../labels': labels,
    '../ui/ConfirmDialog': { ConfirmDialog: 'ConfirmDialog' },
    navigator: { clipboard: { writeText: async (value) => copied.push(value) } }
  },
  'ShareDialog'
)
const shareProps = { spaceId: 'team', spaceName: 'Team', onClose: () => {} }
share.render(shareProps)
share.effects()
await flush()
let shareTree = share.render(shareProps)
share.effects()
await flush()
await find(shareTree, (n) => n.type === 'button' && text(n).includes('Create code')).props.onClick()
await flush()
shareTree = share.render(shareProps)
share.effects()
await flush()
assert.deepEqual(qrValues, ['peernotes://link?c=12345678'])
// Branded QR: level H, dark on white in every theme, logo over the centre.
assert.equal(qrOptions[0].errorCorrectionLevel, 'H')
assert.deepEqual(qrOptions[0].color, { dark: '#15191F', light: '#FFFFFF' })
const qrTree = share.render(shareProps)
assert.equal(find(qrTree, (n) => n.props?.className === 'link-qr-logo').props.src, qrStyle.QR_LOGO_DATA_URL)
assert.equal(find(qrTree, (n) => n.props?.className === 'link-qr-logo').props.alt, '')
await find(shareTree, (n) => n.type === 'button' && text(n).includes('Copy code')).props.onClick()
assert.deepEqual(copied, ['1234 5678'])

// The removed folder mode cannot offer to create an empty shared space.
const folderCalls = []
const folderShare = component(
  '../src/screens/ShareDialog.tsx',
  {
    '../components/DeviceVersion': deviceVersions,
    'lucide-react': {},
    qrcode: {},
    '../api': { call: async (method) => folderCalls.push(method) },
    '../components/Modal': { Modal: 'Modal' },
    '../hooks/useBackendEvent': events,
    '../hooks/useToasts': { useToasts: () => ({ add: () => {} }) },
    '../labels': labels,
    '../ui/ConfirmDialog': { ConfirmDialog: 'ConfirmDialog' }
  },
  'ShareDialog'
)
const folderTree = folderShare.render({ spaceId: null, folderName: 'Old folder', onClose: () => {} })
folderShare.effects()
await flush()
assert.ok(text(folderTree).includes('No space selected.'))
assert.equal(
  nodes(folderTree).some((n) => text(n).includes('Create shared space')),
  false
)
assert.deepEqual(folderCalls, [])

// Share and Members respect canShare without disabling unrelated space actions.
for (const canShare of [false, true]) {
  const radix = {
    Root: 'Root',
    Trigger: 'Trigger',
    Content: 'Content',
    Item: 'Item',
    Portal: 'Portal',
    Separator: 'Separator',
    Sub: 'Sub',
    SubTrigger: 'SubTrigger',
    SubContent: 'SubContent'
  }
  const titlebar = component(
    '../src/shell/TitleBar.tsx',
    {
      '@radix-ui/react-context-menu': radix,
      '@radix-ui/react-dropdown-menu': radix,
      '@radix-ui/react-tooltip': radix,
      'lucide-react': {},
      '../command-icons': { commandIcon: (name) => name },
      '../commands': { run: () => {}, shortcutLabel: () => '' }
    },
    'TitleBar'
  )
  const tree = titlebar.render({ layout: 'three', hasSpace: true, canShare, tabs: [] })
  assert.equal(find(tree, (n) => n.props?.className?.includes('titlebar-share')).props.disabled, !canShare)
  assert.equal(find(tree, (n) => n.type === 'Item' && text(n).includes('Share & members')).props.disabled, !canShare)
}

// Execute the actual App command callbacks and OS URL block, extracted with TS.
const appSource = ts.createSourceFile(
  'App.tsx',
  read('../src/App.tsx'),
  ts.ScriptTarget.Latest,
  true,
  ts.ScriptKind.TSX
)
const visit = (node, predicate) => {
  if (predicate(node)) return node
  return ts.forEachChild(node, (child) => visit(child, predicate))
}
for (const command of ['space.share', 'members.open']) {
  const callback = visit(
    appSource,
    (n) =>
      ts.isCallExpression(n) &&
      n.expression.getText(appSource) === 'registerCommand' &&
      n.arguments[0]?.text === command
  ).arguments[1]
  for (const selectedSpace of [null, { kind: 'personal' }, { kind: 'shared' }]) {
    let opened = 0
    new Function('selectedSpace', 'setShareOpen', 'setShareTarget', compile(`(${callback.getText(appSource)})()`))(
      selectedSpace,
      () => {
        opened++
      },
      () => {}
    )
    assert.equal(opened, selectedSpace?.kind === 'shared' ? 1 : 0)
  }
}
const urlBlock = visit(
  appSource,
  (n) => ts.isIfStatement(n) && n.expression.getText(appSource) === "name === 'command'"
).thenStatement
for (const [url, expected] of [
  ['peernotes://join?i=old', notice],
  ['peernotes://other', notice],
  ['peernotes://link?c=12345678', '12345678']
]) {
  const results = []
  new Function('data', 'parseJoinLink', 'addToast', 'setJoinCode', 'setJoinOpen', compile(urlBlock.getText(appSource)))(
    { command: 'open-url', url },
    parseJoinLink,
    (toast) => results.push(toast.message),
    (code) => results.push(code),
    () => {}
  )
  assert.deepEqual(results, [expected])
}

const colors = new Proxy({}, { get: () => '#000000' })
const native = {
  StyleSheet: { create: (styles) => styles },
  Platform: { OS: 'android' },
  Linking: {},
  ActivityIndicator: 'ActivityIndicator',
  Text: 'Text',
  View: 'View',
  ScrollView: 'ScrollView',
  TextInput: 'TextInput',
  KeyboardAvoidingView: 'KeyboardAvoidingView',
  TouchableOpacity: 'TouchableOpacity'
}
const mobileUi = {
  Body: 'Body',
  Button: 'Button',
  Header: 'Header',
  Notice: 'Notice',
  Screen: 'Screen',
  Title: 'Title'
}
const account = {
  LINK_TIMEOUT_MS: 300000,
  defaultDeviceName: () => 'Phone',
  markOnboarded: async () => {},
  formatCodeInput: (raw) => raw.replace(/\D/g, '').replace(/^(\d{4})(\d)/, '$1 $2')
}
const mobileMocks = {
  'react-native': native,
  'lucide-react-native': {
    Circle: 'Circle',
    CircleCheck: 'CircleCheck',
    Link: 'Link',
    LockKeyhole: 'LockKeyhole',
    ScanLine: 'ScanLine'
  },
  '../api': api,
  '../account': account,
  '../account/ui': mobileUi,
  '../hooks/useBackendEvent': events,
  '../labels': labels,
  '../selectedSpace': { setSelectedSpace() {} },
  '../theme': { useTheme: () => ({ colors, sync: colors }) }
}

// Scanner context selects the appropriate RPC; QRs that are not code links never call one.
for (const fromSpace of [false, true]) {
  const calls = []
  const nav = { current: { params: { space: fromSpace } }, reset: () => {} }
  const scanner = component('../../mobile/src/screens/ScanQr.tsx', {
    ...mobileMocks,
    '../foreground': { requestSyncNotificationPermission: async () => {} },
    '../api': {
      ...api,
      call: async (method, params) => {
        calls.push({ method, params })
        return { spaceId: 'joined-space' }
      }
    },
    '../nav': { useNav: () => nav, useBackHandler: () => {} },
    '../qr': { parseLinkQr },
    'expo-camera': { CameraView: 'CameraView', useCameraPermissions: () => [{ granted: true }, () => {}] }
  })
  let tree = scanner.render()
  find(tree, (n) => n.type === 'CameraView').props.onBarcodeScanned({ data: 'peernotes://join?i=ybndrfg8' })
  tree = scanner.render()
  assert.ok(text(tree).includes(scanNotice))
  assert.equal(calls.length, 0)
  find(tree, (n) => n.type === 'CameraView').props.onBarcodeScanned({ data: 'peernotes://link?c=12345678' })
  await flush()
  assert.deepEqual(calls, [
    {
      method: fromSpace ? 'join.withCode' : 'account.link.join',
      params: fromSpace ? { code: '12345678' } : { code: '12345678', deviceName: 'Phone' }
    }
  ])
}

// JoinSpace prefills deep-link codes; without a code it waits for one.
for (const params of [{ code: '12345678' }, {}]) {
  const calls = []
  const screen = component('../../mobile/src/screens/JoinSpace.tsx', {
    ...mobileMocks,
    '../api': {
      ...api,
      call: async (method, params) => {
        calls.push({ method, params })
        return { spaceId: 'joined-space' }
      }
    },
    '../nav': { useNav: () => ({ current: { params }, reset: () => {} }), useBackHandler: () => {} }
  })
  const tree = screen.render()
  const join = find(tree, (n) => n.type === 'Button' && n.props.label === 'Join space')
  assert.equal(calls.length, 0)
  if (params.code) {
    assert.equal(find(tree, (n) => n.type === 'TextInput').props.value, '1234 5678')
    await join.props.onPress()
    assert.deepEqual(calls, [{ method: 'join.withCode', params: { code: '12345678' } }])
  } else {
    assert.equal(find(tree, (n) => n.type === 'TextInput').props.value, '')
    assert.equal(join.props.disabled, true)
  }
}

// Deep-link handling routes to JoinSpace without capturing a space or joining.
const deeplinks = ts.createSourceFile(
  'deeplinks.ts',
  read('../../mobile/src/deeplinks.ts'),
  ts.ScriptTarget.Latest,
  true
)
const handle = visit(deeplinks, (n) => ts.isFunctionDeclaration(n) && n.name?.text === 'handle')
for (const [link, params] of [[{ kind: 'link', code: '12345678' }, { code: '12345678' }]]) {
  const routes = []
  const run = new Function(compile(handle.getText(deeplinks)) + '\nreturn handle')()
  await run(link, { name: 'home' }, (name, params) => routes.push({ name, params }))
  assert.deepEqual(routes, [{ name: 'joinSpace', params }])
}

// Both apps explain the Personal-space guard and use a neutral admin message.
for (const file of ['../src/labels.ts', '../../mobile/src/labels.ts']) {
  const exports = {}
  new Function('require', 'exports', compile(read(file)))(() => api, exports)
  assert.equal(
    exports.errorMessages.PERSONAL_SPACE,
    'Your Personal space is private and cannot be shared. Create a shared space instead.'
  )
  assert.equal(exports.errorMessages.NOT_ADMIN, 'Only admins of this space can do that.')
}

// Mobile outgoing QRs use only digits; sharing a space includes its actual name.
for (const screen of ['Invite', 'LinkDevice']) {
  const shares = []
  const ui = component(
    `../../mobile/src/screens/${screen}.tsx`,
    {
      ...mobileMocks,
      'react-native': { ...native, Share: { share: async (message) => shares.push(message) } },
      '../api': {
        call: async (method) =>
          method.endsWith('link.create')
            ? link
            : method === 'spaces.list'
              ? [{ spaceId: 'team', name: 'Team Notes' }]
              : []
      },
      '../nav': { useNav: () => ({ current: { params: { spaceId: 'team' } }, pop: () => {} }) },
      '../qr': { LINK_QR_PREFIX },
      'react-native-qrcode-svg': 'QRCode',
      'expo-clipboard': { setStringAsync: async () => {} }
    },
    screen === 'Invite' ? 'InviteCode' : 'default'
  )
  ui.render()
  ui.effects()
  await flush()
  let tree = ui.render()
  if (screen === 'Invite') {
    find(tree, (n) => n.props.accessibilityLabel === 'Create code').props.onPress()
    await flush()
    tree = ui.render()
    await find(tree, (n) => n.type === 'Button' && n.props.label === 'Share code').props.onPress()
    assert.deepEqual(shares, [{ message: 'Join my PeerNotes space "Team Notes" with code 1234 5678' }])
  } else {
    assert.equal(
      nodes(tree).some(
        (n) =>
          (n.type === 'Button' && /share/i.test(n.props.label)) ||
          (n.type === 'TouchableOpacity' && text(n) === 'Share')
      ),
      false
    )
  }
  assert.equal(find(tree, (n) => n.type === 'QRCode').props.value, 'peernotes://link?c=12345678')
  // Branded QR: level H, fixed dark-on-white (never theme colours), tile logo at 22 %.
  const qrProps = find(tree, (n) => n.type === 'QRCode').props
  assert.equal(qrProps.ecl, 'H')
  assert.equal(qrProps.color, qrStyle.QR_DARK)
  assert.equal(qrProps.backgroundColor, qrStyle.QR_LIGHT)
  assert.equal(qrProps.logoSVG, qrStyle.QR_LOGO_SVG)
  assert.equal(qrProps.logoBackgroundColor, qrStyle.QR_LIGHT)
  assert.ok(qrProps.logoSize / qrProps.size <= 0.25)
}

console.log('sharing-ui regressions passed')

export { component, nodes, find, text, flush, compile, read, ApiError }
