;(() => {
  const P = globalThis.PN
  const { e, icon, button, ib, txt, row, head, dot, sheet, back, arrow } = P
  function blocks(md) {
    const lines = md.split('\n'),
      result = []
    for (let i = 0; i < lines.length;) {
      const raw = lines[i++]
      if (!raw.trim()) continue
      let m
      if ((m = /^(#{1,6}) (.*)$/.exec(raw))) result.push({ kind: 'heading', level: m[1].length, text: m[2], raw })
      else if ((m = /^- \[([ xX])\] (.*)$/.exec(raw)))
        result.push({ kind: 'task', done: m[1].toLowerCase() === 'x', text: m[2], raw })
      else if ((m = /^!\[([^\]]*)\]\(([^)]+)\)$/.exec(raw))) result.push({ kind: 'photo', text: m[1], src: m[2], raw })
      else if (raw.startsWith('|')) {
        const rows = [raw]
        while (i < lines.length && lines[i].startsWith('|')) rows.push(lines[i++])
        result.push({
          kind: 'table',
          rows: rows
            .filter((l) => !/^\|[\s:|-]+\|$/.test(l))
            .map((l) =>
              l
                .slice(1, -1)
                .split('|')
                .map((c) => c.trim())
            ),
          raw: rows.join('\n')
        })
      } else if ((m = /^> \[!(\w+)\]\s*(.*)$/.exec(raw))) {
        const body = []
        while (i < lines.length && lines[i].startsWith('>')) body.push(lines[i++])
        result.push({
          kind: 'callout',
          text: m[2] || m[1],
          body: body.map((l) => l.replace(/^> ?/, '')).join(' '),
          raw: [raw, ...body].join('\n')
        })
      } else if (raw.startsWith('```')) {
        const body = []
        while (i < lines.length && !lines[i].startsWith('```')) body.push(lines[i++])
        if (i < lines.length) i++
        result.push({ kind: 'code', text: body.join('\n'), raw: [raw, ...body, '```'].join('\n') })
      } else result.push({ kind: raw === '---' ? 'divider' : 'paragraph', text: raw, raw })
    }
    return result
  }
  function inline(text, editable) {
    return e(text)
      .replace(/\[\[([^\]]+)\]\]/g, (_, v) =>
        editable ? '[[' + v + ']]' : '<a href="#" data-act="wikilink" data-value="' + v + '">' + v + '</a>'
      )
      .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
      .replace(/_([^_]+)_/g, '<i>$1</i>')
      .replace(/==([^=]+)==/g, '<mark>$1</mark>')
      .replace(/~~([^~]+)~~/g, '<s>$1</s>')
  }
  function renderBlocks(s, n, edit) {
    const active = P.prefs.cursors && edit && n.id === 'trip'
    return (
      blocks(n.body)
        .map((b, i) => {
          const attr = `data-block="${i}" data-kind="${b.kind}"`,
            value = e(b.raw)
          switch (b.kind) {
            case 'heading': {
              const tag = 'h' + Math.min(b.level + 1, 6)
              return `<${tag} ${attr} data-level="${b.level}">${inline(b.text, edit)}</${tag}>`
            }
            case 'task':
              return `<div ${attr} class="task" contenteditable="false" data-done="${b.done}">${edit ? button('check-task', b.text, `<span class="tickbox ${b.done ? 'checked' : ''}">${b.done ? icon('check') : ''}</span><span>${e(b.text)}</span>`, 'task-hit', i, `role="checkbox" aria-checked="${b.done}"`) : `<span class="task-static" role="checkbox" aria-disabled="true" aria-checked="${b.done}"><span class="tickbox ${b.done ? 'checked' : ''}">${b.done ? icon('check') : ''}</span><span>${e(b.text)}</span></span>`}</div>`
            case 'photo': {
              const src = b.src === 'lisbon.jpg' || s.files?.includes(b.src) ? b.src : ''
              return `<figure ${attr} data-md="${value}" contenteditable="false">${src ? button('photo-view', b.text, '<img src="' + e(src) + '" alt="' + e(b.text) + '" width="960" height="540">', 'photo-hit', src) : '<span>Image not available yet</span>'}<figcaption>${e(b.text)}</figcaption></figure>`
            }
            case 'table':
              return `<div ${attr} data-md="${value}" contenteditable="false" class="table-scroll" tabindex="0" aria-label="Ferry times, horizontally scrollable"><div class="note-table" role="table">${b.rows.map((r, j) => '<div role="row" class="table-row ' + (j ? '' : 'th') + '">' + r.map((t) => '<span role="' + (j ? 'cell' : 'columnheader') + '">' + e(t) + '</span>').join('') + '</div>').join('')}</div></div>`
            case 'callout':
              return `<aside ${attr} data-md="${value}" contenteditable="false" class="callout"><strong>${icon('info')}${e(b.text)}</strong><p>${e(b.body)}</p></aside>`
            case 'divider':
              return `<div ${attr} data-md="---" class="doc-rule" contenteditable="false"></div>`
            case 'code':
              return `<pre ${attr} data-md="${value}">${e(b.text)}</pre>`
            default: {
              let body = inline(b.text, edit)
              if (edit && n.id === 'trip' && i === 0 && s.mockCaret && b.text === P.intro) {
                body = body.replace(
                  'first ferry',
                  s.sampleSelection
                    ? '<span class="sample-selection"><span class="selection-grip start" contenteditable="false" data-decoration></span>first ferry<span class="selection-grip end" contenteditable="false" data-decoration></span></span>'
                    : 'first ferry<span class="fixture-caret" contenteditable="false" data-decoration></span>'
                )
              }
              if (active && i === 0)
                body =
                  `<span class="peer-caret" contenteditable="false" data-decoration aria-label="Mira, Tablet"><span>Mira</span></span>` +
                  body
              return `<p ${attr} class="${!edit && s.kept[n.id] === b.text ? 'kept ' : ''}${active && i === 0 ? 'has-peer' : ''}">${body}</p>`
            }
          }
        })
        .join('') || (edit ? '<p data-block="0" data-kind="paragraph"><br></p>' : '')
    )
  }
  function deviceState(s, n) {
    return s.syncOverride || (n?.dirty ? 'Saved here' : n?.receipt || 'Synced to Laptop')
  }
  function noteBar(s, n, read) {
    const label = deviceState(s, n, read)
    return `<header class="appbar note-bar ${read ? 'readbar' : 'writebar'}">${back()}<button type="button" class="note-ident" data-act="sync" aria-label="${e(n.space + ' › ' + P.path(n.folder) + ', ' + label)}"><span class="crumb" title="${e(n.space + ' › ' + P.path(n.folder))}">${e(n.space + ' › ' + P.path(n.folder))}</span>${P.receipt(label)}</button>${read ? '' : ib('book-open', 'Read note', 'read')}${button('type-sheet', 'Typography', 'Aa', 'icon-btn aa')}${ib('ellipsis-vertical', 'More note actions', 'actions')}</header>`
  }
  function readingNav(read) {
    return `<nav class="reading-nav" aria-label="Note tools">${[
      ['library-big', 'Library', 'library'],
      ['search', 'Find in note', 'find'],
      ['square-pen', read ? 'Edit' : 'Write', 'write'],
      ['panel-right', 'Details', 'details']
    ]
      .map(([i, l, a]) =>
        button(a, l, icon(i) + '<span>' + l + '</span>', 'reading-action ' + (a === 'write' ? 'emphasis' : ''))
      )
      .join('')}</nav>`
  }
  function toolbar(s) {
    const selection = s.sampleSelection || s.selectionRange?.text
    const list = selection
      ? P.selected
      : s.editorContext === 'code'
        ? [P.ordinary[5], P.ordinary[6]]
        : s.editorContext === 'list'
          ? [
              ['outdent', 'Outdent'],
              ['indent', 'Indent'],
              P.ordinary[1],
              ['list-ordered', 'Numbered list'],
              ...P.ordinary.slice(5)
            ]
          : P.prefs.tools.filter((t) => !P.prefs.hidden.includes(t)).map((t) => P.ordinary.find((p) => p[1] === t))
    return `<div class="keyboard-tools" role="toolbar" aria-label="${selection ? 'Selected text' : 'Writing'} tools">${list.map(([i, l]) => button('tool', l, icon(i, 22), l === 'More options' ? 'insert-key' : '', l)).join('')}</div>`
  }
  function keyboard() {
    const keys = (letters) =>
      letters
        .split('')
        .map((c) => '<span class="key">' + c + '</span>')
        .join('')
    return `<div class="keyboard" aria-hidden="true"><div class="suggestions">${icon('layout-grid')}<span>the</span><span>to</span><span>and</span>${icon('mic')}</div><div class="key-row">${keys('qwertyuiop')}</div><div class="key-row mid">${keys('asdfghjkl')}</div><div class="key-row"><span class="key mod">${icon('arrow-big-up')}</span>${keys('zxcvbnm')}<span class="key mod">${icon('delete')}</span></div><div class="key-row bottom"><span class="key mod">?123</span><span class="key">,</span><span class="key spacekey">English</span><span class="key">.</span><span class="key mod">${icon('corner-down-left')}</span></div></div>`
  }
  function plus(s) {
    return `<div class="plus-panel" aria-label="Insert"><div class="insert-scroll"><div class="insert-recent"><span class="small">Recent</span>${P.prefs.recentTools.map((t) => button('insert', t, '<span>' + e(t) + '</span>', 'recent-chip', t)).join('')}</div><div class="insert-grid">${P.inserts.map(([i, l]) => button('insert', l, icon(i) + '<span>' + e(l) + '</span>', 'insert-cell', l)).join('')}</div>${s.redo.length ? txt('Redo', 'tool', 'Redo', 'text-btn') : ''}</div></div>`
  }
  function editor(s, read = false, covered = false) {
    const n = P.note(s),
      source = !read && s.view === 'Source',
      typing = !read && s.keyboard && !covered
    const dest =
      !read && n.fresh
        ? button(
            'destination',
            'Change destination',
            icon('folder') + e(n.space + ' › ' + P.path(n.folder)) + icon('chevron-down'),
            'chip destination'
          )
        : ''
    const find =
      s.find === null
        ? ''
        : `<div class="find-row">${P.field('Find in note', 'find', s.find, 'Find in note')}${ib('chevron-down', 'Next match', 'find-next')}${ib('x', 'Close Find', 'find-close')}</div>`
    const area = source
      ? `<textarea class="source-body" data-field="source" aria-label="Markdown source" spellcheck="false">${e(n.body)}</textarea>`
      : `<div class="body-blocks ${read ? '' : 'editable'}" ${read ? '' : `contenteditable="true" role="textbox" aria-label="Note body" aria-multiline="true" spellcheck="${P.prefs.spell}"`}>${renderBlocks(s, n, !read)}</div>`
    return (
      (P.prefs.focus && !covered
        ? `<div class="focus-head">${button('exit-focus', 'Show tools', icon('minimize-2') + 'Show tools', 'text-btn')}</div>`
        : noteBar(s, n, read)) +
      find +
      `<div class="scroll document ${read ? 'reading' : 'writing'} ${P.prefs.focus ? 'focused' : ''}" data-scroll="document"><div class="measure">${dest}<h1 class="document-title" ${read ? '' : 'contenteditable="true" role="textbox" aria-label="Note title" data-field="title"'}>${e(n.title || (read ? P.title(n) : ''))}</h1>${area}</div></div>` +
      (typing ? toolbar(s) + (s.screen === 'plus-panel' ? plus(s) : keyboard()) : P.prefs.focus ? '' : readingNav(read))
    )
  }
  function details(s) {
    const type = s.screen.split('-')[1],
      n = P.note(s),
      parts = blocks(n.body)
    const tabs = ['outline', 'links', 'history', 'info']
    const links = (t) => [...t.matchAll(/\[\[([^\]]+)\]\]/g)].map((m) => m[1])
    const context = (body, title) =>
      body
        .split('\n')
        .find((l) => l.includes('[[' + title + ']]'))
        ?.replace(/\[\[|\]\]/g, '') || ''
    let content = ''
    if (type === 'outline')
      content =
        '<div class="outline-list">' +
        parts
          .map((b, i) =>
            b.kind === 'heading'
              ? button(
                  'jump',
                  b.text,
                  `<span class="heading-level">H${b.level}</span><span>${e(b.text)}</span>${icon('corner-down-left')}`,
                  'outline-row',
                  i,
                  `style="padding-left:${16 + Math.max(0, b.level - 2) * 16}px"`
                )
              : ''
          )
          .join('') +
        '</div>'
    if (type === 'outline' && !parts.some((b) => b.kind === 'heading'))
      content = '<p class="empty">No headings yet.</p>'
    if (type === 'links') {
      const item = (t, ctx, out) =>
        button(
          'wikilink',
          t,
          icon(out ? 'arrow-up-right' : 'arrow-down-left') +
            '<span class="row-copy"><strong>' +
            e(t) +
            '</strong><span class="secondary">' +
            e(ctx) +
            '</span></span>',
          'action-row link-row',
          t
        )
      const outgoing = [...new Set(links(n.body))],
        incoming = s.notes.filter((a) => a.space === n.space && links(a.body).includes(P.title(n)))
      content =
        head('Links from this note', '<span class="count">' + outgoing.length + '</span>') +
        outgoing.map((t) => item(t, context(n.body, t), true)).join('') +
        head('Mentioned in', '<span class="count">' + incoming.length + '</span>') +
        incoming.map((a) => item(P.title(a), context(a.body, P.title(n)), false)).join('')
    }
    if (type === 'history') {
      const entries =
        s.revisions[n.id] ||
        (n.id === 'trip'
          ? [
              ['Saved', 'Today, 9:29', 'Mira', 'Tablet'],
              ['AI edit', 'Yesterday, 18:12', 'Jo', 'Laptop'],
              ['Restored', 'Yesterday, 17:48', 'You', 'This phone']
            ]
          : [['Saved', n.time + ' ago', n.writer, P.devices[n.writer][1]]])
      content = entries
        .map(([label, time, person, device], i) =>
          button(
            'revision',
            label + ', ' + time,
            `<span class="timeline-mark">${dot(person)}</span><span class="row-copy"><span class="title-line"><strong>${e(label)}</strong><span class="small">${e(time)}</span></span><span class="secondary">${e(person)} · ${e(device)}</span></span>`,
            'history-row',
            i
          )
        )
        .join('')
    }
    if (type === 'info') {
      const words =
        n.body
          .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
          .replace(/\[!\w+\]/g, '')
          .match(/[\p{L}\p{N}]+(?:[’'-][\p{L}\p{N}]+)*/gu) || []
      const meta = (k, v) => `<div class="info-row"><span class="secondary">${e(k)}</span><span>${v}</span></div>`
      content =
        row('folder', P.path(n.folder), 'move', '', arrow()) +
        meta('Words', words.length) +
        meta('Created', n.fresh ? 'Today' : 'Nov 28, 10:14') +
        meta('Edited', n.dirty ? 'Just now' : e(n.time + ' ago')) +
        meta('Last device', e(P.devices[n.writer][1])) +
        head('Who has access') +
        (n.space === 'Personal'
          ? meta('Personal', 'Only you')
          : ['You', 'Mira', 'Jo', 'Sam']
              .map((w, i) => meta(['Owner', 'Admin', 'Editor', 'Viewer'][i], dot(w) + ' ' + w))
              .join('')) +
        head('Attachments') +
        (parts
          .filter((b) => b.kind === 'photo')
          .map((b) => row('image', b.src === 'lisbon.jpg' ? 'lisbon.jpg' : b.text, 'photo-view', b.src, arrow()))
          .join('') || '<p class="empty">No attachments.</p>')
    }
    return sheet(
      'Details',
      `<div class="detail-tabs" role="tablist" aria-label="Note details">${tabs.map((t) => button('detail-tab', t[0].toUpperCase() + t.slice(1), t[0].toUpperCase() + t.slice(1), t === type ? 'current' : '', t, `role="tab" aria-selected="${t === type}"`)).join('')}</div><div class="scroll sheet-content" data-scroll="details-${type}" role="tabpanel" aria-label="${e(type)}">${content}</div>`,
      'details-sheet',
      true,
      s.expandedSheet
    )
  }
  function actions(s) {
    const n = P.note(s)
    return sheet(
      P.title(n),
      `<div class="scroll" data-scroll="actions"><div class="action-trio">${[
        ['folder-input', 'Move', 'move'],
        ['pin', n.pinned ? 'Unpin' : 'Pin', 'pin'],
        ['share-2', 'Share a copy', 'share']
      ]
        .map(([i, l, a]) => button(a, l, icon(i, 24) + '<span>' + l + '</span>', 'trio-item'))
        .join('')}</div>${[
        ['bookmark', 'Keep my place', 'keep'],
        ['history', 'History', 'details-history'],
        ['info', 'Note info', 'details-info'],
        ['pencil', 'Rename', 'rename'],
        ['copy', 'Duplicate', 'duplicate'],
        ['file-down', 'Export Markdown', 'export']
      ]
        .map(([i, l, a]) => row(i, l, 'note-action', a))
        .join('')}<div class="separate danger">${row('trash-2', 'Delete', 'note-action', 'delete')}</div></div>`,
      'actions-sheet'
    )
  }
  Object.assign(P, { blocks, renderBlocks, editor, toolbar, details, actions, deviceState, readingNav })
})()
