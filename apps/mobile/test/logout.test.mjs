// Log out of this device on Android: run the
// real screen with the real shared step logic and a controlled account.logout.
import assert from 'node:assert/strict'
import { component, nodes, find, flush, compile, read, text } from './component-harness.mjs'

const logout = {}
new Function('require', 'exports', compile(read('../../../packages/shared/src/logout.ts')))(() => ({}), logout)

const theme = { colors: new Proxy({}, { get: () => 'theme-color' }), elevation: { raised: {}, overlay: {} } }
const ui = Object.fromEntries(['Screen', 'Header', 'Body', 'Title', 'Button', 'Notice'].map((name) => [name, name]))
const native = {
  ActivityIndicator: 'ActivityIndicator',
  ScrollView: 'ScrollView',
  StyleSheet: { create: (x) => x },
  Text: 'Text',
  TextInput: 'TextInput',
  TouchableOpacity: 'TouchableOpacity',
  View: 'View'
}

function screen({ results, auth = 'ok' }) {
  const calls = []
  const authAsked = []
  const popped = []
  const ui2 = component('../src/screens/Logout.tsx', {
    'react-native': native,
    'lucide-react-native': { Smartphone: 'Smartphone' },
    '../api': {
      call: async (method, params) => {
        calls.push({ method, params })
        return results.shift()
      }
    },
    '../account/deviceAuth': {
      requireDeviceAuth: async (reason) => {
        authAsked.push(reason)
        return auth
      }
    },
    '../account/ui': ui,
    '../labels': { userMessage: (e) => String(e && e.message) },
    '../nav': {
      useNav: () => ({
        pop() {
          popped.push(true)
        }
      })
    },
    '../theme': { useTheme: () => theme },
    '@peernotes/shared/logout': logout
  })
  return { ui: ui2, calls, authAsked, popped }
}

const buttonOf = (tree, label) =>
  find(tree, (n) => n.props.accessibilityLabel === label || (n.type === 'Button' && n.props.label === label))
const press = (tree, label) => buttonOf(tree, label).props.onPress()

{
  const s = screen({ results: [] })
  const tree = s.ui.render()
  assert.ok(text(tree).includes('Logging out erases the notes, spaces, and account key stored on this phone.'))
  assert.ok(text(tree).includes('Unsynced changes on this phone will be erased.'))
  assert.equal(buttonOf(tree, 'Log out and erase').props.accessibilityRole, 'button')
  press(tree, 'Cancel')
  assert.equal(s.popped.length, 1)
  assert.equal(s.authAsked.length, 0)
}

// Last device: asks for unlock, then for the typed word, then erases.
{
  const s = screen({
    results: [
      { erased: false, lastDevice: true, phraseSaved: false },
      { erased: true, lastDevice: true }
    ]
  })
  let tree = s.ui.render()
  press(tree, 'Log out and erase')
  await flush()
  assert.deepEqual(s.authAsked, ['Log out of this device'], 'device unlock is asked first')
  assert.deepEqual(s.calls.at(-1), { method: 'account.logout', params: {} })
  tree = s.ui.render()
  assert.ok(nodes(tree).some((n) => n.type === 'Notice' && n.props.text === 'Recovery phrase: not saved'))
  assert.equal(buttonOf(tree, 'Erase').props.disabled, true, 'Erase waits for the word')
  find(tree, (n) => n.type === 'TextInput').props.onChangeText('erase')
  tree = s.ui.render()
  assert.equal(buttonOf(tree, 'Erase').props.disabled, false)
  press(tree, 'Erase')
  await flush()
  assert.deepEqual(s.calls.at(-1), { method: 'account.logout', params: { confirm: 'erase' } })
  assert.equal(s.authAsked.length, 1, 'unlock is not asked twice')
}

// No other device reached: Erase anyway forces.
{
  const s = screen({
    results: [
      { erased: false, removalDelivered: false },
      { erased: true, removalDelivered: false }
    ]
  })
  press(s.ui.render(), 'Log out and erase')
  await flush()
  press(s.ui.render(), 'Erase anyway')
  await flush()
  assert.deepEqual(
    s.calls.map((c) => c.params),
    [{}, { force: true }]
  )
}

// A removal already applied. Close has no implication that removal can be undone.
{
  const s = screen({ results: [{ erased: false, removalDelivered: false, deviceRemoved: true }, { erased: true }] })
  press(s.ui.render(), 'Log out and erase')
  await flush()
  const tree = s.ui.render()
  assert.match(text(tree), /This device was removed.*then link it again.*hasn’t synced will be lost/)
  assert.ok(buttonOf(tree, 'Close'))
  assert.ok(!nodes(tree).some((node) => node.props.label === 'Cancel'))
  press(tree, 'Erase this device')
  await flush()
  assert.deepEqual(
    s.calls.map(({ params }) => params),
    [{}, { force: true }]
  )
}

// Unlock cancelled: nothing is called.
{
  const s = screen({ results: [], auth: 'cancelled' })
  press(s.ui.render(), 'Log out and erase')
  await flush()
  assert.equal(s.calls.length, 0, 'no logout without the device unlock')
}

console.log('logout.test: Android log out passed')
