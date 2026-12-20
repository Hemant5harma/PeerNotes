// Pure-logic tests for QR / deep-link parsing (src/qr.ts, src/deeplinks.ts parse helpers).
import assert from 'node:assert/strict'
import { parseLinkQr } from '../src/qr.ts'
import { component, find, flush, text } from './component-harness.mjs'

assert.equal(parseLinkQr('peernotes://link?c=12345678'), '12345678')
assert.equal(parseLinkQr('peernotes://link?c=1234'), null)
assert.equal(parseLinkQr('peernotes://join?i=ybndrfg8'), null)
assert.equal(parseLinkQr(''), null)
assert.equal(parseLinkQr('hello'), null)
assert.equal(parseLinkQr('https://example.com'), null)

class ApiError extends Error {
  constructor(code) {
    super(code)
    this.code = code
  }
}

const timeoutMs = 4500
const joined = { spaceId: 'joined-space' }
const qrData = 'peernotes://link?c=12345678'
const native = Object.fromEntries(
  ['ActivityIndicator', 'KeyboardAvoidingView', 'ScrollView', 'Text', 'TextInput', 'View'].map((name) => [name, name])
)

function setup(file, { params = {}, permission = { granted: true } } = {}) {
  const calls = []
  let resolve
  let reject
  const response = new Promise((ok, fail) => {
    resolve = ok
    reject = fail
  })
  const screen = component(file, {
    'react-native': {
      ...native,
      Platform: { OS: 'android' },
      StyleSheet: { create: (styles) => styles }
    },
    'lucide-react-native': { ScanLine: 'ScanLine' },
    'expo-camera': { CameraView: 'CameraView', useCameraPermissions: () => [permission, () => {}] },
    '../api': {
      ApiError,
      call: (method, args, options) => {
        calls.push([method, args, options])
        return method === 'join.cancel' ? Promise.resolve() : response
      }
    },
    '../account': {
      LINK_TIMEOUT_MS: timeoutMs,
      defaultDeviceName: () => 'Phone',
      formatCodeInput: (code) => code.replace(/^(\d{4})(\d{4})$/, '$1 $2'),
      markOnboarded: async () => calls.push(['markOnboarded'])
    },
    '../account/ui': { Body: 'Body', Button: 'Button', Header: 'Header', Notice: 'Notice', Screen: 'Screen' },
    '../hooks/useBackendEvent': { useBackendEvent() {} },
    '../labels': { userMessage: (error) => error.message },
    '../foreground': { requestSyncNotificationPermission: async () => calls.push(['notifications']) },
    '../nav': {
      useBackHandler() {},
      useNav: () => ({
        current: { params },
        pop: () => calls.push(['pop']),
        replace: (route) => calls.push(['replace', route]),
        reset: (route) => calls.push(['reset', route])
      })
    },
    '../qr': { parseLinkQr },
    '../selectedSpace': { setSelectedSpace: (id) => calls.push(['select', id]) },
    '../theme': { useTheme: () => ({ colors: {} }) }
  })
  return { screen, calls, resolve, reject }
}

const button = (tree, label) => find(tree, (n) => n.type === 'Button' && n.props.label === label).props
const camera = (tree) => find(tree, (n) => n.type === 'CameraView').props
const joinRequest = ['join.withCode', { code: '12345678' }, { timeoutMs }]
const joinedNavigation = [
  ['select', joined.spaceId],
  ['reset', 'home']
]

{
  const { screen, calls, resolve } = setup('../src/screens/JoinSpace.tsx', { params: { code: '12345678' } })
  const tree = screen.render()
  assert.deepEqual(calls, [], 'a prefilled code waits for the user to join')
  const joining = button(tree, 'Join space').onPress()
  assert.deepEqual(calls, [joinRequest])
  assert.match(text(screen.render()), /Waiting for approval/)
  resolve(joined)
  await joining
  assert.deepEqual(calls, [joinRequest, ...joinedNavigation])
}

{
  const { screen, calls, reject } = setup('../src/screens/JoinSpace.tsx', { params: { code: '12345678' } })
  const joining = button(screen.render(), 'Join space').onPress()
  button(screen.render(), 'Cancel').onPress()
  reject(new ApiError('JOIN_CANCELLED'))
  await joining
  assert.deepEqual(calls, [joinRequest, ['join.cancel', {}, undefined]])
  assert.equal(button(screen.render(), 'Join space').disabled, false)
}

for (const space of [true, false]) {
  const { screen, calls, resolve } = setup('../src/screens/ScanQr.tsx', { params: { space } })
  camera(screen.render()).onBarcodeScanned({ data: qrData })
  const request = space ? joinRequest : ['account.link.join', { code: '12345678', deviceName: 'Phone' }, { timeoutMs }]
  assert.deepEqual(calls, [request])
  resolve(joined)
  await flush()
  assert.deepEqual(calls, [
    request,
    ...(space ? joinedNavigation : [['markOnboarded'], ['reset', 'home'], ['notifications']])
  ])
}

{
  const { screen, calls, reject } = setup('../src/screens/ScanQr.tsx', { params: { space: true } })
  camera(screen.render()).onBarcodeScanned({ data: qrData })
  reject(new ApiError('JOIN_DENIED'))
  await flush()
  const tree = screen.render()
  assert.deepEqual(calls, [joinRequest])
  assert.match(text(tree), /JOIN_DENIED/)
  assert.equal(typeof camera(tree).onBarcodeScanned, 'function')
}

for (const space of [true, false]) {
  for (const granted of [true, false]) {
    const { screen, calls } = setup('../src/screens/ScanQr.tsx', {
      params: { space },
      permission: { granted, canAskAgain: true }
    })
    button(screen.render(), 'Enter the code instead').onPress()
    assert.deepEqual(calls, [space ? ['pop'] : ['replace', 'join']])
  }
}

console.log('qr.test: ok')
