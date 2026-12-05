/* global document */
;(() => {
  const P = globalThis.PN
  const { e, icon, txt, row, head, sheet, field, toggle } = P
  const p = P.prefs
  function finish(s, msg) {
    s.modal = null
    P.draw(s)
    if (msg) P.toast(s, msg)
  }
  function openModal(s, type, title, value = '') {
    s.modal = { type, title, value }
    P.draw(s)
    const ph = P.phoneFor(s)
    ;(
      ph.querySelector('[data-field="modal-input"]') || ph.querySelector('.layer:last-child [role="dialog"] button')
    )?.focus({ preventScroll: true })
  }
  function utility(s) {
    const m = s.modal,
      n = P.note(s),
      c = P.config
    const choices = (items, action, chosen) =>
      items.map((v) => row(v === chosen ? 'circle-check' : 'circle', v, action, v)).join('')
    let content
    switch (m.type) {
      case 'tools':
        return P.toolSettings()
      case 'scope':
        content = choices(['This folder', 'This space', 'All spaces'], 'choose-scope', s.scope)
        break
      case 'sort':
        content = choices(['Last edited', 'Title'], 'choose-sort', P.sortPref(s).sort)
        break
      case 'space-menu':
        content =
          row('folder-tree', 'Browse folders', 'drawer') +
          row('search', 'Search notes', 'tab', 'search') +
          row('user-round-plus', 'Share & members', 'account-open', 'people') +
          row('settings', 'Settings', 'go', 'settings')
        break
      case 'sync':
        content =
          `<div class="dialog-body"><p>${e(P.deviceState(s, n, s.screen === 'reading'))}</p></div>` +
          row('smartphone', 'This phone', 'dismiss', '', '<span class="secondary">Saved locally</span>') +
          (P.deviceState(s, n) === 'Only on this device'
            ? ''
            : row(
                'laptop',
                'Laptop',
                'dismiss',
                '',
                '<span class="secondary">' +
                  (s.syncOverride === 'Saved here' ? 'Online' : 'Last seen at 9:41') +
                  '</span>'
              ))
        break
      case 'delete':
        content = `<div class="dialog-body"><p>${s.deleting.length === 1 ? 'Move “' + e(P.title(s.notes.find((a) => a.id === s.deleting[0]))) + '” to deleted notes?' : 'Delete these ' + s.deleting.length + ' notes?'}</p><div class="dialog-actions">${txt('Cancel', 'dismiss')}${txt('Delete', 'commit-delete', '', 'primary')}</div></div>`
        break
      case 'form':
      case 'link':
      case 'join':
        content = `<form class="dialog-body" data-form>${field(m.title, 'modal-input', m.value, m.type === 'join' ? '8-digit code' : m.title, m.type === 'link' ? 'link' : m.type === 'join' ? 'hash' : 'pencil')}<div class="form-error secondary" role="status"></div><div class="dialog-actions">${txt('Cancel', 'dismiss')}${txt(m.type === 'join' ? 'Join' : m.type === 'link' ? 'Insert link' : m.title === 'Rename' ? 'Save' : 'Create', 'commit-form', '', 'primary')}</div></form>`
        break
      case 'photo':
        content = `<img class="attachment-full" src="${e(m.value)}" alt="${e(m.title)}">`
        break
      case 'share':
        content = `<div class="dialog-body"><textarea readonly aria-label="Share a copy">${e(P.title(n) + '\n\n' + n.body)}</textarea>${txt('Copy text', 'copy-note', '', 'primary')}</div>`
        break
      case 'revision':
        content = `<div class="scroll dialog-body"><h3>${e(P.title(n))}</h3><p>${e(m.value)}</p><div class="type-preview">${e(P.excerpt(n))}</div></div>`
        break
      case 'group': {
        const data = {
          Profile: [
            ['user-round', 'Display name', 'Alex'],
            ['key-round', 'Recovery phrase', 'Saved']
          ],
          'Account & devices': [
            ['smartphone', 'This phone', 'Android'],
            ['laptop', 'Laptop', 'Linked']
          ],
          'Devices & sync': [
            ['smartphone', 'This phone', 'Saved here'],
            ['laptop', 'Laptop', 'Online']
          ],
          About: [['info', 'PeerNotes', '0.1.0']]
        }
        content = (data[m.title] || [])
          .map(
            ([i, l, v]) =>
              `<div class="static-row">${icon(i)}<span class="grow">${e(l)}</span><span class="secondary">${e(v)}</span></div>`
          )
          .join('')
        if (m.title === 'Devices & sync')
          content += toggle('background', 'Keep syncing in the background', p.background)
        if (m.title === 'Privacy') content = toggle('webImages', 'Show images from web links', p.webImages)
        if (m.title === 'Updates')
          content =
            '<div class="settings-inset">' +
            head('Channel') +
            P.segment('Channel', ['Stable', 'Beta'], p.channel, 'channel') +
            '</div>' +
            toggle('autoUpdate', 'Check for updates automatically', p.autoUpdate) +
            toggle('mobileUpdate', 'Download over mobile data', p.mobileUpdate)
        break
      }
      case 'sample':
        content =
          '<div class="dialog-body"><p>Cais do Sodré is the Lisbon terminal for the ferry to Cacilhas.</p></div>'
        break
      default:
        content = '<div class="dialog-body"><p>' + e(c.theme) + '</p></div>'
    }
    return sheet(m.title, '<div class="scroll">' + content + '</div>', 'utility-sheet')
  }
  function openNote(s, id, read) {
    const n = s.notes.find((t) => t.id === id)
    if (!n) return
    P.capture(s)
    s.noteId = id
    s.keyboard = true
    s.mockCaret = false
    s.sampleSelection = false
    s.selectionRange = null
    s.editorContext = 'prose'
    s.syncOverride = n.dirty ? 'Saved here' : null
    s.find = null
    s.view = read ? 'Reading' : s.noteViews[id] || p.defaultView
    P.go(s, s.view === 'Reading' ? 'reading' : 'editor-writing')
  }
  function create(s, daily = false) {
    const id = daily ? 'daily-' + P.dateId(s.date) : 'new-' + ++P.sequence
    if (!s.notes.some((n) => n.id === id))
      s.notes.unshift({
        id,
        title: daily ? s.date.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' }) : '',
        body: '',
        space: daily ? 'Personal' : s.space,
        folder: daily ? 'Daily' : s.folder || s.folders[s.space][0],
        time: 'Just now',
        writer: 'You',
        pinned: false,
        fresh: !daily,
        dirty: true
      })
    s.noteViews[id] = 'Live'
    openNote(s, id, false)
    s.pendingFocus = 'body'
    P.after(s)
  }
  function pick(s, kind, ids) {
    const n = s.notes.find((n) => n.id === ids[0]) || P.note(s)
    s.pickerKind = kind
    s.moving = ids
    s.pickSpace = n.space
    s.picker = kind === 'destination' ? n.folder : ''
    s.drill = ''
    s.expanded.add('Travel')
    P.go(s, 'move-picker')
  }
  function remove(s, ids) {
    s.deleting = ids.filter((i) => s.notes.some((n) => n.id === i))
    if (!s.deleting.length) return
    if (p.confirm)
      openModal(s, 'delete', s.deleting.length === 1 ? 'Delete note?' : 'Delete ' + s.deleting.length + ' notes?')
    else erase(s)
  }
  function erase(s) {
    const deleted = s.notes.map((n, index) => ({ n, index })).filter((a) => s.deleting.includes(a.n.id))
    s.notes = s.notes.filter((n) => !s.deleting.includes(n.id))
    s.selection.clear()
    s.modal = null
    s.stack = []
    s.deleted = deleted
    s.noteId = s.notes[0]?.id
    P.go(s, s.lastList === 'folder' ? 'folder' : 'home', true)
    P.toast(
      s,
      deleted.length === 1 ? '“' + P.title(deleted[0].n) + '” deleted' : deleted.length + ' notes deleted',
      true
    )
  }
  function commitForm(s, phone) {
    const m = s.modal,
      input = phone.querySelector('[data-field="modal-input"]'),
      value = input?.value.trim() || '',
      error = phone.querySelector('.form-error')
    if (!value) {
      error.textContent = 'Enter ' + (m.type === 'join' ? 'a code.' : 'a name.')
      return
    }
    if (m.type === 'join') {
      error.textContent = /^\d{8}$/.test(value)
        ? 'Joining requires a connected PeerNotes device.'
        : 'Enter the eight digits shown on the inviting device.'
      return
    }
    if (m.type === 'link') {
      s.modal = null
      P.draw(s)
      P.insertText(s, P.phoneFor(s), '[[' + value + ']]')
      return
    }
    if (m.title === 'Rename') {
      P.note(s).title = value
      P.note(s).dirty = true
      finish(s, 'Note renamed')
      return
    }
    if (m.title === 'New folder') {
      if (
        /[\\/:*?"<>|]/.test(value) ||
        Array.from(value).some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127) ||
        value.length > 200 ||
        s.folders[s.space].includes(value)
      ) {
        error.textContent = 'Choose a different folder name.'
        return
      }
      s.folders[s.space].push(value)
    } else {
      if (value.length > 80 || Object.hasOwn(s.folders, value)) {
        error.textContent = 'Choose a different space name.'
        return
      }
      s.folders[value] = ['Notes']
      s.space = value
      s.folder = 'Notes'
    }
    finish(s, m.title === 'New folder' ? 'Folder created' : 'Space created')
  }
  function attach(s, kind) {
    if (kind === 'Paste image') {
      if (!navigator.clipboard?.read) {
        P.toast(s, 'No image on clipboard')
        return
      }
      navigator.clipboard
        .read()
        .then(async (items) => {
          for (const item of items) {
            const type = item.types.find((t) => t.startsWith('image/'))
            if (type) {
              addFile(s, await item.getType(type), 'Pasted image')
              return
            }
          }
          P.toast(s, 'No image on clipboard')
        })
        .catch(() => P.toast(s, 'Clipboard image unavailable'))
      return
    }
    const input = document.createElement('input')
    input.type = 'file'
    if (kind !== 'File') input.accept = 'image/*'
    if (kind === 'Camera') input.setAttribute('capture', 'environment')
    input.onchange = () => {
      if (input.files[0]) addFile(s, input.files[0], input.files[0].name)
    }
    input.click()
  }
  function addFile(s, file, name) {
    const src = URL.createObjectURL(file)
    ;(s.files ??= []).push(src)
    const safeName = name.replace(/[[\]]/g, '')
    P.revise(
      s,
      P.note(s).body + '\n\n' + (file.type.startsWith('image/') ? '!' : '') + '[' + safeName + '](' + src + ')'
    )
    P.draw(s)
  }
  function noteAction(s, action) {
    const n = P.note(s)
    switch (action) {
      case 'keep': {
        const b = P.blocks(n.body)[s.blockIndex || 0],
          text = b?.text || P.excerpt(n)
        s.keptId = n.id
        s.kept[n.id] = text
        P.backTo(s)
        P.toast(s, 'Place kept in ' + P.title(n))
        break
      }
      case 'details-history':
      case 'details-info':
        P.go(s, action, true)
        break
      case 'rename':
        openModal(s, 'form', 'Rename', n.title)
        break
      case 'duplicate': {
        const copy = {
          ...n,
          id: 'copy-' + ++P.sequence,
          title: P.title(n) + ' copy',
          time: 'Just now',
          writer: 'You',
          dirty: true
        }
        s.notes.unshift(copy)
        openNote(s, copy.id)
        P.toast(s, 'Note duplicated')
        break
      }
      case 'export': {
        const a = document.createElement('a'),
          url = URL.createObjectURL(new Blob([P.title(n) + '\n\n' + n.body], { type: 'text/markdown' }))
        a.href = url
        a.download = P.title(n).replace(/[\\/:*?"<>|]/g, '-') + '.md'
        a.click()
        setTimeout(() => URL.revokeObjectURL(url), 3000)
        P.backTo(s)
        break
      }
      case 'delete':
        remove(s, [n.id])
        break
    }
  }
  function day(s, value) {
    if (value === 'today') s.date = new Date(P.today)
    else s.date.setDate(s.date.getDate() + Number(value))
    P.draw(s)
  }
  function handle(s, a, v, phone) {
    const n = P.note(s)
    switch (a) {
      case 'open-note':
        openNote(s, v)
        break
      case 'resume':
        openNote(s, v, true)
        s.jump = 'kept'
        P.after(s)
        break
      case 'new':
        create(s)
        break
      case 'write-daily':
        create(s, true)
        break
      case 'day':
        day(s, v)
        break
      case 'drawer':
        s.drill = ''
        P.go(s, 'drawer')
        break
      case 'space':
        s.space = v
        s.folder = s.folders[v][0]
        s.drill = ''
        P.go(s, 'home', true)
        break
      case 'all-notes':
        P.go(s, 'home', true)
        break
      case 'folder':
        s.folder = v
        s.lastList = 'folder'
        s.drill = ''
        P.go(s, 'folder')
        break
      case 'drill':
        s.drill = v
        P.draw(s)
        break
      case 'drill-up':
        s.drill = s.drill.split('/').slice(0, -1).join('/')
        P.draw(s)
        break
      case 'disclose':
        if (s.expanded.has(v)) s.expanded.delete(v)
        else s.expanded.add(v)
        P.draw(s)
        break
      case 'name-form':
        openModal(s, 'form', v)
        break
      case 'join':
        P.go(s, 'join-space')
        break
      case 'space-menu':
        openModal(s, 'space-menu', s.space)
        break
      case 'sort-menu':
        openModal(s, 'sort', 'Sort notes')
        break
      case 'choose-sort':
        s.sorts[s.space + '/' + s.folder] = { ...P.sortPref(s), sort: v }
        finish(s)
        break
      case 'density':
        s.sorts[s.space + '/' + s.folder] = {
          ...P.sortPref(s),
          density: P.sortPref(s).density === 'Compact' ? 'Comfortable' : 'Compact'
        }
        P.draw(s)
        break
      case 'start-select':
        s.selection.clear()
        P.go(s, 'multiselect')
        break
      case 'select-note':
        if (s.selection.has(v)) s.selection.delete(v)
        else s.selection.add(v)
        P.draw(s)
        P.say(s.selection.size + ' selected')
        break
      case 'select-all':
        s.selection = new Set(P.notesIn(s, s.folder || null).map((n) => n.id))
        P.draw(s)
        break
      case 'bulk-pin':
        for (const q of s.notes) if (s.selection.has(q.id)) q.pinned = true
        P.backTo(s)
        P.toast(s, 'Notes pinned')
        break
      case 'bulk-move':
        pick(s, 'move', [...s.selection])
        break
      case 'bulk-delete':
        remove(s, [...s.selection])
        break
      case 'move':
        pick(s, 'move', [n.id])
        break
      case 'destination':
        pick(s, 'destination', [n.id])
        break
      case 'pick':
        s.picker = v
        P.draw(s)
        break
      case 'pick-space':
        s.pickSpace = v
        s.picker = ''
        s.drill = ''
        P.draw(s)
        break
      case 'commit-move': {
        const ids = s.moving.length ? s.moving : [n.id]
        for (const q of s.notes)
          if (ids.includes(q.id)) {
            q.folder = s.picker
            q.space = s.pickSpace
          }
        const dest = P.path(s.picker)
        P.backTo(s)
        if (s.screen === 'multiselect') {
          s.selection.clear()
          P.backTo(s)
        }
        if (s.pickerKind === 'destination') {
          s.pendingFocus = 'body'
          P.after(s)
        }
        P.toast(s, (s.pickerKind === 'destination' ? 'Destination set to ' : 'Moved to ') + dest)
        break
      }
      case 'pin':
        n.pinned = !n.pinned
        P.backTo(s)
        P.toast(s, n.pinned ? 'Note pinned' : 'Note unpinned')
        break
      case 'note-action':
        noteAction(s, v)
        break
      case 'share':
        if (navigator.share) {
          navigator.share({ title: P.title(n), text: P.title(n) + '\n\n' + n.body }).catch((err) => {
            if (err.name !== 'AbortError') openModal(s, 'share', 'Share a copy')
          })
        } else openModal(s, 'share', 'Share a copy')
        break
      case 'copy-note': {
        const area = phone.querySelector('.dialog-body textarea')
        area.focus()
        area.select()
        const ok = document.execCommand('copy')
        if (ok) finish(s, 'Text copied')
        else P.say('Text selected for copying')
        break
      }
      case 'commit-delete':
        erase(s)
        break
      case 'undo-delete':
        for (const { n: q, index } of s.deleted || []) s.notes.splice(index, 0, q)
        s.deleted = null
        P.draw(s)
        P.say('Deletion undone')
        break
      case 'commit-form':
        commitForm(s, phone)
        break
      case 'scope-menu':
        openModal(s, 'scope', 'Search scope')
        break
      case 'choose-scope':
        s.scope = v
        finish(s)
        break
      case 'filter':
        s.filters = s.filters.includes(v) ? s.filters.filter((t) => t !== v) : [...s.filters, v]
        P.draw(s)
        break
      case 'query':
        s.query = v
        P.draw(s)
        break
      case 'search-hit':
        s.recents = [s.query, ...s.recents.filter((t) => t !== s.query)].slice(0, 5)
        openNote(s, v)
        s.jump = 'match'
        P.after(s)
        break
      case 'clear': {
        const input = phone.querySelector(`[data-field="${v}"]`)
        if (input) {
          input.value = ''
          input.dispatchEvent(new Event('input', { bubbles: true }))
          input.focus()
        }
        break
      }
      case 'find':
        s.find = ''
        P.draw(s)
        P.phoneFor(s).querySelector('[data-field="find"]').focus()
        break
      case 'find-next':
        s.findIndex++
        P.findMatch(s)
        break
      case 'find-close':
        s.find = null
        P.draw(s)
        break
      case 'read':
      case 'write':
      case 'note-mode': {
        const passage = P.passage(phone)
        if (passage && (s.view === 'Reading' || !s.selectionRange))
          s.selectionRange = { start: passage.start, end: passage.start, text: '' }
        s.view = a === 'read' ? 'Reading' : a === 'write' ? 'Live' : v
        s.noteViews[n.id] = s.view
        s.keyboard = s.view !== 'Reading'
        s.sampleSelection = false
        s.mockCaret = false
        if (s.screen === 'typography-sheet' && s.stack.length) s.stack.pop()
        P.go(s, s.view === 'Reading' ? 'reading' : 'editor-writing', true)
        if (s.keyboard) {
          s.pendingFocus = 'body'
          P.after(s)
        }
        if (passage && passage.distance !== null) {
          const sc = P.phoneFor(s).querySelector('.document'),
            block = sc.querySelector('[data-block="' + passage.index + '"]')
          if (block)
            sc.scrollTop += block.getBoundingClientRect().top - sc.getBoundingClientRect().top - passage.distance
        }
        break
      }
      case 'type-sheet':
        P.go(s, 'typography-sheet')
        break
      case 'actions':
        P.go(s, 'note-actions')
        break
      case 'details':
        s.expandedSheet = false
        P.go(s, 'details-outline')
        break
      case 'detail-tab':
        P.go(s, 'details-' + v, true)
        break
      case 'expand':
        s.expandedSheet = !s.expandedSheet
        P.draw(s)
        break
      case 'jump':
        P.backTo(s)
        s.jump = Number(v)
        P.after(s)
        break
      case 'wikilink': {
        const q = s.notes.find((q) => q.space === n.space && P.title(q).toLowerCase() === v.toLowerCase())
        if (q) openNote(s, q.id, true)
        else {
          const id = 'link-' + ++P.sequence
          s.notes.unshift({ ...n, id, title: v, body: '', pinned: false, fresh: true, dirty: true })
          openNote(s, id)
        }
        break
      }
      case 'revision': {
        // Same entries as editor.js Details › History.
        const label = s.revisions[n.id]?.[v]?.[0] ?? (n.id === 'trip' ? ['Saved', 'AI edit', 'Restored'][v] : 'Saved')
        if (label === 'AI edit') P.extraActions['system-open'](s, 'ai-review')
        else P.extraActions['system-revision'](s, v)
        break
      }
      case 'sync':
        if (s.syncOverride === 'Save failed · Retry') {
          s.syncOverride = 'Saved here'
          P.draw(s)
          P.say('Saved here')
        } else openModal(s, 'sync', 'Devices & sync')
        break
      case 'tool':
        P.tool(s, phone, v)
        break
      case 'insert':
        P.insert(s, v)
        break
      case 'check-task': {
        const list = P.blocks(n.body).map((b) => b.raw)
        list[Number(v)] = list[Number(v)].replace(/^- \[([ x])\]/, (_, c) => (c === 'x' ? '- [ ]' : '- [x]'))
        P.revise(s, list.join('\n\n'))
        P.draw(s)
        break
      }
      case 'photo-view':
        P.extraActions['system-image'](s, v)
        break
      case 'toggle':
        p[v] = !p[v]
        P.draw(s)
        break
      case 'exit-focus':
        p.focus = false
        P.draw(s)
        break
      case 'step': {
        const [k, dir] = v.split('|'),
          values =
            k === 'size'
              ? [15, 16, 17, 18, 20, 22, 24, 28, 34]
              : k === 'leading'
                ? [1.4, 1.5, 1.6, 1.7, 1.8, 2]
                : [12, 16, 20, 24, 32]
        p[k] = values[Math.max(0, Math.min(values.length - 1, values.indexOf(p[k]) + Number(dir)))]
        P.styleType()
        P.draw(s)
        break
      }
      case 'font':
        p.font = v
        P.styleType()
        P.draw(s)
        break
      case 'default-view':
        p.defaultView = v
        P.draw(s)
        break
      case 'channel':
        p.channel = v
        P.draw(s)
        break
      case 'settings-group': {
        const to = {
          Appearance: 'settings-appearance',
          Editor: 'settings-editor',
          Profile: 'profile',
          'Account & devices': 'devices',
          'Devices & sync': 'settings-sync',
          Privacy: 'settings-privacy',
          Updates: 'settings-updates'
        }[v]
        if (to) P.go(s, to)
        else openModal(s, 'group', v)
        break
      }
      case 'custom-tools':
        openModal(s, 'tools', 'Keyboard toolbar')
        break
      case 'reorder': {
        const [t, d] = v.split('|'),
          at = p.tools.indexOf(t)
        p.tools.splice(at, 1)
        p.tools.splice(at + Number(d), 0, t)
        P.draw(s)
        break
      }
      case 'hide-tool':
        p.hidden = p.hidden.includes(v) ? p.hidden.filter((t) => t !== v) : [...p.hidden, v]
        P.draw(s)
        break
      case 'sample-link':
        openModal(s, 'sample', 'Cais do Sodré')
        break
      case 'dismiss':
        finish(s)
        break
      default:
        if (!P.extraActions[a]) return false
        P.extraActions[a](s, v, phone)
    }
    return true
  }
  Object.assign(P, { openNote, openModal, utility, handle, attach, sequence: 20 })
})()
