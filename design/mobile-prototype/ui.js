;(() => {
  const P = globalThis.PN
  const e = (v) =>
    String(v ?? '').replace(
      /[&<>"']/g,
      (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
    )
  function icon(name, size = 20) {
    const nodes = globalThis.PNIcons[name]
    if (!nodes) throw new Error('Missing Lucide icon: ' + name)
    return `<svg class="icon" aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">${nodes
      .map(
        ([tag, attrs]) =>
          '<' +
          tag +
          ' ' +
          Object.entries(attrs)
            .map(([k, v]) => k + '="' + e(v) + '"')
            .join(' ') +
          '/>'
      )
      .join('')}</svg>`
  }
  function button(action, label, body, cls = '', value = '', extra = '') {
    return `<button type="button" class="${e(cls)}" data-act="${e(action)}" data-value="${e(value)}" title="${e(label)}" aria-label="${e(label)}" ${extra}>${body}</button>`
  }
  const ib = (name, label, action, value = '', extra = '') =>
    button(action, label, icon(name), 'icon-btn', value, extra)
  const txt = (label, action, value = '', cls = 'text-btn', extra = '') =>
    button(action, label, e(label), cls, value, extra)
  const back = () => ib('arrow-left', 'Back', 'back')
  const arrow = () => icon('chevron-right')
  function row(name, label, action, value = '', trailing = '', extra = '') {
    return button(
      action,
      label,
      `${name ? icon(name) : ''}<span class="row-label">${e(label)}</span>${trailing}`,
      'action-row',
      value,
      extra
    )
  }
  function bar(name, end = '', start = back()) {
    return `<header class="appbar">${start}<h2 class="grow">${e(name)}</h2>${end}</header>`
  }
  const head = (name, end = '') => `<div class="group-head"><h3>${e(name)}</h3>${end}</div>`
  const dot = (writer) =>
    `<span class="dot" aria-hidden="true" style="background:var(--device-${P.devices[writer]?.[0] || 'sky'})"></span>`
  function receipt(label, interactive = false) {
    const name =
      label === 'Saved here'
        ? 'check'
        : label.startsWith('Synced')
          ? 'check-check'
          : label.startsWith('Save failed')
            ? 'circle-alert'
            : 'smartphone'
    const body = `<span class="receipt ${label.startsWith('Save failed') ? 'error' : ''}">${icon(name, 20)}<span>${e(label)}</span></span>`
    return interactive ? button('sync', label, body, 'receipt-btn') : body
  }
  function status() {
    return `<div class="statusbar" aria-label="Android status bar, 9:41, Wi-Fi connected, battery full"><span>9:41</span><div class="system-icons">${icon('wifi', 20)}${icon('signal', 20)}${icon('battery-full', 24)}</div></div>`
  }
  function nav(active) {
    return `<nav class="browse-nav" aria-label="Browse">${[
      ['home', 'panels-top-left', 'Spaces'],
      ['search', 'search', 'Search'],
      ['today', 'calendar-days', 'Today']
    ]
      .map(([id, ic, label]) =>
        button(
          'tab',
          label,
          `<span class="nav-icon">${icon(ic)}</span><span>${label}</span>`,
          'nav-item ' + (id === active ? 'active' : ''),
          id,
          id === active ? 'aria-current="page"' : ''
        )
      )
      .join('')}${button('new', 'New note', icon('square-pen') + '<span>New note</span>', 'new-note')}</nav>`
  }
  function segment(label, items, current, action, disabled = []) {
    return `<div class="segment" role="group" aria-label="${e(label)}">${items.map((v) => button(action, v, e(v), v === current ? 'picked' : '', v, `aria-pressed="${v === current}" ${disabled.includes(v) ? 'disabled' : ''}`)).join('')}</div>`
  }
  function toggle(key, label, on, detail = '', isNew = false) {
    return button(
      'toggle',
      label,
      `<span class="row-copy"><span class="row-label">${e(label)} ${isNew ? newTag() : ''}</span>${detail ? '<span class="secondary">' + e(detail) + '</span>' : ''}</span><span class="switch ${on ? 'on' : ''}"><span>${on ? icon('check', 20) : ''}</span></span>`,
      'action-row setting-toggle',
      key,
      `role="switch" aria-checked="${on}"`
    )
  }
  const newTag = () => '<span class="new-tag">NEW</span>'
  const field = (label, type, value, placeholder, iconName = 'search') =>
    `<label class="field">${icon(iconName)}<input data-field="${e(type)}" aria-label="${e(label)}" value="${e(value)}" placeholder="${e(placeholder)}" autocomplete="off">${button('clear', 'Clear ' + label, icon('x'), 'icon-btn', type, value ? '' : 'hidden')}</label>`
  function sheet(title, content, cls = '', expand = false, expanded = false) {
    return `<div class="layer"><button class="scrim" type="button" data-act="back" aria-label="Dismiss ${e(title)}" tabindex="-1"></button><section class="sheet ${cls} ${expanded ? 'expanded' : ''}" role="dialog" aria-modal="true" aria-label="${e(title)}"><header class="sheet-head"><span class="handle" aria-hidden="true"></span><h2>${e(title)}</h2>${expand ? ib(expanded ? 'chevrons-down' : 'chevrons-up', expanded ? 'Collapse Details' : 'Expand Details', 'expand') : ''}${ib('x', 'Close ' + title, 'back')}</header>${content}</section></div>`
  }
  function themeVars(id, mode, accent) {
    const f = globalThis.PNPalette[id],
      variant = f.modes[mode] || Object.values(f.modes)[0]
    return { ...variant.vars, ...variant.accents[accent] }
  }
  const varsStyle = (vars) =>
    Object.entries(vars)
      .map(([k, v]) => k + ':' + v)
      .join(';')
  Object.assign(P, {
    e,
    icon,
    button,
    ib,
    txt,
    back,
    arrow,
    row,
    bar,
    head,
    dot,
    receipt,
    status,
    nav,
    segment,
    toggle,
    newTag,
    field,
    sheet,
    themeVars,
    varsStyle
  })
})()
