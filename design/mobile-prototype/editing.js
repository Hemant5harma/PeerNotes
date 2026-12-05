/* global document, getSelection, Node, NodeFilter, getComputedStyle */
;(() => {
  const P = globalThis.PN
  const texts = (root) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) =>
        n.parentElement.closest('[data-decoration]') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT
    })
    const nodes = []
    while (walker.nextNode()) nodes.push(walker.currentNode)
    return nodes
  }
  const currentRoot = (phone) => phone.querySelector('.body-blocks.editable')
  function offset(root, node, at) {
    const range = document.createRange()
    range.selectNodeContents(root)
    try {
      range.setEnd(node, at)
    } catch {
      return 0
    }
    const frag = range.cloneContents()
    frag.querySelectorAll('[data-decoration]').forEach((n) => n.remove())
    return frag.textContent.length
  }
  function rememberSelection(s, phone) {
    const root = currentRoot(phone),
      sel = getSelection()
    if (!root || !sel?.rangeCount) return
    const r = sel.getRangeAt(0)
    if (!root.contains(r.startContainer) || !root.contains(r.endContainer)) return
    s.selectionRange = {
      start: offset(root, r.startContainer, r.startOffset),
      end: offset(root, r.endContainer, r.endOffset),
      text: r.toString()
    }
    if (!s.selectionRange.text) {
      const parent = r.startContainer.nodeType === 1 ? r.startContainer : r.startContainer.parentElement
      const block = parent?.closest('[data-block]')
      s.editorContext =
        block?.dataset.kind === 'code'
          ? 'code'
          : block?.dataset.kind === 'task' || /^\s*(?:[-*] |\d+\. )/.test(block?.textContent || '')
            ? 'list'
            : 'prose'
      root.querySelector('.current-block')?.classList.remove('current-block')
      block?.classList.add('current-block')
    }
  }
  function place(root, start, end = start) {
    if (!root) return
    root.focus({ preventScroll: true })
    const nodes = texts(root)
    function point(at) {
      for (const n of nodes) {
        if (at <= n.length) return [n, Math.max(0, at)]
        at -= n.length
      }
      return nodes.length ? [nodes.at(-1), nodes.at(-1).length] : [root.firstChild || root, 0]
    }
    const range = document.createRange()
    range.setStart(...point(start))
    range.setEnd(...point(end))
    const sel = getSelection()
    sel.removeAllRanges()
    sel.addRange(range)
  }
  function serialize(el) {
    if (el.nodeType === Node.TEXT_NODE) return el.nodeValue
    if (!el.tagName || el.hasAttribute('data-decoration')) return ''
    const content = Array.from(el.childNodes).map(serialize).join('')
    const tag = el.tagName
    if (el.dataset.kind === 'task')
      return '- [' + (el.dataset.done === 'true' ? 'x' : ' ') + '] ' + el.textContent.trim()
    if (el.dataset.md !== undefined) return el.dataset.md
    if (el.dataset.level) return '#'.repeat(Number(el.dataset.level)) + ' ' + content
    if (tag === 'B' || tag === 'STRONG') return '**' + content + '**'
    if (tag === 'I' || tag === 'EM') return '_' + content + '_'
    if (tag === 'S' || tag === 'STRIKE') return '~~' + content + '~~'
    if (tag === 'MARK' && !el.hasAttribute('data-found')) return '==' + content + '=='
    return tag === 'BR' ? '\n' : content
  }
  function storeBody(s, phone) {
    const root = currentRoot(phone),
      source = phone.querySelector('[data-field="source"]'),
      n = P.note(s)
    const md = source ? source.value : root ? Array.from(root.childNodes).map(serialize).join('\n\n').trimEnd() : n.body
    if (n.body !== md) {
      const last = s.undo.at(-1)
      if (last?.id !== n.id || last.body !== n.body) s.undo.push({ id: n.id, body: n.body })
      s.redo = []
      n.body = md
      P.touch(n)
      s.syncOverride = 'Saved here'
    }
    return md
  }
  function nearestBlock(s, phone) {
    const root = currentRoot(phone),
      sel = getSelection()
    if (root && sel?.anchorNode && root.contains(sel.anchorNode)) {
      const n = sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentElement
      return Number(n.closest('[data-block]')?.dataset.block || 0)
    }
    return s.blockIndex || 0
  }
  function revise(s, md) {
    const n = P.note(s)
    s.undo.push({ id: n.id, body: n.body })
    s.redo = []
    n.body = md
    P.touch(n)
    s.syncOverride = 'Saved here'
  }
  function undo(s, redo = false) {
    const n = P.note(s),
      from = redo ? s.redo : s.undo,
      to = redo ? s.undo : s.redo
    const at = from.findLastIndex((a) => a.id === n.id)
    if (at < 0) return P.say(redo ? 'Nothing to redo' : 'Nothing to undo')
    const v = from.splice(at, 1)[0]
    to.push({ id: n.id, body: n.body })
    n.body = v.body
    P.draw(s)
  }
  function insertText(s, phone, value) {
    const n = P.note(s),
      src = phone.querySelector('[data-field="source"]')
    if (src) {
      const at = src.selectionStart
      src.setRangeText(value, at, src.selectionEnd, 'end')
      storeBody(s, phone)
      return
    }
    let root = currentRoot(phone)
    if (!root) return
    const pick = s.selectionRange || { start: 0, end: 0 }
    s.mockCaret = false
    s.sampleSelection = false
    root.querySelectorAll('.fixture-caret,.selection-grip').forEach((x) => x.remove())
    place(root, pick.start, pick.end)
    const range = getSelection().getRangeAt(0)
    range.deleteContents()
    if (value.includes('\n')) {
      const block = range.startContainer.parentElement?.closest('[data-block]') || root.lastElementChild
      const index = Number(block?.dataset.block || 0),
        parts = P.blocks(n.body).map((b) => b.raw)
      parts.splice(index + 1, 0, value.trim())
      revise(s, parts.join('\n\n'))
      s.jump = index + 1
      P.draw(s)
      root = currentRoot(P.phoneFor(s))
      const el = root?.querySelector(`[data-block="${index + 1}"]`)
      if (root && el) place(root, offset(root, el, el.childNodes.length))
    } else {
      const text = document.createTextNode(value)
      range.insertNode(text)
      range.setStartAfter(text)
      range.collapse(true)
      const sel = getSelection()
      sel.removeAllRanges()
      sel.addRange(range)
      storeBody(s, phone)
      rememberSelection(s, phone)
    }
    if (n.fresh && !n.title) P.say('Saved here')
  }
  function format(s, phone, name) {
    const root = currentRoot(phone)
    if (!root) return
    let range = s.selectionRange
    if (!range?.text && s.sampleSelection) range = { start: 9, end: 20, text: 'first ferry' }
    if (!range?.text) return
    const wrapped = { Bold: ['**', '**'], Italic: ['_', '_'], Highlight: ['==', '=='], Strike: ['~~', '~~'] }
    if (name === 'Link') {
      s.selectionRange = range
      P.openModal(s, 'link', 'Link to note')
      return
    }
    const wrappers = wrapped[name]
    if (!wrappers) return
    const selText = range.text
    const n = P.note(s),
      atBlock = nearestBlock(s, phone),
      parts = P.blocks(n.body)
    const target = parts[atBlock]?.raw.includes(selText) ? atBlock : parts.findIndex((b) => b.raw.includes(selText))
    if (target >= 0) {
      const blockEl = root.querySelector(`[data-block="${target}"]`)
      const localStart = blockEl ? Math.max(0, range.start - offset(root, blockEl, 0)) : 0
      let at = parts[target].raw.indexOf(selText, localStart)
      if (at < 0) at = parts[target].raw.indexOf(selText)
      parts[target].raw =
        parts[target].raw.slice(0, at) +
        wrappers[0] +
        selText +
        wrappers[1] +
        parts[target].raw.slice(at + selText.length)
      revise(s, parts.map((b) => b.raw).join('\n\n'))
    } else {
      s.selectionRange = range
      insertText(s, phone, wrappers[0] + selText + wrappers[1])
    }
    s.mockCaret = false
    s.sampleSelection = false
    s.selectionRange = { start: range.end, end: range.end, text: '' }
    P.draw(s)
  }
  function tool(s, phone, name) {
    if (name === 'More options') {
      s.screen === 'plus-panel' ? P.backTo(s) : P.go(s, 'plus-panel')
      return
    }
    if (name === 'Hide keyboard') {
      s.keyboard = false
      s.sampleSelection = false
      s.selectionRange = null
      s.mockCaret = false
      if (s.screen === 'plus-panel') P.go(s, 'editor-writing', true)
      else P.draw(s)
      return
    }
    if (name === 'Undo' || name === 'Redo') {
      undo(s, name === 'Redo')
      return
    }
    if (P.selected.some((t) => t[1] === name)) return format(s, phone, name)
    if (['Photo', 'Camera', 'File', 'Paste image'].includes(name)) return P.attach(s, name)
    const n = P.note(s),
      i = nearestBlock(s, phone),
      parts = P.blocks(n.body).map((b) => b.raw)
    const raw = parts[i] || ''
    if (name === 'Heading') {
      const m = /^(#{1,3}) /.exec(raw)
      parts[i] = (m ? (m[1].length === 3 ? '' : m[1] + '# ') : '# ') + raw.replace(/^#{1,3} /, '')
    } else if (name === 'Indent') parts[i] = '  ' + raw
    else if (name === 'Outdent') parts[i] = raw.replace(/^ {1,2}|^[-*] |^\d+\. /, '')
    else
      parts[i] =
        ({ Checklist: '- [ ] ', 'Bullet list': '- ', 'Numbered list': '1. ' }[name] || '') +
        raw.replace(/^- \[[x ]\] |^[-*] |^\d+\. /, '')
    revise(s, parts.join('\n\n'))
    s.mockCaret = false
    P.draw(s)
  }
  function insert(s, name) {
    P.prefs.recentTools = [name, ...P.prefs.recentTools.filter((t) => t !== name)].slice(0, 4)
    if (s.screen === 'plus-panel') P.backTo(s)
    const ph = P.phoneFor(s)
    if (['Photo', 'Camera', 'File', 'Paste image'].includes(name)) return P.attach(s, name)
    const templates = {
      'Heading 1': '# Heading',
      'Heading 2': '## Heading',
      'Heading 3': '### Heading',
      'Numbered list': '1. ',
      Quote: '> ',
      Table: '| Column 1 | Column 2 |\n| --- | --- |\n|   |   |\n|   |   |',
      Divider: '---',
      'Code block': '```\n\n```',
      Callout: '> [!note] Note\n> ',
      Today: P.dateId(s.date),
      'Link note': '[['
    }
    insertText(s, ph, ['Today', 'Link note'].includes(name) ? templates[name] : '\n' + templates[name])
  }
  function passage(phone) {
    const sc = phone.querySelector('.document'),
      root = sc?.querySelector('.body-blocks')
    if (!sc || !root) return null
    const top = sc.getBoundingClientRect().top
    const block = Array.from(root.children).find((el) => el.getBoundingClientRect().bottom > top + 8)
    if (!block) return null
    return {
      index: Number(block.dataset.block) || 0,
      distance: sc.scrollTop > 0 ? block.getBoundingClientRect().top - top : null,
      start: offset(root, block, 0)
    }
  }
  function alignCaret(s, phone) {
    const root = currentRoot(phone),
      sel = getSelection(),
      sc = phone.querySelector('.document')
    if (!root || !sel?.rangeCount || !root.contains(sel.anchorNode) || !sc) return
    const rect = sel.getRangeAt(0).getBoundingClientRect(),
      area = sc.getBoundingClientRect()
    if (!rect.height) return
    if (P.prefs.typewriter && sel.isCollapsed) sc.scrollTop += rect.top - area.top - area.height / 2
    else if (rect.bottom > area.bottom - 24)
      sc.scrollTop += rect.bottom - area.bottom + Math.ceil(parseFloat(getComputedStyle(root).lineHeight) * 2)
    else if (rect.top < area.top) sc.scrollTop += rect.top - area.top - 12
  }
  Object.assign(P, {
    rememberSelection,
    place,
    storeBody,
    nearestBlock,
    passage,
    revise,
    undo,
    insertText,
    tool,
    insert,
    alignCaret
  })
})()
