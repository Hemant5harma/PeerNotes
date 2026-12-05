;(() => {
  const P = globalThis.PN
  const { e, icon, button, ib, txt, arrow, row, bar, head, dot, nav, field } = P
  const notesIn = (s, folder = null) =>
    s.notes.filter((n) => n.space === s.space && (folder === null || n.folder === folder))
  const metadata = (n, full = false) =>
    `<span class="meta-path">${e(full ? n.space + ' › ' + P.path(n.folder) : P.path(n.folder))}</span><span class="byline">${n.writer === 'You' ? '' : dot(n.writer)}${e(n.writer)}</span>`
  function noteRow(s, n, select = false, compact = false) {
    const picked = select && s.selection.has(n.id)
    return button(
      select ? 'select-note' : 'open-note',
      P.title(n),
      `${select ? '<span class="tickbox ' + (picked ? 'checked' : '') + '">' + (picked ? icon('check', 20) : '') + '</span>' : ''}<span class="row-copy"><span class="title-line"><span class="note-name">${e(P.title(n))}</span><span class="small time">${e(n.time)}</span></span>${compact ? '' : `<span class="note-excerpt">${e(P.excerpt(n))}</span>`}<span class="meta-line">${metadata(n)}</span></span>`,
      'note-row ' + (picked ? 'chosen ' : '') + (compact ? 'compact' : ''),
      n.id,
      select ? `aria-pressed="${picked}"` : ''
    )
  }
  function home(s) {
    const active = s.notes.filter((n) => n.space === s.space).sort(P.byEdited)
    const kept = active.find((n) => n.id === s.keptId && s.kept[n.id])
    const pinned = active.filter((n) => n.pinned && n !== kept)
    const recent = active.filter((n) => !n.pinned && n !== kept)
    const receiptLabel = s.syncOverride || (active.some((n) => n.dirty) ? 'Saved here' : 'Synced to Laptop')
    const receiptIcon = receiptLabel.startsWith('Save failed')
      ? 'circle-alert'
      : receiptLabel === 'Saved here'
        ? 'check'
        : receiptLabel === 'Only on this device'
          ? 'smartphone'
          : 'check-check'
    const top = `<header class="appbar homebar">${button('drawer', 'Open Library, ' + s.space, icon('menu', 24) + '<strong>' + e(s.space) + '</strong>' + icon('chevron-down'), 'space-switch')}<span class="grow"></span>${button('sync', receiptLabel, icon(receiptIcon) + '<span>' + e(receiptLabel === 'Synced to Laptop' ? 'Synced' : receiptLabel) + '</span>', 'home-sync ' + (receiptLabel.startsWith('Save failed') ? 'error' : ''))}${ib('ellipsis-vertical', 'Space options', 'space-menu')}</header>`
    const section = (label, notes) =>
      notes.length
        ? head(label, '<span class="count">' + notes.length + '</span>') + notes.map((n) => noteRow(s, n)).join('')
        : ''
    const resume = kept
      ? button(
          'resume',
          'Resume ' + P.title(kept),
          `<span class="resume-top">${icon('bookmark')}<span>Keep my place</span><span class="resume-action">Resume ${icon('arrow-right')}</span></span><span class="resume-title">${e(P.title(kept))}</span><span class="resume-excerpt">${e(s.kept[kept.id].split('. ')[0].replace(/\.?$/, '.'))}</span>`,
          'resume-card',
          kept.id
        )
      : ''
    return (
      top +
      `<div class="scroll list-scroll" data-scroll="home"><div class="page-intro"><h1>All notes</h1>${button('drawer', 'Browse folders', icon('folder-tree') + '<span>Browse folders</span>', 'text-btn')}</div>${resume}${section('Pinned', pinned)}${section('Recent', recent)}${active.length ? '' : '<p class="empty">No notes yet. Tap New note to write one.</p>'}</div>` +
      nav('home')
    )
  }
  function tree(s, picker = false) {
    const space = picker ? s.pickSpace : s.space
    const branch = (parent, depth) =>
      P.children(s, parent, space)
        .map((p) => {
          const kids = P.children(s, p, space),
            open = s.expanded.has(p),
            current = picker && s.picker === p
          const label = p.split('/').at(-1)
          const depart = depth === 2 && kids.length
          return `<div class="tree-row ${current ? 'tree-picked' : ''}" style="padding-left:${depth * 16}px">${kids.length ? ib(depart ? 'chevrons-right' : open ? 'chevron-down' : 'chevron-right', (depart ? 'Browse ' : open ? 'Collapse ' : 'Expand ') + label, depart ? 'drill' : 'disclose', p, `aria-expanded="${open && !depart}"`) : '<span class="tree-indent"></span>'}${button(picker ? 'pick' : 'folder', label, icon(open ? 'folder-open' : 'folder') + '<span>' + e(label) + '</span>' + (current ? icon('check') : ''), 'tree-name', p, current ? 'aria-current="true"' : '')}</div>${open && !depart ? branch(p, depth + 1) : ''}`
        })
        .join('')
    return (s.drill ? row('arrow-up', P.path(s.drill), 'drill-up') : '') + branch(s.drill, 0)
  }
  function drawer(s) {
    const spaces = Object.keys(s.folders).sort((a, b) =>
      a === b ? 0 : a === 'Personal' ? -1 : b === 'Personal' ? 1 : a.localeCompare(b)
    )
    return `<div class="layer drawer-layer"><button type="button" tabindex="-1" class="scrim" data-act="back" aria-label="Close Library"></button><aside class="drawer" role="dialog" aria-modal="true" aria-label="Library"><header class="drawer-head"><h2>Library</h2>${ib('panel-left-close', 'Close Library', 'back')}</header><div class="scroll" data-scroll="drawer">${head('Spaces')}${spaces.map((space) => button('space', space, `${icon(space === 'Personal' ? 'lock-keyhole' : 'users-round')}<span class="row-copy"><strong>${e(space)}</strong><span class="secondary">${space === 'Personal' ? 'Only you' : space === 'Family' ? 'You + 3' : 'Only you'}</span></span>${space === s.space ? icon('check') : ''}`, 'space-row ' + (space === s.space ? 'space-chosen' : ''), space, `aria-pressed="${space === s.space}"`)).join('')}${row('files', 'All notes', 'all-notes')}<div class="drawer-rule"></div>${head('Folders')}${tree(s)}${row('folder-plus', 'New folder', 'name-form', 'New folder')}<div class="drawer-rule"></div><div class="space-commands">${row('plus', 'New space', 'name-form', 'New space')}${row('user-round-plus', 'Join a space', 'join')}</div></div><footer class="drawer-foot">${row('circle-user-round', 'Profile', 'settings-group', 'Profile')}${row('settings', 'Settings', 'go', 'settings')}</footer></aside></div>`
  }
  const sortPref = (s) => s.sorts[s.space + '/' + s.folder] || { sort: 'Last edited', density: 'Comfortable' }
  function folder(s, multi = false) {
    const label = s.folder.split('/').at(-1) || 'All notes',
      list = notesIn(s, s.folder || null)
    const pref = sortPref(s),
      subs = P.children(s, s.folder)
    if (pref.sort === 'Title')
      list.sort((a, b) => Number(b.pinned) - Number(a.pinned) || P.title(a).localeCompare(P.title(b)))
    else list.sort((a, b) => Number(b.pinned) - Number(a.pinned) || P.byEdited(a, b))
    const parent = s.folder.split('/').slice(0, -1).join('/')
    return (
      (multi
        ? bar(
            s.selection.size + ' selected',
            ib('list-checks', 'Select all notes', 'select-all'),
            ib('x', 'Leave selection', 'back')
          )
        : bar(s.space + (parent ? ' › ' + P.path(parent) : ''), txt('Select', 'start-select'))) +
      `<div class="scroll list-scroll" data-scroll="folder"><div class="folder-intro"><h1>${e(label)}</h1><span class="secondary">${list.length} ${list.length === 1 ? 'note' : 'notes'}${subs.length ? ' · ' + subs.length + ' ' + (subs.length === 1 ? 'folder' : 'folders') : ''}</span></div>${subs.map((p) => row('folder', p.split('/').at(-1), 'folder', p, arrow())).join('')}<div class="sortbar">${button('sort-menu', 'Sort by ' + pref.sort, icon('arrow-down-wide-narrow') + e(pref.sort) + icon('chevron-down'), 'text-btn')}${button('density', 'List density: ' + pref.density, icon('list-filter') + e(pref.density), 'text-btn')}</div>${list.map((n) => noteRow(s, n, multi, pref.density === 'Compact')).join('') || '<p class="empty">No notes in this folder yet.</p>'}</div>` +
      (multi
        ? `<nav class="bottom-actions" aria-label="Selected note actions">${[
            ['pin', 'Pin', 'bulk-pin'],
            ['folder-input', 'Move', 'bulk-move'],
            ['trash-2', 'Delete', 'bulk-delete']
          ]
            .map(([i, l, a]) =>
              button(
                a,
                l,
                icon(i) + e(l),
                'bottom-action ' + (a === 'bulk-delete' ? 'danger' : ''),
                '',
                s.selection.size ? '' : 'disabled'
              )
            )
            .join('')}</nav>`
        : nav('home'))
    )
  }
  function picker(s) {
    const n = s.notes.find((n) => n.id === s.moving[0]) || P.note(s),
      create = s.pickerKind === 'destination',
      ids = s.moving.length ? s.moving : [n.id]
    const valid = s.picker && (create || ids.some((id) => s.notes.find((q) => q.id === id)?.folder !== s.picker))
    return (
      bar(create ? 'Destination' : 'Move to', '', ib('x', 'Cancel', 'back')) +
      `<div class="scroll" data-scroll="picker"><div class="picker-context"><span class="secondary">${create ? 'New note' : ids.length > 1 ? ids.length + ' notes' : e(P.title(n))}</span><span>${icon('folder')} ${e(n.space + ' › ' + P.path(n.folder))}</span></div>${head('Space')}${
        create
          ? Object.keys(s.folders)
              .map((k) =>
                row(
                  k === 'Personal' ? 'lock-keyhole' : 'users-round',
                  k,
                  'pick-space',
                  k,
                  k === s.pickSpace ? icon('check') : ''
                )
              )
              .join('')
          : `<div class="static-row">${icon('users-round')}${e(s.pickSpace)}</div>`
      }${head('Folders')}${tree(s, true)}</div><footer class="picker-foot"><span class="secondary">${s.picker ? e(s.pickSpace + ' › ' + P.path(s.picker)) : 'Choose a folder'}</span>${txt(create ? 'Use this folder' : 'Move here', 'commit-move', '', 'primary', valid ? '' : 'disabled')}</footer>`
    )
  }
  function searchList(s) {
    if (!s.query.trim())
      return (
        head('Recent searches') + s.recents.map((t) => row('history', t, 'query', t, icon('arrow-up-left'))).join('')
      )
    const q = s.query.trim().toLowerCase()
    const highlight = (t) => {
      const at = t.toLowerCase().indexOf(q)
      return at < 0
        ? e(t)
        : e(t.slice(0, at)) + '<mark>' + e(t.slice(at, at + q.length)) + '</mark>' + e(t.slice(at + q.length))
    }
    const list = s.notes
      .filter(
        (n) =>
          (s.scope === 'All spaces' || n.space === s.space) &&
          (s.scope !== 'This folder' || n.folder === s.folder) &&
          (!s.filters.includes('Pinned') || n.pinned) &&
          (!s.filters.includes('Tasks') || /- \[[ x]\]/.test(n.body)) &&
          (!s.filters.includes('Attachments') || /!\[/.test(n.body)) &&
          (!s.filters.includes('Tags') || /#\w/.test(n.body)) &&
          (P.title(n) + ' ' + n.body).toLowerCase().includes(q)
      )
      .sort(P.byEdited)
    return (
      head(list.length + ' ' + (list.length === 1 ? 'result' : 'results')) +
      list
        .map((n) => {
          const sentence = n.body.split(/(?<=[.!?])\s+|\n/).find((t) => t.toLowerCase().includes(q)) || P.excerpt(n)
          return button(
            'search-hit',
            P.title(n),
            `<span class="note-name">${highlight(P.title(n))}</span><span class="sentence">${highlight(sentence)}</span><span class="secondary">${e(n.space + ' › ' + P.path(n.folder))}</span>`,
            'result-row',
            n.id
          )
        })
        .join('') +
      (list.length
        ? ''
        : `<p class="empty">No notes contain “${e(s.query)}”${s.filters.length ? ' with these filters' : ''}.</p>`)
    )
  }
  function filterButtons(s) {
    return ['Tags', 'Tasks', 'Attachments', 'Pinned']
      .map((name) => {
        const active = s.filters.includes(name)
        const face =
          '<span class="filter-face">' + (active ? icon('check') : '') + '<span>' + e(name) + '</span></span>'
        return button('filter', name, face, 'filter-hit', name, 'aria-pressed="' + active + '"')
      })
      .join('')
  }
  function search(s) {
    return `<div class="search-top"><h1>Search</h1>${field('Search notes', 'query', s.query, 'Search notes')}<div class="scope-wrap">${button('scope-menu', 'Search scope, ' + s.scope, icon('layers-2') + e(s.scope) + icon('chevron-down'), 'chip scope')}<span class="secondary">${e(s.scope === 'This space' ? s.space : s.scope === 'This folder' ? P.path(s.folder) : '')}</span></div><div class="filter-row">${filterButtons(s)}</div></div><div class="scroll" data-scroll="search" data-results>${searchList(s)}</div>${nav('search')}`
  }
  function today(s) {
    const d = s.date,
      id = 'daily-' + P.dateId(d),
      n = s.notes.find((n) => n.id === id)
    return (
      bar('Today', ib('calendar-days', 'Return to today', 'day', 'today'), ib('menu', 'Open Library', 'drawer')) +
      `<div class="scroll daily-page" data-scroll="today"><div class="date-step">${ib('chevron-left', 'Previous day', 'day', '-1')}<span>${e(d.toLocaleDateString('en-US', { month: 'long', year: 'numeric' }))}</span>${ib('chevron-right', 'Next day', 'day', '1')}</div><div class="daily-note"><span class="secondary">${icon('lock-keyhole')} Personal › Daily</span><h1>${e(d.toLocaleDateString('en-US', { weekday: 'long', day: 'numeric', month: 'long' }))}</h1>${button('write-daily', 'Write daily note', e(n?.body || 'Start writing…'), 'daily-body ' + (n?.body ? '' : 'placeholder'))}</div></div>${nav('today')}`
    )
  }
  Object.assign(P, { home, drawer, folder, picker, search, searchList, todayPage: today, sortPref, notesIn })
})()
