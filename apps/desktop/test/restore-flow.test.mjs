import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import ts from 'typescript'

const source = readFileSync(new URL('../src/screens/backup/RestoreFlow.tsx', import.meta.url), 'utf8')
const compiled = ts.transpileModule(source, {
  compilerOptions: {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.CommonJS,
    jsx: ts.JsxEmit.React,
    esModuleInterop: true
  }
}).outputText

// As in sharing-ui.test.mjs, use hook and element stubs to exercise the screen without Electron.
function setup() {
  const state = []
  const calls = []
  let cursor = 0
  let mounted = false
  const react = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    Fragment: 'Fragment',
    useState(initial) {
      const index = cursor++
      if (!(index in state)) state[index] = initial
      return [state[index], (value) => (state[index] = value)]
    },
    useEffect(effect) {
      if (mounted) return
      mounted = true
      effect()
    },
    useRef: () => ({ current: null })
  }

  const repoUrl = 'https://github.com/example/backup'
  const restoreId = 'a'.repeat(32)
  const responses = {
    'app.backupTokenState': { hasToken: true },
    'app.backupSetToken': { hasToken: true },
    'backup.restorePreview': { restoreId, spaces: [{ id: 'one' }], mode: 'encrypted' },
    'backup.restore': { failed: [] }
  }
  const modules = {
    react,
    'lucide-react': {},
    '../../api': {
      async call(method, params) {
        calls.push([method, params])
        return responses[method]
      }
    },
    './backupApi': { errText: String, relativeTime: () => 'today' },
    './SetupWizard': { Choice: 'Choice', Shell: 'Shell' },
    './TokenField': { TokenField: 'TokenField' }
  }
  const exports = {}
  new Function('require', 'exports', compiled)((name) => modules[name], exports)
  function render() {
    cursor = 0
    return exports.RestoreFlow({ onClose() {} })
  }
  return { calls, render, repoUrl, restoreId }
}

function find(node, predicate) {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = find(child, predicate)
      if (found) return found
    }
  } else if (node && typeof node === 'object') {
    if (predicate(node)) return node
    return find(node.children, predicate)
  }
}

const button = (screen, label) =>
  find(screen.props.footer, (node) => node.type === 'button' && node.children.includes(label))

for (const token of [' one-time-token ', '']) {
  test(
    token ? 'a typed token authenticates this restore only' : 'an empty token field uses the saved token',
    async () => {
      const { calls, render, repoUrl, restoreId } = setup()
      render()
      await Promise.resolve()
      let screen = render()
      find(screen, (node) => node.props?.id === 'restore-url').props.onChange({ target: { value: repoUrl } })
      find(screen, (node) => node.type === 'TokenField').props.onChange(token)
      screen = render()
      assert.equal(button(screen, 'Look up backup').props.disabled, false)
      await button(screen, 'Look up backup').props.onClick()
      await button(render(), 'Restore').props.onClick()

      assert.deepEqual(calls, [
        ['app.backupTokenState', {}],
        ['backup.restorePreview', { repoUrl, authKind: 'token', ...(token ? { token: token.trim() } : {}) }],
        [
          'backup.restore',
          { restoreId, strategy: 'new', spaceIds: ['one'], includeThemes: false, includeSettings: false }
        ]
      ])
    }
  )
}
