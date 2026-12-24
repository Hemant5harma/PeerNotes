// Execute real screen components with deterministic native, hook, RPC and timer stubs.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import ts from 'typescript'
import * as styleTokens from '../src/theme/tokens.ts'
import { canWrite } from '../src/canWrite.ts'
import * as ink from '../../../packages/shared/src/ink.ts'
import * as qrStyle from '../../../packages/shared/src/qr-style.ts'
import * as recoveryFileRules from '../../../packages/shared/src/recovery-file.ts'
import * as deviceKeyText from '../../../packages/shared/src/device-keys.ts'
import * as spaceAccess from '../../../packages/shared/src/space-access.ts'

const read = (file) => fs.readFileSync(new URL(file, import.meta.url), 'utf8')
const compile = (source) =>
  ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React, esModuleInterop: true }
  }).outputText
const flush = async () => {
  for (let i = 0; i < 12; i++) await Promise.resolve()
}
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
    memo: (view) => view,
    createElement: (type, props, ...children) => ({ type, props: { ...props, children: children.flat() } }),
    Fragment: 'Fragment',
    Suspense: 'Suspense',
    lazy: () => 'LazyComponent',
    createContext: () => ({ Provider: 'ContextProvider' }),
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
  react.useLayoutEffect = react.useEffect
  const exports = {}
  const require = (id) => {
    if (id === 'react') return { __esModule: true, default: react, ...react }
    // Style tokens are plain values with no native code: serve the real module.
    if (!(id in mocks) && id.endsWith('theme/tokens')) return styleTokens
    if (!(id in mocks) && id.endsWith('/canWrite')) return { canWrite }
    if (!(id in mocks) && id === '@peernotes/shared/ink') return ink
    if (!(id in mocks) && id === '../ink/Handwriting') return 'Handwriting'
    if (!(id in mocks) && id === 'react-native-svg') return { SvgXml: 'SvgXml' }
    if (!(id in mocks) && id === '@peernotes/shared/qr-style') return qrStyle
    if (!(id in mocks) && id === '@peernotes/shared/recovery-file') return recoveryFileRules
    if (!(id in mocks) && id === '@peernotes/shared/device-keys') return deviceKeyText
    if (!(id in mocks) && id === '@peernotes/shared/space-access') return spaceAccess
    if (!(id in mocks) && id === '../drawing/useDrawingEditor') {
      return {
        useDrawingEditor: () => ({
          session: null,
          open() {},
          close() {},
          offerEdit: () => false,
          reply() {},
          rememberImages() {}
        })
      }
    }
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
    exports,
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

export { component, nodes, find, text, flush, read, compile }
