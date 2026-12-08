// A minimal fake DOM for constructing and exercising CodeMirror widgets in Node.
// Geometry is fixed or supplied by the test. There is no browser layout engine.

class FakeClassList {
  constructor(el) {
    this.el = el
  }
  get list() {
    return this.el.className.split(/\s+/).filter(Boolean)
  }
  contains(name) {
    return this.list.includes(name)
  }
  add(...names) {
    this.el.className = [...new Set([...this.list, ...names])].join(' ')
  }
  remove(...names) {
    this.el.className = this.list.filter((n) => !names.includes(n)).join(' ')
  }
  toggle(name, force) {
    const on = force === undefined ? !this.contains(name) : force
    if (on) this.add(name)
    else this.remove(name)
    return on
  }
}

export class FakeElement {
  constructor(tagName) {
    this.tagName = tagName.toUpperCase()
    this.nodeName = this.tagName
    this.className = ''
    this.classList = new FakeClassList(this)
    this.childNodes = []
    this.parentNode = null
    this.attributes = {}
    this.dataset = {}
    this.style = {}
    this.listeners = {}
    this._text = ''
  }

  get children() {
    return this.childNodes
  }
  get firstChild() {
    return this.childNodes[0] ?? null
  }

  get parentElement() {
    return this.parentOverride ?? this.parentNode
  }
  set parentElement(value) {
    this.parentOverride = value
  }
  get isConnected() {
    return this.connectedOverride ?? (this === fakeDocument.documentElement || Boolean(this.parentNode?.isConnected))
  }
  set isConnected(value) {
    this.connectedOverride = value
  }
  get ownerDocument() {
    return this.documentOverride ?? fakeDocument
  }
  set ownerDocument(value) {
    this.documentOverride = value
  }

  contains(child) {
    return child === this || this.childNodes.some((node) => node.contains(child))
  }

  remove() {
    this.parentNode?.removeChild(this)
  }

  replaceWith(replacement) {
    const parent = this.parentNode
    replacement.remove()
    parent.childNodes[parent.childNodes.indexOf(this)] = replacement
    replacement.parentNode = parent
    this.parentNode = null
  }

  replaceChildren(content) {
    this.textContent = ''
    for (const child of [...content.children]) this.appendChild(child)
  }

  get innerHTML() {
    return this._html
  }
  set innerHTML(html) {
    this._html = html
    const svg = this.parseSvg?.()
    if (svg) this.appendChild(svg)
  }

  append(...children) {
    for (const child of children) this.appendChild(child)
  }
  showModal() {
    this.open = true
  }
  close() {
    this.open = false
    for (const close of this.listeners.close ?? []) close()
  }
  focus() {
    fakeDocument.activeElement = this
  }

  appendChild(child) {
    if (child.parentNode) child.parentNode.removeChild(child)
    child.parentNode = this
    this.childNodes.push(child)
    return child
  }

  removeChild(child) {
    const i = this.childNodes.indexOf(child)
    if (i >= 0) this.childNodes.splice(i, 1)
    child.parentNode = null
    return child
  }

  setAttribute(name, value) {
    this.attributes[name] = String(value)
  }
  hasAttribute(name) {
    return name in this.attributes
  }
  getAttribute(name) {
    return name in this.attributes ? this.attributes[name] : null
  }
  removeAttribute(name) {
    delete this.attributes[name]
  }

  addEventListener(type, fn) {
    ;(this.listeners[type] ??= []).push(fn)
  }
  removeEventListener(type, fn) {
    this.listeners[type] = (this.listeners[type] ?? []).filter((f) => f !== fn)
  }

  get textContent() {
    return this._text + this.childNodes.map((c) => c.textContent).join('')
  }
  set textContent(value) {
    this._html = undefined
    for (const c of this.childNodes) c.parentNode = null
    this.childNodes = []
    this._text = String(value)
  }

  // Simple tag and class selectors, depth-first like the real thing.
  querySelectorAll(selector) {
    const [tag, className] = selector.split('.')
    const match = (el) => (!tag || el.tagName === tag.toUpperCase()) && (!className || el.classList.contains(className))
    const out = []
    const walk = (el) => {
      for (const c of el.childNodes) {
        if (match(c)) out.push(c)
        walk(c)
      }
    }
    walk(this)
    return out
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] ?? null
  }
  closest(selector) {
    const parent = this.parentElement
    const matches = selector.split(/,\s*/).some((part) => {
      const [, tag, className] = /^(\w*)(?:\.([\w-]+))?$/.exec(part) ?? []
      return (
        tag !== undefined &&
        (!tag || this.tagName === tag.toUpperCase()) &&
        (!className || this.classList.contains(className))
      )
    })
    return matches ? this : (parent?.closest(selector) ?? null)
  }
  get lastElementChild() {
    return this.children.at(-1) ?? null
  }
  set offsetLeft(value) {
    this.offsetLeftOverride = value
  }
  get offsetLeft() {
    if (this.offsetLeftOverride !== undefined) return this.offsetLeftOverride
    return (this.cellIndex ?? 0) * 80
  }
  set offsetTop(value) {
    this.offsetTopOverride = value
  }
  get offsetTop() {
    if (this.offsetTopOverride !== undefined) return this.offsetTopOverride
    return (this.rowIndex ?? 0) * 30
  }
  get offsetWidth() {
    return 80
  }
  set offsetHeight(value) {
    this.offsetHeightOverride = value
  }
  get offsetHeight() {
    if (this.offsetHeightOverride !== undefined) return this.offsetHeightOverride
    return this.tagName === 'TABLE' ? this.rows.length * 30 : 30
  }
  getBoundingClientRect() {
    const width = parseFloat(this.closest('table')?.querySelector('colgroup')?.children[this.cellIndex]?.style.width)
    return { width: width || 80, height: 30, right: this.offsetLeft + (width || 80), bottom: this.offsetTop + 30 }
  }
  set rows(value) {
    this.rowsOverride = value
  }
  get rows() {
    if (this.rowsOverride !== undefined) return this.rowsOverride
    return this.querySelectorAll('tr')
  }
  get cells() {
    return this.children
  }
  get rowIndex() {
    return this.tagName === 'TR' ? this.closest('table').rows.indexOf(this) : undefined
  }
  get cellIndex() {
    return /^(TH|TD)$/.test(this.tagName) ? this.parentNode.cells.indexOf(this) : undefined
  }
  createTHead() {
    return this.appendChild(new FakeElement('thead'))
  }
  createTBody() {
    return this.appendChild(new FakeElement('tbody'))
  }
  insertRow() {
    return this.appendChild(new FakeElement('tr'))
  }
  insertBefore(child, before) {
    if (!before) return this.appendChild(child)
    child.parentNode = this
    this.childNodes.splice(this.childNodes.indexOf(before), 0, child)
    return child
  }
  setPointerCapture() {}
  hasPointerCapture() {
    return false
  }
  releasePointerCapture() {}
  blur() {
    if (fakeDocument.activeElement === this) fakeDocument.activeElement = null
  }
}

export const fakeDocument = {
  documentElement: new FakeElement('html'),
  body: new FakeElement('body'),
  createElement: (tag) => new FakeElement(tag),
  getSelection() {
    return this.selection
  },
  createRange() {
    return {
      selectNodeContents(el) {
        this.el = el
        this.from = 0
        this.to = el.textContent.length
      },
      setStart(_node, offset) {
        this.from = offset
      },
      setEnd(_node, offset) {
        this.to = offset
      },
      toString() {
        return this.el.textContent.slice(this.from, this.to)
      },
      getClientRects() {
        return this.el.rects ?? []
      },
      collapse() {}
    }
  },
  addEventListener() {},
  removeEventListener() {}
}

fakeDocument.documentElement.appendChild(fakeDocument.body)

let saved
export function install() {
  saved = Object.getOwnPropertyDescriptor(globalThis, 'document')
  globalThis.document = fakeDocument
}

export function uninstall() {
  if (saved) Object.defineProperty(globalThis, 'document', saved)
  else delete globalThis.document
}
