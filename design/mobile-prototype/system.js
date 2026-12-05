/* global document, location, ClipboardItem, CSS */
;(() => {
  const P = globalThis.PN
  const { e, icon, button, ib, txt, row, bar, head, dot } = P
  const params = new URLSearchParams(location.search)
  const desktopHost = params.get('host') === 'laptop'
  const trip = P.note(P.create('revision')).body
  const versionSeed = [
    ['Saved', 'Today, 9:29', 'Mira', 'Tablet', trip.replace('first ferry', 'second ferry')],
    ['AI edit', 'Yesterday, 18:12', 'Jo', 'Laptop', trip],
    ['Restored', 'Yesterday, 17:48', 'You', 'This phone', trip.replace('paper map', 'printed map')]
  ]
  const photoCaption = 'Lisbon from the Cacilhas ferry.'
  const aiBefore = 'Meet Mira by the ticket hall'
  const aiAfter = 'Meet Mira by the ferry entrance'
  const accessLevels = ['Off', 'Read', 'Read & write']

  Object.assign(P.screens, {
    revision: 'Version',
    'ai-review': 'AI edit review',
    'ai-access': 'AI access',
    'settings-sync': 'Devices & sync',
    'settings-privacy': 'Privacy',
    'settings-updates': 'Updates',
    'image-viewer': 'Image viewer',
    states: 'Empty, loading and error states',
    tablet: 'Tablet · Library, note and Details'
  })

  const page = (title, panels, key, footer = '') => [
    bar(title) + `<div class="scroll" data-scroll="${key}">${panels}</div>` + footer
  ]
  const inset = (body, cls = '') => `<div class="system-inset ${cls}">${body}</div>`
  const secondary = (text) => `<p class="secondary">${e(text)}</p>`
  const staticRow = (name, title, detail) =>
    `<div class="static-row">${icon(name)}<span class="row-copy"><span class="row-label">${e(title)}</span><span class="secondary">${e(detail)}</span></span></div>`
  const meta = (label, detail) =>
    `<div class="info-row"><dt class="secondary">${e(label)}</dt><dd>${e(detail)}</dd></div>`
  const actions = (content) => `<footer class="system-actions">${content}</footer>`

  function prefs(s) {
    return (s.systemPrefs ??= {
      background: P.prefs.background,
      webImages: P.prefs.webImages,
      autoUpdate: P.prefs.autoUpdate,
      mobileUpdate: P.prefs.mobileUpdate,
      channel: P.prefs.channel
    })
  }
  function toggle(key, label, on, detail = '', disabled = false) {
    return P.toggle(key, label, on, detail)
      .replace('data-act="toggle"', 'data-act="system-toggle"')
      .replace('role="switch"', disabled ? 'role="switch" disabled' : 'role="switch"')
  }

  function versions(s, n) {
    return (
      s.revisions[n.id] ??
      (n.id === 'trip'
        ? versionSeed
        : [['Saved', n.time, n.writer, P.devices[n.writer]?.[1] || 'Unknown device', n.body]])
    )
  }
  function version(s) {
    const n = P.note(s)
    return s.systemVersion ?? versions(s, n)[0]
  }

  // A change in these fixtures is a contiguous run of words. Keep the nearest
  // shared context in view and leave the full snapshot available separately.
  function diff(before, after) {
    const words = (text) => text.match(/\S+\s*|\s+/g) || []
    const a = words(before),
      b = words(after)
    let start = 0,
      end = 0
    while (start < Math.min(a.length, b.length) && a[start] === b[start]) start++
    if (start === a.length && start === b.length) return secondary('No text changes.')
    while (end < Math.min(a.length, b.length) - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++
    const left = a.slice(0, start).join('').split('\n').at(-1)
    const right = end
      ? a
          .slice(a.length - end)
          .join('')
          .split('\n')[0]
          .trimEnd()
      : ''
    const line = (list, label, tag, change) => {
      const changed = list.slice(start, list.length - end).join('')
      return `<div class="system-diff-line"><h3>${label}${changed.trim() ? ' · ' + change : ''}</h3><p>${e(left)}${changed ? `<${tag}>${e(changed.trimEnd())}</${tag}>${e(changed.slice(changed.trimEnd().length))}` : ''}${e(right)}</p></div>`
    }
    return `<div class="system-diff">${line(a, 'Before', 'del', 'Removed')}${line(b, 'After', 'ins', 'Added')}</div>`
  }

  function revision(s) {
    const n = P.note(s),
      [label, time, person, device, body] = version(s)
    const confirm = s.systemConfirm
      ? inset(
          '<h3>Restore this version?</h3>' +
            secondary('A snapshot of the current text is kept in history before this version is restored.'),
          'system-confirm'
        )
      : ''
    return page(
      'Version',
      inset(
        `<h1>${e(P.title(n))}</h1><div class="row-copy"><strong>${e(label)} · ${e(time)}</strong><span class="secondary system-inline">${dot(person)}${e(person)} · ${e(device)}</span></div>`
      ) +
        inset(
          '<h2>Changes to the current version</h2>' +
            diff(body, n.body) +
            txt(
              s.systemFullVersion ? 'Hide full version' : 'Show full version',
              'system-full-version',
              '',
              'text-btn system-inline-action',
              `aria-expanded="${Boolean(s.systemFullVersion)}"`
            ) +
            (s.systemFullVersion ? `<pre class="system-snapshot">${e(body)}</pre>` : '')
        ),
      'revision',
      confirm +
        actions(
          s.systemConfirm
            ? txt('Cancel', 'system-restore', 'cancel') + txt('Restore', 'system-restore', 'confirm', 'primary')
            : txt('Copy as new note', 'system-version-copy') +
                txt('Restore this version', 'system-restore', 'ask', 'primary')
        )
    )
  }

  function aiReview(s) {
    const n = P.note(s),
      before = s.systemAiBefore ?? n.body,
      proposed = before.replace(aiBefore, aiAfter),
      decision = s.systemAiDecision || (before === proposed ? 'This request is no longer available.' : '')
    const notice = inset(
      '<h3>Review on Laptop</h3>' +
        secondary(
          desktopHost
            ? 'Laptop hosts AI access for this request. Open PeerNotes there to review it.'
            : 'When Laptop hosts AI access, open PeerNotes there to allow or deny the request.'
        ),
      'system-notice'
    )
    return page(
      'AI edit review',
      inset('<h1>Allow this AI change?</h1>') +
        '<dl class="system-meta">' +
        meta('Requested by', 'Claude on Laptop') +
        meta('Space', n.space) +
        meta('Note', P.title(n)) +
        meta('Action', 'Edit note text') +
        '</dl>' +
        inset('<h2>Proposed change</h2>' + diff(before, proposed)) +
        (decision ? inset(`<p role="status">${e(decision)}</p>`, 'system-notice') : notice),
      'ai-review',
      desktopHost || decision
        ? ''
        : actions(
            txt('Deny', 'system-ai-decision', 'deny') + txt('Allow once', 'system-ai-decision', 'allow', 'primary')
          )
    )
  }

  function aiAccess(s) {
    const local = params.get('host') === 'phone'
    const access = (s.systemAiAccess ??= { Personal: 'Off', Family: 'Read & write', ask: true })
    const spaces = ['Personal', 'Family']
      .map(
        (space) =>
          `<div class="row-copy"><h3>${space}</h3>${P.segment(space + ' AI access', accessLevels, access[space], 'system-access-' + space.toLowerCase(), local ? [] : accessLevels)}</div>`
      )
      .join('')
    return page(
      'AI access',
      inset(
        `<div class="system-inline">${icon(local ? 'smartphone' : 'laptop')}<h3>${local ? 'Pixel 9 (this phone)' : 'Laptop'}</h3></div>` +
          secondary(
            local
              ? 'This phone hosts AI access.'
              : 'Laptop hosts AI access. These settings are read-only on this phone. Change them on Laptop.'
          )
      ) +
        inset('<h2>Space permissions</h2>' + spaces, 'system-access') +
        toggle('ask', 'Ask before every AI edit', access.ask, '', !local),
      'ai-access'
    )
  }

  function sync(s) {
    const enabled = prefs(s).background
    const effective = enabled
      ? params.get('background') === 'paused'
        ? 'Paused · Notifications are off'
        : 'On · Syncing can continue while the app is closed'
      : 'Off · Syncing while the app is open'
    const familyCurrent = updater(s).installed !== '0.1.0'
    return page(
      'Devices & sync',
      toggle('background', 'Keep syncing in the background', enabled, 'Keep syncing while the app is closed.') +
        staticRow('refresh-cw', 'Effective state', effective) +
        head('Your devices') +
        staticRow('smartphone', 'Pixel 9 (this phone)', 'Saved here') +
        staticRow('laptop', 'Laptop', 'Online') +
        head('Sync by space') +
        staticRow('lock-keyhole', 'Personal', 'Synced to Laptop') +
        staticRow('users-round', 'Family', familyCurrent ? 'Synced to Laptop' : 'Update required') +
        (familyCurrent
          ? ''
          : inset(
              txt('Update to keep syncing this space', 'system-required-update', '', 'text-btn system-inline-action'),
              'system-notice'
            )),
      'settings-sync'
    )
  }

  function diagnostics(s) {
    const background = !prefs(s).background ? 'Off' : params.get('background') === 'paused' ? 'Paused' : 'On'
    return [
      'PeerNotes ' + updater(s).installed,
      'Platform · Android',
      'Sync engine · Running',
      'Background sync · ' + background
    ].join('\n')
  }
  function privacy(s) {
    return page(
      'Privacy',
      toggle(
        'webImages',
        'Show images from web links',
        prefs(s).webImages,
        'Off by default: loading a web image tells its website that you opened the note.'
      ) +
        inset(
          '<h2>No analytics, no telemetry</h2>' +
            secondary('Diagnostics stay on this device and exclude note content, names and keys.')
        ) +
        row(
          'file',
          'View diagnostics',
          'system-diagnostics',
          '',
          icon('chevron-down'),
          `aria-expanded="${Boolean(s.systemDiagnostics)}"`
        ) +
        (s.systemDiagnostics ? inset(`<pre class="system-snapshot">${e(diagnostics(s))}</pre>`) : '') +
        row('file-down', 'Export diagnostics', 'system-export-diagnostics', '', P.arrow()),
      'settings-privacy'
    )
  }

  const updateStatuses = {
    checking: 'Checking…',
    'up-to-date': "You're up to date",
    ready: 'Update ready',
    unverified: 'The update could not be verified',
    failed: "Couldn't check or download the update. Try again when you're online."
  }
  function updater(s) {
    const fixture = params.get('update')
    const status = fixture === 'downloading' || Object.hasOwn(updateStatuses, fixture) ? fixture : 'available'
    return (s.systemUpdater ??= {
      status: fixture === 'never' ? 'idle' : status,
      percent: fixture === 'downloading' ? 48 : 0,
      checked: fixture === 'never' ? null : new Date('2026-12-05T09:38:00'),
      installed: '0.1.0'
    })
  }
  const candidate = (s) => (prefs(s).channel === 'Stable' ? '0.1.1' : '0.2.0-beta.1')
  function updates(s) {
    const u = updater(s),
      p = prefs(s),
      busy = ['checking', 'downloading'].includes(u.status)
    const installed = inset(
      `<div class="system-inline system-pair"><span>Installed version</span><strong>${u.installed}</strong></div>`
    )
    if (params.get('update') === 'store')
      return page('Updates', installed + inset(secondary('Updates are managed by your app store.')), 'settings-updates')
    const radios = ['Stable', 'Beta']
      .map((v) =>
        button(
          'system-update-channel',
          v,
          `<span class="system-radio-mark" aria-hidden="true"></span>${v}`,
          p.channel === v ? 'picked' : '',
          v,
          `role="radio" aria-checked="${p.channel === v}" ${busy ? 'disabled' : ''}`
        )
      )
      .join('')
    const status =
      u.status === 'downloading'
        ? `Downloading… ${u.percent}%`
        : u.status === 'available'
          ? `Version ${candidate(s)} is available. Connect to Wi-Fi or allow mobile data to download.`
          : updateStatuses[u.status] || ''
    const task =
      u.status === 'ready'
        ? button('system-update-install', 'Install update', 'Install', 'primary')
        : ['available', 'failed', 'unverified'].includes(u.status)
          ? button('system-update-download', 'Download update', 'Download', 'primary')
          : ''
    const installPermission = u.askPermission
      ? inset(
          '<h3>Allow PeerNotes to install updates</h3>' +
            secondary('Allow PeerNotes on the next screen, then return and tap Install again.') +
            '<div class="dialog-actions">' +
            txt('Cancel', 'system-update-permission', 'cancel') +
            txt('Open settings', 'system-update-permission', 'allow', 'primary') +
            '</div>',
          'system-notice'
        )
      : ''
    return page(
      'Updates',
      installed +
        inset(
          `<h3>Channel</h3><div class="segment system-radios" role="radiogroup" aria-label="Channel">${radios}</div>` +
            secondary('Beta gets new versions earlier, with less testing.')
        ) +
        toggle('autoUpdate', 'Check for updates automatically', p.autoUpdate) +
        toggle('mobileUpdate', 'Download over mobile data', p.mobileUpdate) +
        inset(
          `<p class="secondary" role="status">${e(status)}</p>` +
            (u.status === 'downloading'
              ? `<div class="system-progress" role="progressbar" aria-label="Download update" aria-valuenow="${u.percent}"><span style="width:${u.percent}%"></span></div>`
              : '') +
            `<p class="small">Last checked: ${e(u.checked ? u.checked.toLocaleString('en-US') : 'Never')}</p>`
        ) +
        installPermission,
      'settings-updates',
      actions(
        txt(
          'Check for updates',
          'system-update-check',
          '',
          task || busy ? 'text-btn' : 'primary',
          busy ? 'disabled' : ''
        ) + task
      )
    )
  }

  function imageViewer(s) {
    const src = s.systemImage || 'lisbon.jpg'
    const caption =
      P.blocks(P.note(s).body).find((block) => block.kind === 'photo' && block.src === src)?.text ||
      (src === 'lisbon.jpg' ? photoCaption : 'Attachment')
    const controls = [
      ['share-2', 'Share'],
      ['download', 'Save'],
      ['copy', 'Copy']
    ]
      .map(([name, label]) =>
        button('system-image-action', label, icon(name) + `<span>${label}</span>`, 'reading-action', label)
      )
      .join('')
    return [
      bar('Image', '', ib('x', 'Close image viewer', 'back')) +
        `<figure class="system-image"><img src="${e(src)}" alt="${e(caption)}"><figcaption>${e(caption)}</figcaption></figure>` +
        `<nav class="reading-nav" aria-label="Image actions">${controls}</nav>`
    ]
  }

  const skeletons = () =>
    `<div class="system-skeletons" role="status"><span class="sr-only">Loading notes</span>${Array.from(
      { length: 2 },
      () => '<div class="system-skeleton" aria-hidden="true"><span></span><span></span></div>'
    ).join('')}</div>`
  function states(s) {
    const retry = s.systemRetry
    return page(
      'States',
      head('Notes') +
        inset('<h2>No notes yet</h2>' + txt('New note', 'system-new-note', '', 'primary'), 'system-empty') +
        '<section aria-label="Loading notes">' +
        skeletons() +
        '</section>' +
        `<aside class="system-notice system-banner ${retry ? '' : 'system-error'}">${icon(retry ? 'refresh-cw' : 'circle-alert')}<div class="row-copy" role="status"><strong>${retry === 'synced' ? 'Synced to Laptop' : retry === 'syncing' ? 'Syncing…' : 'Offline'}</strong><span class="secondary">${retry === 'synced' ? 'Your notes are up to date.' : 'Changes are saved on this device.'}</span></div>${retry ? '' : txt('Retry', 'system-sync-retry')}</aside>`,
      'states',
      s.systemUndo
        ? ''
        : '<div class="toast"><span>“Saturday market” deleted</span>' + txt('Undo', 'system-undo') + '</div>'
    )
  }

  function markup(html) {
    const template = document.createElement('template')
    template.innerHTML = html
    return template.content
  }
  const rewire = (root, from, to) =>
    root.querySelectorAll(`[data-act="${from}"]`).forEach((el) => {
      el.dataset.act = to
    })
  function tablet(s) {
    const left = markup(P.drawer(s)).querySelector('.drawer')
    left.removeAttribute('role')
    left.removeAttribute('aria-modal')
    left.querySelector('.drawer-head button').remove()
    for (const action of ['space', 'folder', 'all-notes']) rewire(left, action, 'system-tablet-' + action)
    const folder = left.querySelector(`[data-act="system-tablet-folder"][data-value="${CSS.escape(s.folder)}"]`)
    folder?.setAttribute('aria-current', 'true')
    folder?.parentElement.classList.add('tree-picked')
    const notes = P.notesIn(s, s.folder || null)
    left
      .querySelector('[data-act="name-form"]')
      .before(
        markup(
          head('Notes') +
            (notes.length
              ? notes
                  .map((n) =>
                    row(
                      'file',
                      P.title(n),
                      'system-tablet-note',
                      n.id,
                      n.id === s.noteId ? icon('check') : '',
                      n.id === s.noteId ? 'aria-current="true"' : ''
                    )
                  )
                  .join('')
              : '<p class="empty">No notes yet</p>')
        )
      )

    const center = markup(P.editor(s, true))
    rewire(center, 'photo-view', 'system-image')
    rewire(center, 'library', 'system-tablet-focus')
    rewire(center, 'details', 'system-tablet-focus')
    center.querySelector('[aria-label="Library"]')?.setAttribute('data-value', 'library')
    center.querySelector('[aria-label="Details"]')?.setAttribute('data-value', 'details')

    const details = markup(P.details({ ...s, screen: 'details-' + (s.systemTabletTab || 'outline') }))
    rewire(details, 'detail-tab', 'system-tablet-tab')
    rewire(details, 'jump', 'system-tablet-jump')
    rewire(details, 'photo-view', 'system-image')
    details.querySelectorAll('[data-act="revision"]').forEach((entry) => {
      const ai = versions(s, P.note(s))[Number(entry.dataset.value)][0] === 'AI edit'
      entry.dataset.act = ai ? 'system-open' : 'system-revision'
      if (ai) entry.dataset.value = 'ai-review'
    })
    const detailContents = ['.detail-tabs', '.sheet-content']
      .map((selector) => details.querySelector(selector).outerHTML)
      .join('')
    const container = document.createElement('div')
    container.className = 'system-tablet-note'
    container.append(center)
    return [
      `<div class="system-tablet">${left.outerHTML}${container.outerHTML}<aside class="system-tablet-details" aria-label="Details"><header class="drawer-head"><h2>Details</h2></header>${detailContents}</aside></div>`
    ]
  }

  Object.assign(P.extra, {
    revision,
    'ai-review': aiReview,
    'ai-access': aiAccess,
    'settings-sync': sync,
    'settings-privacy': privacy,
    'settings-updates': updates,
    'image-viewer': imageViewer,
    states,
    tablet
  })

  function saveFile(url, filename) {
    const link = document.createElement('a')
    link.href = url
    link.download = filename
    link.click()
  }
  function checkUpdate(s) {
    const u = updater(s)
    if (['checking', 'downloading'].includes(u.status)) return
    Object.assign(u, { status: 'checking', askPermission: false })
    P.draw(s)
    setTimeout(() => {
      u.checked = new Date()
      u.status = u.installed === candidate(s) || u.installed === '0.2.0-beta.1' ? 'up-to-date' : 'available'
      if (s.screen === 'settings-updates') P.draw(s)
    }, 900)
  }
  function downloadUpdate(s) {
    const u = updater(s)
    if (params.get('network') === 'mobile' && !prefs(s).mobileUpdate) {
      u.status = 'available'
      P.draw(s)
      P.say('Connect to Wi-Fi or allow mobile data to download.')
      return
    }
    Object.assign(u, { status: 'downloading', percent: 0 })
    P.draw(s)
    const timer = setInterval(() => {
      u.percent = Math.min(100, u.percent + 12)
      if (u.percent === 100) {
        clearInterval(timer)
        u.status = 'ready'
      }
      if (s.screen === 'settings-updates') P.draw(s)
    }, 400)
  }
  function installUpdate(s) {
    const u = updater(s)
    if (u.status !== 'ready') return
    if (!u.installPermission) u.askPermission = true
    else {
      u.installed = candidate(s)
      u.status = 'up-to-date'
    }
    P.draw(s)
  }
  async function imageAction(s, value, phone) {
    const image = phone.querySelector('.system-image img')
    const filename = (s.systemImage || 'lisbon.jpg') === 'lisbon.jpg' ? 'lisbon.jpg' : 'attachment'
    if (value === 'Save') {
      saveFile(image.src, filename)
      return
    }
    try {
      if (value === 'Share') {
        const response = await fetch(image.src)
        const data = await response.blob()
        const share = { files: [new File([data], filename, { type: data.type })] }
        if (!navigator.canShare?.(share)) throw Error()
        await navigator.share(share)
      } else {
        await image.decode()
        const canvas = document.createElement('canvas')
        canvas.width = image.naturalWidth
        canvas.height = image.naturalHeight
        canvas.getContext('2d').drawImage(image, 0, 0)
        const png = new Promise((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(Error()))))
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })])
        P.toast(s, 'Image copied')
      }
    } catch (err) {
      if (err.name !== 'AbortError' && s.screen === 'image-viewer')
        P.toast(s, value === 'Share' ? 'Image sharing is unavailable in this browser' : 'Image could not be copied')
    }
  }

  function openVersion(s, index) {
    s.systemVersion = versions(s, P.note(s))[Number(index)]
    s.systemFullVersion = false
    s.systemConfirm = false
    P.go(s, 'revision')
  }
  function setTabletFolder(s, folder) {
    s.folder = folder
    const notes = P.notesIn(s, folder || null)
    if (notes.length && !notes.some((n) => n.id === s.noteId)) s.noteId = notes[0].id
    P.draw(s)
  }

  Object.assign(P.extraActions, {
    'system-open': (s, value) => {
      if (value === 'ai-review') {
        s.systemAiDecision = null
        s.systemAiBefore = P.note(s).body
      }
      if (Object.hasOwn(P.extra, value)) P.go(s, value)
    },
    'system-revision': openVersion,
    'system-full-version': (s) => {
      s.systemFullVersion = !s.systemFullVersion
      P.draw(s)
    },
    'system-restore': (s, value) => {
      s.systemConfirm = value === 'ask'
      if (value !== 'confirm') {
        P.draw(s)
        return
      }
      const n = P.note(s),
        restored = version(s)[4],
        previous = versions(s, n)
      s.revisions[n.id] = [
        ['Restored', 'Just now', 'You', 'This phone', restored],
        ['Before restore', 'Just now', 'You', 'This phone', n.body],
        ...previous
      ]
      P.revise(s, restored)
      if (s.stack.length) {
        P.backTo(s)
        if (s.screen === 'details-history') P.backTo(s)
      } else P.go(s, 'reading', true)
      P.toast(s, 'Version restored')
    },
    'system-version-copy': (s) => {
      const n = P.note(s)
      const copy = { ...n, id: 'copy-' + ++P.sequence, title: P.title(n) + ' copy', body: version(s)[4], pinned: false }
      P.touch(copy)
      s.notes.unshift(copy)
      P.openNote(s, copy.id)
      P.toast(s, 'Version copied to a new note')
    },
    'system-ai-decision': (s, value) => {
      if (desktopHost || s.systemAiDecision) return
      const n = P.note(s)
      s.systemAiBefore = n.body
      if (value === 'deny') s.systemAiDecision = 'AI edit denied'
      else {
        const body = n.body.replace(aiBefore, aiAfter)
        if (body === n.body) s.systemAiDecision = 'This request is no longer available.'
        else {
          const previous = versions(s, n)
          s.revisions[n.id] = [['AI edit', 'Just now', 'Jo', 'Laptop', body], ...previous]
          P.revise(s, body)
          s.systemAiDecision = 'AI edit applied'
        }
      }
      P.draw(s)
    },
    'system-access-personal': (s, value) => {
      if (params.get('host') !== 'phone') return
      s.systemAiAccess.Personal = value
      P.draw(s)
    },
    'system-access-family': (s, value) => {
      if (params.get('host') !== 'phone') return
      s.systemAiAccess.Family = value
      P.draw(s)
    },
    'system-toggle': (s, key) => {
      const p = key === 'ask' ? s.systemAiAccess : prefs(s)
      p[key] = !p[key]
      P.draw(s)
    },
    'system-diagnostics': (s) => {
      s.systemDiagnostics = !s.systemDiagnostics
      P.draw(s)
    },
    'system-export-diagnostics': (s) => {
      const url = URL.createObjectURL(new Blob([diagnostics(s) + '\n'], { type: 'text/plain' }))
      saveFile(url, 'peernotes-diagnostics.txt')
      setTimeout(() => URL.revokeObjectURL(url), 3000)
    },
    'system-update-channel': (s, value) => {
      const p = prefs(s)
      if (p.channel === value) return
      p.channel = value
      Object.assign(updater(s), { status: 'idle', askPermission: false })
      P.draw(s)
    },
    'system-update-check': checkUpdate,
    'system-update-download': downloadUpdate,
    'system-update-install': installUpdate,
    'system-update-permission': (s, value) => {
      const u = updater(s)
      u.askPermission = false
      if (value === 'allow') u.installPermission = true
      P.draw(s)
    },
    'system-required-update': (s) => {
      P.go(s, 'settings-updates')
      if (updater(s).status === 'ready') installUpdate(s)
      else checkUpdate(s)
    },
    'system-image': (s, value) => {
      if (value !== 'lisbon.jpg' && !s.files?.includes(value)) return
      s.systemImage = value
      P.go(s, 'image-viewer')
    },
    'system-image-action': imageAction,
    'system-new-note': (s) => {
      s.space = 'Personal'
      s.folder = 'Notes'
      P.handle(s, 'new')
    },
    'system-sync-retry': (s) => {
      s.systemRetry = 'syncing'
      P.draw(s)
      setTimeout(() => {
        s.systemRetry = 'synced'
        if (s.screen === 'states') P.draw(s)
      }, 900)
    },
    'system-undo': (s) => {
      s.systemUndo = true
      P.draw(s)
      P.say('Deletion undone')
    },
    'system-tablet-space': (s, value) => {
      s.space = value
      s.drill = ''
      setTabletFolder(s, '')
    },
    'system-tablet-all-notes': (s) => setTabletFolder(s, ''),
    'system-tablet-folder': setTabletFolder,
    'system-tablet-note': (s, value) => {
      s.noteId = value
      P.draw(s)
    },
    'system-tablet-tab': (s, value) => {
      s.systemTabletTab = value
      P.draw(s)
    },
    'system-tablet-jump': (s, value) => {
      s.jump = Number(value)
      P.after(s)
    },
    'system-tablet-focus': (s, value, phone) => {
      const selector = value === 'library' ? '.drawer button' : '.detail-tabs .current'
      phone.querySelector(selector)?.focus()
    }
  })
})()
