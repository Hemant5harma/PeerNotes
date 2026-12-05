/* global document, history, location, matchMedia, NodeFilter, window */
;(() => {
  const P = globalThis.PN,
    palettes = globalThis.PNPalette,
    ids = Object.keys(P.screens)
  const controls = document.getElementById('controls'),
    stage = document.getElementById('stage')
  const params = new URLSearchParams(location.search),
    system = matchMedia('(prefers-color-scheme: dark)')
  const accents = ['teal', 'iris', 'plum', 'graphite'],
    first = ids.includes(params.get('screen')) ? params.get('screen') : 'home'
  const config = {
    theme: Object.hasOwn(palettes, params.get('theme')) ? params.get('theme') : 'default',
    modeSetting:
      params.get('follow') === 'system' || !params.has('mode')
        ? 'system'
        : params.get('mode') === 'dark'
          ? 'dark'
          : 'light',
    mode: 'light',
    accent: accents.includes(params.get('accent')) ? params.get('accent') : 'teal',
    width: params.get('w') === '412' ? 412 : 360,
    view:
      params.get('view') === 'board'
        ? 'board'
        : params.has('screen') || params.get('view') === 'single'
          ? 'single'
          : 'board'
  }
  const board = new Map(),
    owners = new WeakMap()
  let single = P.create(first),
    pointerTimer,
    held = false,
    swipe = null
  const syncNames = {
    local: 'Saved here',
    synced: 'Synced to Laptop',
    only: 'Only on this device',
    failed: 'Save failed · Retry'
  }
  function prepare(s) {
    if (s.screen.startsWith('details-') || s.screen === 'reading' || s.screen === 'note-actions') s.view = 'Reading'
    if (s.screen === 'move-picker') {
      s.picker = 'Travel'
      s.moving = ['trip']
    }
    if (s.screen === 'folder' || s.screen === 'multiselect') s.lastList = 'folder'
    if (['editor-writing', 'editor-selection', 'plus-panel', 'typography-sheet'].includes(s.screen)) {
      P.note(s).receipt = 'Saved here'
      s.selectionRange =
        s.screen === 'editor-selection' ? { start: 9, end: 20, text: 'first ferry' } : { start: 20, end: 20, text: '' }
    }
    if (params.has('sync')) s.syncOverride = syncNames[params.get('sync')] || null
    if (s.notes.some((n) => n.id === params.get('note'))) s.noteId = params.get('note')
    return s
  }
  single = prepare(single)
  function styleType() {
    const r = document.documentElement.style,
      p = P.prefs
    r.setProperty('--write-size', p.size / 16 + 'rem')
    r.setProperty('--read-size', (p.size + 1) / 16 + 'rem')
    r.setProperty('--write-leading', p.leading)
    r.setProperty('--read-leading', (p.leading + 0.1).toFixed(1))
    r.setProperty('--margin', p.margin + 'px')
    r.setProperty('--writing-face', 'var(--' + { Serif: 'serif', Sans: 'ui', Mono: 'mono' }[p.font] + ')')
  }
  function color() {
    const f = palettes[config.theme],
      preferred = config.modeSetting === 'system' ? (system.matches ? 'dark' : 'light') : config.modeSetting
    config.mode = f.modes[preferred] ? preferred : Object.keys(f.modes)[0]
    const root = document.documentElement
    for (const [k, v] of Object.entries(P.themeVars(config.theme, config.mode, config.accent)))
      root.style.setProperty(k, v)
    root.dataset.theme = config.theme
    root.dataset.mode = config.mode
    root.style.colorScheme = config.mode
    root.style.setProperty('--focus-width', config.theme === 'high-contrast' ? '3px' : '2px')
    root.style.setProperty('--phone-width', config.width + 'px')
    styleType()
  }
  const { e, icon, button, ib } = P
  function select(label, key, values, selected, disabled = [], lock = false) {
    return `<label class="select-wrap"><span>${e(label)}</span><select aria-label="${e(label)}" data-control="${key}" ${lock ? 'disabled' : ''}>${values.map(([v, t]) => '<option value="' + e(v) + '" ' + (String(v) === String(selected) ? 'selected ' : '') + (disabled.includes(v) ? 'disabled' : '') + '>' + e(t) + '</option>').join('')}</select>${icon('chevron-down')}</label>`
  }
  function shell() {
    const f = palettes[config.theme]
    controls.innerHTML =
      select(
        'Theme',
        'theme',
        Object.entries(palettes).map(([id, f]) => [id, f.label]),
        config.theme
      ) +
      select(
        'Mode',
        'mode',
        [
          ['light', 'Light'],
          ['dark', 'Dark']
        ],
        config.mode,
        ['light', 'dark'].filter((m) => !f.modes[m])
      ) +
      select(
        'Accent',
        'accent',
        accents.map((a) => [a, f.owned ? 'Terracotta' : a[0].toUpperCase() + a.slice(1)]),
        config.accent,
        [],
        f.owned
      ) +
      select(
        'Width',
        'width',
        [
          [360, '360 dp'],
          [412, '412 dp']
        ],
        config.width
      ) +
      `<div class="shell-views" role="group" aria-label="View">${[
        ['board', 'layout-grid', 'Board'],
        ['single', 'smartphone', 'Single']
      ]
        .map(([v, i, l]) =>
          button(
            'shell-view',
            l,
            icon(i) + l,
            v === config.view ? 'current' : '',
            v,
            `aria-pressed="${config.view === v}"`
          )
        )
        .join('')}</div>`
  }
  function updateURL(push = false) {
    const url = new URL(location.href)
    if (config.modeSetting === 'system') url.searchParams.set('follow', 'system')
    else url.searchParams.delete('follow')
    for (const [k, v] of Object.entries({
      theme: config.theme,
      mode: config.mode,
      accent: config.accent,
      w: config.width,
      view: config.view
    }))
      url.searchParams.set(k, v)
    if (config.view === 'single') {
      url.searchParams.set('screen', single.screen)
      if (single.screen === 'search') url.searchParams.set('q', single.query)
      else url.searchParams.delete('q')
      if (
        single.noteId !== 'trip' &&
        single.notes.find((n) => n.id === single.noteId) &&
        !single.notes.find((n) => n.id === single.noteId)?.fresh
      )
        url.searchParams.set('note', single.noteId)
      else url.searchParams.delete('note')
    } else {
      for (const key of ['screen', 'q', 'note']) url.searchParams.delete(key)
    }
    if (url.href === location.href) return
    try {
      history[push ? 'pushState' : 'replaceState'](null, '', url.href)
    } catch {
      /* Older file viewers restrict history. The same query still opens directly. */
    }
  }
  function snapshot(s) {
    const keys = [
      'screen',
      'space',
      'folder',
      'drill',
      'noteId',
      'view',
      'keyboard',
      'mockCaret',
      'sampleSelection',
      'lastList',
      'editorContext'
    ]
    return Object.fromEntries(keys.map((k) => [k, s[k]]))
  }
  function phoneFor(s) {
    return s.phone?.isConnected ? s.phone : null
  }
  function capture(s) {
    const ph = phoneFor(s)
    if (!ph) return
    for (const el of ph.querySelectorAll('[data-scroll-key]')) s.scrolls[el.dataset.scrollKey] = el.scrollTop
    if (ph.contains(document.activeElement)) P.rememberSelection(s, ph)
  }
  const overlays = (id) => id.startsWith('details-') || ['drawer', 'typography-sheet', 'note-actions'].includes(id)
  function contents(s) {
    const id = s.screen
    if (id === 'drawer') return [P.home(s), P.drawer(s)]
    if (id.startsWith('details-')) return [P.editor(s, true, true), P.details(s)]
    if (id === 'typography-sheet') return [P.editor(s, s.view === 'Reading', true), P.typography(s)]
    if (id === 'note-actions') return [P.editor(s, s.view === 'Reading', true), P.actions(s)]
    switch (id) {
      case 'home':
        return [P.home(s)]
      case 'folder':
      case 'multiselect':
        return [P.folder(s, id === 'multiselect')]
      case 'editor-writing':
      case 'editor-selection':
      case 'plus-panel':
        return [P.editor(s)]
      case 'reading':
        return [P.editor(s, true)]
      case 'move-picker':
        return [P.picker(s)]
      case 'search':
        return [P.search(s)]
      case 'today':
        return [P.todayPage(s)]
      case 'settings':
        return [P.settings(s)]
      case 'settings-appearance':
        return [P.appearance(s)]
      case 'settings-editor':
        return [P.editorSettings(s)]
      default:
        return P.extra[id](s)
    }
  }
  function after(s) {
    const ph = phoneFor(s)
    if (!ph) return
    const sc = ph.querySelector('.document'),
      root = ph.querySelector('.editable')
    if (s.jump !== '' && s.jump != null && sc) {
      let target =
        typeof s.jump === 'number'
          ? sc.querySelector('[data-block="' + s.jump + '"]')
          : s.jump === 'kept'
            ? sc.querySelector('.kept')
            : Array.from(sc.querySelectorAll('[data-block]')).find((el) =>
                el.textContent.toLowerCase().includes(s.query.toLowerCase())
              )
      if (target) {
        sc.scrollTop += target.getBoundingClientRect().top - sc.getBoundingClientRect().top - 16
        if (s.jump === 'match') markText(target, s.query)
      }
      s.jump = ''
    }
    if (s.pendingFocus) {
      const focus = s.pendingFocus
      s.pendingFocus = ''
      if (focus === 'body') {
        if (root) {
          const r = s.selectionRange || { start: 0, end: 0 }
          P.place(root, r.start, r.end)
          P.alignCaret(s, ph)
        } else ph.querySelector('[data-field="source"]')?.focus({ preventScroll: true })
      } else ph.querySelector(focus)?.focus({ preventScroll: true })
    }
  }
  function draw(s) {
    const ph = phoneFor(s)
    if (!ph) return
    capture(s)
    const focus = ph.contains(document.activeElement) ? document.activeElement : null
    const [base, overlay] = contents(s),
      modal = s.modal ? P.utility(s) : ''
    ph.classList.toggle(
      'ime',
      !overlay && !modal && s.keyboard && ['editor-writing', 'editor-selection'].includes(s.screen)
    )
    ph.dataset.screen = s.screen
    ph.innerHTML =
      P.status() +
      `<div class="phone-stage"><div class="surface" ${overlay || modal ? 'inert' : ''}>${base}</div>${overlay ? (modal ? '<div class="under-modal" inert>' + overlay + '</div>' : overlay) : ''}${modal}</div><div class="gesture" aria-hidden="true"><span></span></div>`
    for (const el of ph.querySelectorAll('[data-scroll]')) {
      el.dataset.scrollKey =
        el.dataset.scroll +
        (el.dataset.scroll === 'document'
          ? '|' + s.noteId
          : el.dataset.scroll === 'folder'
            ? '|' + s.space + '/' + s.folder
            : '')
      el.scrollTop = s.scrolls[el.dataset.scrollKey] || 0
    }
    const writing = ph.querySelector('.writing')
    if (writing && P.prefs.typewriter)
      writing.querySelector('.measure').style.paddingBlock =
        Math.max(64, Math.round(writing.clientHeight / 2) - 16) + 'px'
    const sc = ph.querySelector('.surface:not([inert]) .reading')
    if (sc) {
      let previous = sc.scrollTop
      sc.addEventListener(
        'scroll',
        () => {
          const d = sc.scrollTop - previous
          previous = sc.scrollTop
          if (Math.abs(d) > 3) ph.querySelector('.reading-nav')?.classList.toggle('folded', d > 0 && sc.scrollTop > 16)
        },
        { passive: true }
      )
    }
    if (config.view === 'board')
      ph.querySelectorAll('[aria-modal]').forEach((el) => el.setAttribute('aria-modal', 'false'))
    if (focus?.dataset.act && !s.pendingFocus) {
      const dest = Array.from(ph.querySelectorAll('[data-act]')).find(
        (el) =>
          el.dataset.act === focus.dataset.act && el.dataset.value === focus.dataset.value && !el.closest('[inert]')
      )
      dest?.focus({ preventScroll: true })
    }
    s.shown = snapshot(s)
    after(s)
  }
  function mount(parent, s, frameId) {
    const ph = document.createElement('article')
    ph.className = 'phone'
    ph.id = frameId
    ph.setAttribute('aria-label', P.screens[frameId])
    parent.append(ph)
    owners.set(ph, s)
    s.phone = ph
    draw(s)
  }
  function strip() {
    return `<div class="single-strip"><select aria-label="Screen" data-control="screen">${ids.map((id) => '<option value="' + id + '" ' + (id === single.screen ? 'selected' : '') + '>' + e(P.screens[id]) + '</option>').join('')}</select><span class="small">${ids.indexOf(single.screen) + 1} / ${ids.length}</span><div class="nav-controls">${ib('chevron-left', 'Previous screen', 'cycle', '-1')}${ib('chevron-right', 'Next screen', 'cycle', '1')}</div></div>`
  }
  function render() {
    const focused = document.activeElement,
      focusPhone = focused?.closest('.phone'),
      focusScreen = focusPhone?.dataset.screen,
      focusData = focused?.dataset
    for (const s of [...board.values(), single]) capture(s)
    shell()
    stage.className = config.view
    stage.replaceChildren()
    if (config.view === 'single') {
      stage.innerHTML = strip()
      mount(stage, single, single.screen)
    } else
      for (const id of ids) {
        const fig = document.createElement('figure')
        fig.className = 'frame'
        fig.innerHTML = `<figcaption class="caption"><span>${e(P.screens[id])}</span>${ib('maximize-2', 'Open ' + P.screens[id] + ' in Single view', 'inspect', id)}</figcaption>`
        stage.append(fig)
        if (!board.has(id)) board.set(id, prepare(P.create(id)))
        mount(fig, board.get(id), id)
      }
    if (focusData && (!focusPhone || document.getElementById(focusPhone.id)?.dataset.screen === focusScreen)) {
      const scope = focusPhone ? document.getElementById(focusPhone.id) : document
      if (focusData.control)
        scope?.querySelector('[data-control="' + focusData.control + '"]')?.focus({ preventScroll: true })
      else if (focusData.act)
        Array.from(scope?.querySelectorAll('[data-act]') || [])
          .find((b) => b.dataset.act === focusData.act && b.dataset.value === focusData.value && !b.closest('[inert]'))
          ?.focus({ preventScroll: true })
    }
  }
  function say(msg) {
    const live = document.getElementById('announcer')
    live.textContent = ''
    queueMicrotask(() => (live.textContent = msg))
  }
  function toast(s, msg, undo = false) {
    const stage = phoneFor(s)?.querySelector('.phone-stage')
    if (!stage) return
    stage.querySelector('.toast')?.remove()
    const el = document.createElement('div')
    el.className = 'toast'
    el.innerHTML = '<span>' + e(msg) + '</span>' + (undo ? P.txt('Undo', 'undo-delete') : '')
    stage.append(el)
    say(msg)
    setTimeout(() => el.remove(), 5000)
  }
  function go(s, id, replace = false) {
    if (!P.screens[id]) return
    capture(s)
    if (!replace && s.shown && id !== s.screen) s.stack.push({ ...s.shown })
    const cameFrom = s.screen
    s.screen = id
    s.modal = null
    if (id === 'plus-panel') s.keyboard = true
    if (id === 'reading') s.view = 'Reading'
    if (id === 'home' || id === 'folder' || id === 'search' || id === 'today') s.lastList = id
    if (cameFrom !== id && id === 'search' && !s.query) s.pendingFocus = '[data-field="query"]'
    single = s
    config.view = 'single'
    render()
    updateURL(!replace)
    say(P.screens[id])
    if (overlays(id))
      phoneFor(s)?.querySelector('.layer:last-child [role="dialog"] button')?.focus({ preventScroll: true })
    if (overlays(id) && !overlays(cameFrom) && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      const panel = phoneFor(s)?.querySelector('.drawer,.sheet')
      panel?.animate(
        [{ transform: id === 'drawer' ? 'translateX(-100%)' : 'translateY(4px)' }, { transform: 'none' }],
        { duration: 160, easing: 'ease-out' }
      )
    }
  }
  function backTo(s) {
    if (s.modal) {
      s.modal = null
      draw(s)
      return
    }
    const focus = s.opener,
      entry = s.stack.pop()
    if (entry) {
      capture(s)
      Object.assign(s, entry)
      single = s
      config.view = 'single'
      render()
      updateURL()
      say(P.screens[s.screen])
    } else {
      const fallback =
        s.screen === 'multiselect'
          ? 'folder'
          : s.screen.startsWith('settings-')
            ? 'settings'
            : s.screen.startsWith('details-') || s.screen === 'note-actions'
              ? 'reading'
              : ['move-picker', 'plus-panel', 'typography-sheet', 'editor-selection'].includes(s.screen)
                ? 'editor-writing'
                : 'home'
      go(s, fallback, true)
    }
    if (focus)
      Array.from(phoneFor(s)?.querySelectorAll('button') || [])
        .find((b) => b.dataset.act === focus.act && b.dataset.value === focus.value && !b.closest('[inert]'))
        ?.focus({ preventScroll: true })
  }
  function activate(id) {
    single = prepare(P.create(id))
    config.view = 'single'
    render()
    updateURL(true)
  }
  function themeChange(key, val) {
    if (key === 'theme' && Object.hasOwn(palettes, val)) config.theme = val
    else if (key === 'mode') config.modeSetting = val
    else if (key === 'accent' && accents.includes(val)) config.accent = val
    else if (key === 'width') config.width = Number(val) === 412 ? 412 : 360
    color()
    render()
    updateURL()
  }
  function markText(el, needle) {
    if (!needle) return
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    while (walker.nextNode()) {
      const node = walker.currentNode,
        at = node.textContent.toLowerCase().indexOf(needle.toLowerCase())
      if (at >= 0 && !node.parentElement.closest('[data-decoration]')) {
        const r = document.createRange()
        r.setStart(node, at)
        r.setEnd(node, at + needle.length)
        const mark = document.createElement('mark')
        mark.dataset.found = ''
        r.surroundContents(mark)
        return
      }
    }
  }
  function findMatch(s) {
    const ph = phoneFor(s),
      sc = ph.querySelector('.document')
    for (const mark of sc.querySelectorAll('mark[data-found]')) {
      const parent = mark.parentNode
      mark.replaceWith(...mark.childNodes)
      parent.normalize()
    }
    if (!s.find) return
    const matches = Array.from(sc.querySelectorAll('[data-block]')).filter((el) =>
      el.textContent.toLowerCase().includes(s.find.toLowerCase())
    )
    const hit = matches[s.findIndex % matches.length]
    if (hit) {
      markText(hit, s.find)
      sc.scrollTop += hit.getBoundingClientRect().top - sc.getBoundingClientRect().top - 16
    }
    say(matches.length ? matches.length + ' matching passages' : 'No matches')
  }
  Object.assign(P, { config, draw, render, go, backTo, capture, after, phoneFor, say, toast, styleType, findMatch })
  document.addEventListener('change', (ev) => {
    const el = ev.target,
      key = el.dataset.control
    if (!key) return
    if (key === 'screen') activate(el.value)
    else themeChange(key, el.value)
  })
  function syncToolbar(s, ph) {
    const old = ph.querySelector('.keyboard-tools')
    if (old) {
      const before = old.getAttribute('aria-label'),
        newBar = P.toolbar(s)
      if (old.outerHTML !== newBar && !old.contains(document.activeElement)) old.outerHTML = newBar
      if (before !== ph.querySelector('.keyboard-tools')?.getAttribute('aria-label'))
        say(s.selectionRange?.text ? 'Text selected' : 'Writing tools')
    }
  }
  document.addEventListener('input', (ev) => {
    const el = ev.target,
      ph = el.closest('.phone'),
      s = owners.get(ph)
    if (!s) return
    const k = el.dataset.field,
      value = el.value || ''
    if (k === 'query' || k === 'settings') {
      if (k === 'query') {
        s.query = value
        ph.querySelector('[data-results]').innerHTML = P.searchList(s)
        if (config.view === 'single') updateURL()
      } else {
        s.settingsQuery = value
        ph.querySelector('[data-settings-results]').innerHTML = P.settingsResults(s)
      }
      el.parentElement.querySelector('[data-act="clear"]').hidden = !value
    } else if (k === 'find') {
      s.find = value
      s.findIndex = 0
      findMatch(s)
    } else if (k === 'title') {
      P.note(s).title = el.textContent.trim()
      P.touch(P.note(s))
    } else if (k === 'modal-input') {
      s.modal.value = value
    } else if (k === 'source' || el.closest('.editable')) {
      s.mockCaret = false
      s.sampleSelection = false
      ph.querySelectorAll('.fixture-caret,.selection-grip').forEach((n) => n.remove())
      P.storeBody(s, ph)
      P.rememberSelection(s, ph)
      P.alignCaret(s, ph)
      syncToolbar(s, ph)
    }
  })
  document.addEventListener('submit', (ev) => {
    if (ev.target.hasAttribute('data-form')) {
      ev.preventDefault()
      const ph = ev.target.closest('.phone')
      P.handle(owners.get(ph), 'commit-form', '', ph)
    }
  })
  document.addEventListener('click', (ev) => {
    const el = ev.target.closest('[data-act]'),
      ph = ev.target.closest('.phone'),
      s = owners.get(ph)
    if (held) {
      held = false
      ev.preventDefault()
      return
    }
    if (!el) {
      if (s && ev.target.closest('.reading')) ph.querySelector('.reading-nav')?.classList.remove('folded')
      if (s && ev.target.closest('.editable') && !s.keyboard) {
        s.keyboard = true
        s.mockCaret = false
        P.rememberSelection(s, ph)
        s.pendingFocus = 'body'
        draw(s)
      }
      return
    }
    ev.preventDefault()
    const a = el.dataset.act,
      v = el.dataset.value || ''
    if (a === 'inspect' || a === 'cycle') {
      activate(a === 'inspect' ? v : ids[(ids.indexOf(single.screen) + Number(v) + ids.length) % ids.length])
      window.scrollTo(0, 0)
      return
    }
    if (a === 'shell-view') {
      config.view = v
      render()
      updateURL(true)
      return
    }
    if (a === 'theme' || a === 'accent' || a === 'theme-mode') {
      themeChange(
        a === 'theme-mode' ? 'mode' : a,
        v === 'Match system' ? 'system' : a === 'theme-mode' ? v.toLowerCase() : v
      )
      return
    }
    if (!s) return
    if (a === 'back') {
      backTo(s)
      return
    }
    if (a === 'actions') {
      const sc = ph.querySelector('.document')
      if (sc) {
        const line = sc.getBoundingClientRect().top + 16
        const first = Array.from(sc.querySelectorAll('p[data-block]')).find(
          (el) => el.getBoundingClientRect().bottom > line
        )
        if (first && s.screen === 'reading') s.blockIndex = Number(first.dataset.block)
      }
    }
    if (a === 'go') {
      go(s, v)
      return
    }
    if (a === 'tab') {
      if (v === 'home' && ['home', 'folder'].includes(s.screen)) {
        go(s, 'drawer')
        return
      }
      if (v !== s.screen) {
        s.stack = []
        if (v === 'search' && !s.searchOpened) {
          s.query = ''
          s.searchOpened = true
          s.pendingFocus = '[data-field="query"]'
        }
        go(s, v, true)
      }
      return
    }
    if (a === 'library') {
      go(s, ['folder', 'search', 'today'].includes(s.lastList) ? s.lastList : 'home', true)
      return
    }
    if (['drawer', 'actions', 'details', 'type-sheet', 'scope-menu', 'sort-menu', 'sync'].includes(a))
      s.opener = { act: a, value: v }
    P.handle(s, a, v, ph)
  })
  document.addEventListener('pointerdown', (ev) => {
    const ph = ev.target.closest('.phone'),
      s = owners.get(ph)
    if (!s) return
    held = false
    const el = ev.target.closest('[data-act]')
    swipe = { y: ev.clientY, x: ev.clientX, expand: !!ev.target.closest('.details-sheet .sheet-head') }
    if (el?.dataset.act === 'open-note' || (el?.dataset.act === 'tool' && el.dataset.value === 'Undo')) {
      pointerTimer = setTimeout(() => {
        held = true
        if (el.dataset.act === 'tool') P.undo(s, true)
        else {
          s.selection = new Set([el.dataset.value])
          s.noteId = el.dataset.value
          s.folder = P.note(s).folder
          go(s, 'multiselect')
        }
      }, 550)
    }
    if (el?.closest('.keyboard-tools')) {
      P.rememberSelection(s, ph)
      ev.preventDefault()
    }
  })
  document.addEventListener('pointermove', (ev) => {
    if (swipe && (Math.abs(ev.clientY - swipe.y) > 8 || Math.abs(ev.clientX - swipe.x) > 8)) clearTimeout(pointerTimer)
  })
  document.addEventListener('pointercancel', () => {
    clearTimeout(pointerTimer)
    swipe = null
  })
  document.addEventListener('pointerup', (ev) => {
    clearTimeout(pointerTimer)
    const ph = ev.target.closest('.phone'),
      s = owners.get(ph)
    if (s && swipe?.expand && Math.abs(ev.clientY - swipe.y) > 40) {
      s.expandedSheet = ev.clientY < swipe.y
      draw(s)
    }
    swipe = null
    if (s && ev.target.closest('.editable') && !ev.target.closest('[data-act]')) {
      P.rememberSelection(s, ph)
      s.sampleSelection = false
      s.mockCaret = false
      ph.querySelectorAll('.fixture-caret,.selection-grip').forEach((n) => n.remove())
      const sample = ph.querySelector('.sample-selection')
      if (sample) sample.classList.remove('sample-selection')
      s.blockIndex = P.nearestBlock(s, ph)
      syncToolbar(s, ph)
    }
  })
  document.addEventListener('keydown', (ev) => {
    const ph = ev.target.closest('.phone') || phoneFor(single),
      s = owners.get(ph)
    if (!s) return
    if (ev.key === 'Escape') {
      ev.preventDefault()
      if (s.modal || overlays(s.screen) || s.screen === 'plus-panel') backTo(s)
      else if (s.find !== null) P.handle(s, 'find-close', '', ph)
      else if (s.keyboard && ['editor-writing', 'editor-selection'].includes(s.screen))
        P.handle(s, 'tool', 'Hide keyboard', ph)
      else if (s.screen === 'settings' && s.settingsQuery) {
        s.settingsQuery = ''
        draw(s)
      } else backTo(s)
      return
    }
    if (ev.target.getAttribute('role') === 'tab' && ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(ev.key)) {
      ev.preventDefault()
      const tabs = Array.from(ph.querySelectorAll('[role="tab"]')),
        i = tabs.indexOf(ev.target)
      const next =
        ev.key === 'Home'
          ? 0
          : ev.key === 'End'
            ? tabs.length - 1
            : (i + (ev.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length
      tabs[next].click()
      phoneFor(s).querySelector('[role="tab"][aria-selected="true"]')?.focus({ preventScroll: true })
      return
    }
    if (ev.key === 'Tab' && config.view === 'single') {
      const dialog = ph.querySelector('.layer:last-child [role="dialog"]')
      if (!dialog) return
      const buttons = Array.from(
        dialog.querySelectorAll('button:not(:disabled),input,textarea,select,[tabindex="0"]')
      ).filter((el) => !el.hidden && el.offsetHeight > 0)
      if (buttons.length && ev.shiftKey && document.activeElement === buttons[0]) {
        ev.preventDefault()
        buttons.at(-1).focus()
      } else if (buttons.length && !ev.shiftKey && document.activeElement === buttons.at(-1)) {
        ev.preventDefault()
        buttons[0].focus()
      }
    }
  })
  document.addEventListener('keyup', (ev) => {
    const ph = ev.target.closest('.phone'),
      s = owners.get(ph)
    if (s && ev.target.closest('.editable')) {
      P.rememberSelection(s, ph)
      P.alignCaret(s, ph)
      syncToolbar(s, ph)
    }
  })
  document.addEventListener('paste', (ev) => {
    const ph = ev.target.closest('.phone'),
      s = owners.get(ph)
    if (s && ev.target.closest('.editable')) {
      ev.preventDefault()
      P.rememberSelection(s, ph)
      P.insertText(s, ph, ev.clipboardData.getData('text/plain'))
    }
  })
  window.addEventListener('popstate', () => {
    const p = new URLSearchParams(location.search),
      id = p.get('screen')
    if (!id) {
      config.view = 'board'
      render()
      return
    }
    if (single.stack.at(-1)?.screen === id) backTo(single)
    else if (ids.includes(id)) {
      single = prepare(P.create(id))
      config.view = 'single'
      render()
    }
  })
  system.addEventListener('change', () => {
    if (config.modeSetting === 'system') {
      color()
      render()
      updateURL()
    }
  })
  color()
  render()
})()
