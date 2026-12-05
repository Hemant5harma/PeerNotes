/* global document, location */
;(() => {
  // Local Lucide nodes used only by these frames.
  Object.assign(globalThis.PNIcons, {
    monitor: [
      ['rect', { width: '20', height: '14', x: '2', y: '3', rx: '2' }],
      ['line', { x1: '8', x2: '16', y1: '21', y2: '21' }],
      ['line', { x1: '12', x2: '12', y1: '17', y2: '21' }]
    ],
    'log-out': [
      ['path', { d: 'm16 17 5-5-5-5' }],
      ['path', { d: 'M21 12H9' }],
      ['path', { d: 'M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4' }]
    ]
  })
  const P = globalThis.PN
  const { e, icon, button, ib, txt, arrow, row, bar, head } = P
  const params = new URLSearchParams(location.search)
  const initialScreen = params.get('screen')
  const initialState = params.get('account-state')
  const family = 'Family'
  // Public fixture for the prototype; never used by the app.
  const phrase =
    'people soldier know blouse neck decline there neglect neck certain swift firm zebra other muscle green crisp flight mail slice chest topple hurdle nominee'.split(
      ' '
    )
  const roleCopy = {
    Admin: 'Invite people, change roles, remove people.',
    Editor: 'Edit notes and folders.',
    Viewer: 'Read only.'
  }
  const deviceFixtures = [
    { id: 'pixel', name: 'Pixel 9', icon: 'smartphone', seen: 'This device', version: '0.1.0', current: true },
    { id: 'laptop', name: 'Laptop', icon: 'laptop', seen: 'Online now', version: '0.1.0' },
    { id: 'studio', name: 'Studio PC', icon: 'monitor', seen: 'Last seen 2 days ago', version: '0.0.9', update: true }
  ]
  const peopleFixtures = [
    { id: 'you', name: 'Alex (You)', role: 'Owner', devices: 3 },
    { id: 'mira', name: 'Mira', role: 'Admin', devices: 2 },
    { id: 'jo', name: 'Jo', role: 'Editor', devices: 1 },
    { id: 'sam', name: 'Sam', role: 'Viewer', devices: 1 }
  ]
  // Static level-H matrices for the sample peernotes://link payloads.
  const qrData = {
    48267135: [
      '11111110101001110100101111111',
      '10000010100100111101101000001',
      '10111010100011101001101011101',
      '10111010001101110110001011101',
      '10111010000110100011001011101',
      '10000010101011110010001000001',
      '11111110101010101010101111111',
      '00000000110010001101000000000',
      '00111010110100011011011100111',
      '01011000110110000011001010111',
      '10000111110010100001001101000',
      '10010101101110110011001011010',
      '10010011010000010100100000110',
      '01010001110110111101001111011',
      '00111010010011101010101001000',
      '01101000100010001001000101010',
      '00110011101010101100010000101',
      '11100001101101011011100111101',
      '10111111101101101011100100100',
      '10000000100101011110010101001',
      '10010111010110101000111110110',
      '00000000111010100011100011011',
      '11111110011110000111101011000',
      '10000010000011101001100011001',
      '10111010110001110000111111101',
      '10111010100010100101000000100',
      '10111010111010010101011111110',
      '10000010000100011110110000010',
      '11111110000101110010010011100'
    ],
    62941837: [
      '11111110001100100001101111111',
      '10000010110000100111001000001',
      '10111010101010011101101011101',
      '10111010111111100101001011101',
      '10111010101010001110101011101',
      '10000010100001100100001000001',
      '11111110101010101010101111111',
      '00000000001001111101000000000',
      '00100111111000011110110111110',
      '10111001000010101001111000101',
      '11101011111111010101000000101',
      '00010100011110110000111001000',
      '11111111111101101001001101011',
      '01001001100101101111011101001',
      '10010011111111000101000100101',
      '10111100110000011001010111000',
      '11001110001100000111011101000',
      '00010001111111110011110101111',
      '11010011000100011111101001001',
      '00100000010101010101000111011',
      '11011010111011010101111111011',
      '00000000101000110001100011001',
      '11111110101010101110101010101',
      '10000010110000111101100011011',
      '10111010011110010011111110000',
      '10111010010000110101010010110',
      '10111010110011110000110010011',
      '10000010010100001100100010000',
      '11111110001000001111111110001'
    ],
    87162045: [
      '11111110001100101001101111111',
      '10000010010011000101001000001',
      '10111010101000100000001011101',
      '10111010110001011111101011101',
      '10111010000011000111101011101',
      '10000010001110101000001000001',
      '11111110101010101010101111111',
      '00000000001011011110100000000',
      '00011011010111010010100001100',
      '00000001001100110010110010000',
      '10100011110010001101001001100',
      '10011001010100110111110111001',
      '11111110111001101001001101011',
      '00100000010110001000111110101',
      '01110111011010100101100000001',
      '11011000011010110001111101101',
      '10011011000100000100110100001',
      '10101001110001111111111011110',
      '11100010000110010111001001001',
      '11100001110110110110100100111',
      '11011111011011100001111111111',
      '00000000100011011111100011100',
      '11111110101010000001101011100',
      '10000010011111110011100011010',
      '10111010100111010011111110000',
      '10111010110011100110110001010',
      '10111010010001011100010110111',
      '10000010011110110110001000101',
      '11111110000101010110110111000'
    ]
  }
  // The checked-in PeerNotes tile, embedded for offline viewing.
  const qrBrand =
    'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAxMDI0IDEwMjQiIHdpZHRoPSIxMDI0IiBoZWlnaHQ9IjEwMjQiPgogIDxyZWN0IHdpZHRoPSIxMDI0IiBoZWlnaHQ9IjEwMjQiIHJ4PSIyMjQiIGZpbGw9IiMxNTE5MUYiLz4KICA8ZyB0cmFuc2Zvcm09InRyYW5zbGF0ZSg1MTIgNTEyKSBzY2FsZSgxLjE1KSB0cmFuc2xhdGUoLTUxMiAtNTEyKSI+CiAgPHJlY3QgeD0iMjk2IiB5PSIyODkiIHdpZHRoPSI2NCIgaGVpZ2h0PSI0ODQiIHJ4PSIzMiIgZmlsbD0iIzQ1QzRCQiIvPgogIDxjaXJjbGUgY3g9IjUyMyIgY3k9IjQ1NSIgcj0iMTUwIiBmaWxsPSJub25lIiBzdHJva2U9IiM0NUM0QkIiIHN0cm9rZS13aWR0aD0iNDQiLz4KICA8Y2lyY2xlIGN4PSI1MjMiIGN5PSIzMDUiIHI9IjU0IiBmaWxsPSIjNDVDNEJCIi8+CiAgPGNpcmNsZSBjeD0iNjczIiBjeT0iNDU1IiByPSI1NCIgZmlsbD0iIzg1OTFGRiIvPgogIDxjaXJjbGUgY3g9IjUyMyIgY3k9IjYwNSIgcj0iNTQiIGZpbGw9IiNEOTk4MkIiLz4KICA8L2c+Cjwvc3ZnPgo='
  const pairCode = '62941837'
  const spaceCode = '48267135'
  const darkQr = P.themeVars('default', 'dark', 'teal')['--paper']
  const lightQr = P.themeVars('clay', 'light', 'teal')['--on-accent']
  const qrColors = `--account-qr-dark:${darkQr};--account-qr-light:${lightQr}`
  const formatCode = (code) => code.replace(/^(\d{4})(?=\d)/, '$1 ')
  const normalize = (value) => value.trim().toLowerCase()
  const digits = (value) => value.replace(/\D/g, '')

  Object.assign(P.screens, {
    onboarding: 'First run',
    'phrase-show': 'Recovery phrase · Save',
    'phrase-verify': 'Recovery phrase · Check',
    'link-device': 'Add a device',
    'scan-qr': 'Scan QR code',
    'link-approve': 'Device link approval',
    devices: 'Account & devices',
    profile: 'Profile',
    people: 'Share & members',
    invite: 'Invite someone',
    'join-space': 'Join a space',
    logout: 'Log out of this device'
  })

  function account(s) {
    if (s.account) return s.account
    const sample = s.screen === initialScreen ? initialState : ''
    const devices = deviceFixtures.filter((d) => sample !== 'last-device' || d.current).map((d) => ({ ...d }))
    const people = peopleFixtures.map((p) => ({ ...p }))
    if (sample === 'non-owner') {
      people[0].role = 'Admin'
      people[1].role = 'Owner'
    }
    return (s.account = {
      devices,
      people,
      name: sample === 'no-name' ? '' : 'Alex',
      recoverySaved: sample === 'saved',
      background: true,
      onboarding: 'welcome',
      phrase: sample === 'no-lock' ? 'no-lock' : sample === 'locked' ? 'locked' : 'words',
      challenge: [3, 11, 20],
      camera: sample === 'denied' || sample === 'blocked' ? sample : 'ready',
      scanMode: 'device',
      linkExpires: 0,
      linkOutcome: '',
      role: 'Editor',
      invites: [{ id: 1, code: '87162045', role: 'Viewer', expiry: 'today, 6:30 pm' }],
      nextInvite: 2,
      joinStep:
        sample === 'waiting'
          ? 'waiting'
          : sample === 'entry' || (s.screen === initialScreen && params.has('code'))
            ? 'entry'
            : 'preview',
      joinCode:
        s.screen === initialScreen && params.has('code')
          ? formatCode(digits(params.get('code')).slice(0, 8))
          : formatCode(spaceCode),
      requestPending: true,
      overlay: sample === 'delete' ? 'delete' : sample === 'role' ? 'role' : sample === 'typed' ? 'logout-auth' : '',
      target: 'jo',
      feedback: ''
    })
  }

  const paragraph = (message) => `<p class="secondary">${e(message)}</p>`
  const intro = (title, message) =>
    `<div class="account-intro"><h1>${e(title)}</h1>${message ? paragraph(message) : ''}</div>`
  const stack = (body, cls = '') => `<div class="account-stack ${cls}">${body}</div>`
  const scroll = (s, body, cls = 'account-form') =>
    `<div class="scroll ${cls}" data-scroll="account-${s.screen}">${body}</div>`
  const back = () => ib('arrow-left', 'Back', 'account-back')
  const page = (s, title, body, cls, end) => bar(title, end, back()) + scroll(s, body, cls)
  const primary = (label, action, value = '', extra = '') => txt(label, action, value, 'primary', extra)
  const danger = (label, action, value = '', extra = '') => txt(label, action, value, 'text-btn danger', extra)
  const split = (body) => `<div class="account-split">${body}</div>`
  const notice = (ic, message, alert = false) =>
    `<div class="account-notice" ${alert ? 'role="alert"' : ''}>${icon(ic)}${paragraph(message)}</div>`
  const input = (label, key, value = '', attrs = '', invalid = false) =>
    `<label class="account-field"><span class="secondary">${e(label)}</span><span class="field"><input name="${key}" value="${e(value)}" autocomplete="off" ${invalid ? 'aria-invalid="true"' : ''} ${attrs}></span></label>`
  const form = (action, body, gate = '') =>
    `<form class="account-stack" data-account-form="${action}" data-account-gate="${gate}">${body}</form>`
  const disabled = 'disabled data-account-enable'
  const nameAttrs = 'maxlength="60"'
  const codeAttrs = 'inputmode="numeric" maxlength="9" placeholder="1234 5678" data-account-code'
  const wordAttrs = 'autocapitalize="none" spellcheck="false"'
  const details = (ic, title, subtitle, end = '', meta = '') =>
    `<div class="static-row ${end ? 'account-entry' : ''}">${icon(ic)}<span class="row-copy"><span class="row-label">${e(title)}</span>${subtitle ? `<span class="secondary">${e(subtitle)}</span>` : ''}${meta}</span>${end}</div>`

  function sheet(title, body) {
    return P.sheet(title, `<div class="scroll">${body}</div>`, 'utility-sheet').replaceAll(
      'data-act="back"',
      'data-act="account-close"'
    )
  }

  function dialog(title, body, dismissal = 'account-close') {
    return `<div class="layer account-dialog-layer">${button(dismissal, 'Dismiss ' + title, '', 'scrim', '', 'tabindex="-1"')}<section class="account-dialog account-stack" role="dialog" aria-modal="true" aria-label="${e(title)}"><h2>${e(title)}</h2>${body}</section></div>`
  }

  function onboarding(s) {
    const a = account(s)
    const step = a.onboarding
    if (step === 'welcome')
      return [
        scroll(
          s,
          '<div class="account-intro"><h1>PeerNotes</h1><h2>Notes that stay yours</h2><p class="secondary">Your notes sync directly, end-to-end encrypted.</p></div>' +
            stack(
              primary('Start fresh', 'account-step', 'create') +
                txt('I already use PeerNotes', 'account-step', 'existing')
            ),
          'account-form account-welcome'
        )
      ]
    if (step === 'existing')
      return [
        bar('I already use PeerNotes', '', back()) +
          scroll(
            s,
            `<div class="account-inset">${paragraph('Link this device or restore your account.')}</div>` +
              row('camera', 'Scan QR code', 'account-scan', 'device', arrow()) +
              row('keyboard', 'Enter 8-digit code', 'account-step', 'code', arrow()) +
              row('key-round', 'Enter recovery phrase', 'account-step', 'restore-phrase', arrow()) +
              row('file-down', 'Restore from recovery file', 'account-step', 'restore-file', arrow()),
            'account-list'
          )
      ]
    if (step === 'create')
      return [
        page(
          s,
          'Start fresh',
          form(
            'account-create',
            input('Your name', 'name', '', nameAttrs) +
              input('Name this device', 'device', 'My Phone', nameAttrs) +
              primary('Continue', 'account-create', '', disabled),
            'name'
          )
        )
      ]
    if (step === 'code')
      return [
        page(
          s,
          'Enter 8-digit code',
          paragraph('Use the code shown on a device you already use.') +
            form(
              'account-device-code',
              input('8-digit code', 'code', a.deviceCode || '', codeAttrs) +
                input('Name this device', 'device', a.newDevice || 'Pixel 9', nameAttrs) +
                (a.feedback ? notice('circle-alert', a.feedback, true) : '') +
                primary(
                  'Add this device',
                  'account-device-code',
                  '',
                  'data-account-enable' + (digits(a.deviceCode || '').length === 8 ? '' : ' disabled')
                ),
              'device-code'
            )
        )
      ]
    if (step === 'restore-phrase')
      return [
        page(
          s,
          'Enter recovery phrase',
          paragraph('Enter your 24 words in order. You can also paste the whole phrase into a word field.') +
            form(
              'account-restore',
              `<div class="account-word-fields">${phrase.map((_, i) => input('Word ' + (i + 1), 'word-' + i, a.restoreWords?.[i], wordAttrs + ' data-account-word', a.badRestore === i)).join('')}</div>` +
                input('Name this device', 'device', a.newDevice || 'Pixel 9', nameAttrs) +
                (a.feedback ? notice('circle-alert', a.feedback, true) : '') +
                primary(
                  'Restore',
                  'account-restore',
                  '',
                  'data-account-enable' + (a.restoreWords?.every(Boolean) ? '' : ' disabled')
                ),
              'words'
            )
        )
      ]
    if (step === 'restore-file')
      return [
        page(
          s,
          'Restore from recovery file',
          paragraph('Choose your PeerNotes recovery file and enter its password.') +
            form(
              'account-restore-file',
              `<label class="account-field"><span class="secondary">Choose file</span><span class="field"><input type="file" name="file" accept=".peernotes-recovery,application/json" aria-label="Choose file"></span></label>` +
                input('Password', 'password', '', 'type="password" disabled') +
                input('Name this device', 'device', 'Pixel 9', nameAttrs) +
                (a.feedback ? notice('circle-alert', a.feedback, true) : '') +
                primary('Restore', 'account-restore-file', '', disabled),
              'file'
            )
        )
      ]
    if (step === 'link-waiting')
      return [
        page(
          s,
          'Add this device',
          notice('smartphone', 'Looking for the device showing this code…') +
            paragraph('On your other device, check the request and tap Allow.') +
            txt('Cancel', 'account-step', 'code')
        )
      ]
    return [
      page(
        s,
        'Your account',
        notice('refresh-cw', 'Looking for your other devices…') +
          paragraph('Open PeerNotes on one of your other devices so your notes can download.') +
          (a.keepWaiting
            ? ''
            : stack(
                txt('Keep waiting', 'account-keep-waiting') +
                  txt('Start fresh on this device', 'account-step', 'welcome')
              ))
      )
    ]
  }

  function phraseShow(s) {
    const a = account(s)
    if (a.overlay === 'phrase-skip')
      return [
        page(s, 'Recovery phrase', ''),
        dialog(
          'You can save it later',
          paragraph('Open Settings to save your recovery phrase when you’re ready.') +
            split(primary('OK', 'account-finish-onboarding')),
          'account-finish-onboarding'
        )
      ]
    if (a.phrase !== 'words') {
      const unlocked = a.phrase === 'unlock'
      const title = unlocked
        ? 'Unlock your device'
        : a.phrase === 'no-lock'
          ? 'No screen lock on this device'
          : 'Before you look'
      const label = unlocked ? 'Unlock device' : a.phrase === 'no-lock' ? 'Show anyway' : 'Show my recovery phrase'
      const caption = unlocked
        ? 'Confirm your screen lock to reveal your recovery phrase.'
        : 'Anyone with these 24 words can open your account. Make sure you’re somewhere private.'
      return [
        page(
          s,
          'Recovery phrase',
          intro(title, caption) +
            notice('lock-keyhole', 'Your words stay hidden until you continue.') +
            stack(
              primary(label, 'account-phrase-gate', a.phrase === 'locked' ? 'unlock' : 'words') +
                txt('Cancel', 'account-back')
            )
        )
      ]
    }
    const words = phrase
      .map(
        (word, i) =>
          `<li aria-label="Word ${i + 1}: ${word}"><span class="small" aria-hidden="true">${String(i + 1).padStart(2, '0')}</span><span aria-hidden="true">${word}</span></li>`
      )
      .join('')
    return [
      page(
        s,
        'Recovery phrase',
        intro('Save your recovery phrase', 'Write down all 24 words in order and keep them somewhere private.') +
          notice('shield', 'Screen capture is blocked in the app. Anyone with these words can open your account.') +
          `<ol class="account-words" aria-label="24 recovery words">${words}</ol>` +
          stack(
            a.recoverySaved
              ? primary('Done', 'account-phrase-done')
              : primary("I've written it down", 'account-verify-start') +
                  txt(a.firstRun ? 'Skip for now' : 'Done', 'account-phrase-done')
          )
      )
    ]
  }

  function phraseVerify(s) {
    const a = account(s)
    return [
      page(
        s,
        'Recovery phrase',
        a.verified
          ? notice('circle-check', 'Recovery phrase saved.') + primary('Done', 'account-phrase-done')
          : intro('Check your phrase', 'Enter these three words from the copy you wrote down.') +
              form(
                'account-verify',
                a.challenge
                  .map((i) => input('Word ' + (i + 1), 'word-' + i, a.answers?.[i], wordAttrs, a.wrong?.includes(i)))
                  .join('') +
                  (a.wrong?.length ? notice('circle-alert', 'Check the highlighted words and try again.', true) : '') +
                  primary(
                    'Check phrase',
                    'account-verify',
                    '',
                    'data-account-enable' + (a.challenge.every((i) => a.answers?.[i]) ? '' : ' disabled')
                  ) +
                  txt('Show the words again', 'account-back'),
                'words'
              )
      )
    ]
  }

  function qr(code, size) {
    const modules = qrData[code]
      .map(
        (line) =>
          `<div class="account-qr-row">${[...line].map((v) => `<div class="account-qr-module${v === '1' ? ' account-qr-dark' : ''}"></div>`).join('')}</div>`
      )
      .join('')
    return `<div class="account-qr" role="img" aria-label="QR code for ${formatCode(code)}" style="--qr-size:${size}px;--qr-logo:${Math.round(size * 0.22)}px;${qrColors}">${modules}<div class="account-qr-logo"><img src="${qrBrand}" alt=""></div></div>`
  }

  function deviceLink(s) {
    const a = account(s)
    if (!a.linkExpires) {
      const expires = (a.linkExpires = Date.now() + 600_000)
      setTimeout(() => {
        if (a.linkExpires === expires && s.screen === 'link-device' && s.phone?.isConnected) P.draw(s)
      }, 600_000)
    }
    if (a.linkExpires <= Date.now())
      return [
        page(
          s,
          'Add a device',
          notice('circle-alert', 'This code has expired.') +
            stack(primary('New code', 'account-new-link') + txt('Cancel', 'account-back'))
        )
      ]
    return [
      page(
        s,
        'Add a device',
        intro(
          'Link your other device',
          'On the other device, choose I already use PeerNotes, then scan or enter this code.'
        ) +
          stack(
            qr(pairCode, 240) +
              `<div class="account-code">${formatCode(pairCode)}</div><p class="secondary" data-account-expires="${a.linkExpires}">${expiryLabel(a.linkExpires)}</p>`,
            'account-qr-group'
          ) +
          notice('lock-keyhole', 'This code works once. Keep this screen open and approve the request on this phone.') +
          split(txt('Cancel', 'account-back') + txt('Copy', 'account-copy', pairCode))
      )
    ]
  }

  function scanner(s) {
    const a = account(s)
    if (a.camera !== 'ready')
      return [
        page(
          s,
          'Scan QR code',
          intro('Camera access needed', 'Allow camera access to scan the code on your other device.') +
            stack(
              primary(a.camera === 'blocked' ? 'Open settings' : 'Allow camera', 'account-camera') +
                txt('Enter code instead', 'account-manual')
            )
        )
      ]
    return [
      bar('Scan QR code', '', back()) +
        `<div class="account-scanner"><div class="account-camera" style="${qrColors}">${button('account-scan-sample', 'Scan sample code', '', 'account-viewfinder')}<p>Point your camera at the PeerNotes QR code.</p></div>${txt('Enter the code instead', 'account-manual')}</div>`
    ]
  }

  function linkApproval(s) {
    const a = account(s)
    const home = P.home(s)
    if (a.linkOutcome)
      return [
        page(
          s,
          'Add a device',
          notice(
            a.linkOutcome === 'Allow' ? 'circle-check' : 'shield',
            a.linkOutcome === 'Allow' ? 'Device linked' : 'Device link denied'
          ) + primary('Done', 'account-back')
        )
      ]
    return [
      home,
      dialog(
        'Allow Pixel 9 to join your account?',
        details('smartphone', 'Pixel 9', 'Android · PeerNotes 0.1.0') +
          paragraph(
            'Check that this is your device. It will have access to your Personal space and the shared spaces on your account.'
          ) +
          split(txt('Deny', 'account-link-reply', 'Deny') + primary('Allow', 'account-link-reply', 'Allow')),
        'account-deny'
      )
    ]
  }

  function deviceRow(d, manage = false) {
    return details(
      d.icon,
      d.name,
      d.current ? '' : d.seen,
      manage ? ib('ellipsis-vertical', 'Manage ' + d.name, 'account-overlay', 'device:' + d.id) : '',
      (d.current ? '<span class="small account-pill">This device</span>' : '') +
        (manage
          ? `<span class="small">Version ${d.version}${d.update ? ' · <span class="danger">Update needed</span>' : ''}</span>`
          : '')
    )
  }

  function devices(s) {
    const a = account(s)
    const sync = P.toggle(
      'account-background',
      'Keep syncing in the background',
      a.background,
      'Keep syncing while the app is closed.'
    ).replace('data-act="toggle" data-value="account-background"', 'data-act="account-background" data-value=""')
    const base = page(
      s,
      'Your account & devices',
      head('Your devices', `<span class="count">${a.devices.length}</span>`) +
        a.devices.map((d) => deviceRow(d, true)).join('') +
        row('plus', 'Add a device', 'account-open', 'link-device', arrow()) +
        '<div class="separate"></div>' +
        head('Devices & sync') +
        sync +
        details(
          a.background ? 'circle-check' : 'circle-alert',
          a.background ? 'Background sync is on' : 'Background sync is off',
          a.background ? 'Ready when another device is online' : 'Open PeerNotes to sync'
        ) +
        '<div class="separate"></div>' +
        head('Account') +
        row('key-round', 'View recovery phrase', 'account-recovery', '', arrow()) +
        row('log-out', 'Log out of this device', 'account-open', 'logout', arrow()),
      'account-list'
    )
    const device = a.devices.find((d) => d.id === a.target)
    if (!device) return [base]
    const title = device.name
    if (a.overlay === 'device')
      return [
        base,
        sheet(
          title,
          row('pencil', 'Rename device', 'account-overlay', 'rename:' + device.id) +
            (device.current ? '' : row('trash-2', 'Remove device', 'account-overlay', 'remove:' + device.id))
        )
      ]
    if (a.overlay === 'rename')
      return [
        base,
        sheet(
          'Rename device',
          `<div class="dialog-body">${form(
            'account-rename',
            input('Device name', 'name', device.name, nameAttrs) +
              split(txt('Cancel', 'account-close') + primary('Save', 'account-rename', '', 'data-account-enable')),
            'name'
          )}</div>`
        )
      ]
    if (a.overlay === 'remove')
      return [
        base,
        dialog(
          'Remove ' + title + '?',
          paragraph('This device will stop syncing. Erasing happens only if it reconnects with PeerNotes running.') +
            stack(
              danger('Remove and erase', 'account-remove', 'erase') +
                txt('Remove only', 'account-remove', 'only') +
                txt('Cancel', 'account-close')
            )
        )
      ]
    return [base]
  }

  function profile(s) {
    const a = account(s)
    const base = page(
      s,
      'Profile',
      head('Your name') +
        details('circle-user-round', a.name || 'Add your name', '', txt('Change', 'account-overlay', 'profile-name')) +
        '<div class="separate"></div>' +
        head('Your devices', `<span class="count">${a.devices.length}</span>`) +
        a.devices.map((d) => deviceRow(d)).join('') +
        row('laptop', 'Account & devices', 'account-open', 'devices', arrow()) +
        '<div class="separate"></div>' +
        head('Recovery phrase') +
        details(
          'key-round',
          a.recoverySaved ? 'Saved' : 'Not saved yet',
          '',
          a.recoverySaved ? '' : txt('Save it now', 'account-recovery')
        ) +
        '<div class="separate"></div>' +
        head('Sync') +
        details(
          'lock-keyhole',
          'Personal',
          a.devices.length > 1 ? 'Synced to ' + a.devices[1].name : 'No other device online'
        ) +
        (a.leftFamily ? '' : details('users-round', family, 'No other device online')),
      'account-list'
    )
    return [
      base,
      a.overlay === 'profile-name'
        ? sheet(
            a.name ? 'Your name' : 'Add your name',
            `<div class="dialog-body">${form(
              'account-save-name',
              input('Your name', 'name', a.name, nameAttrs) +
                split(
                  txt('Cancel', 'account-close') +
                    primary('Save', 'account-save-name', '', 'data-account-enable' + (a.name ? '' : ' disabled'))
                ),
              'name'
            )}</div>`
          )
        : ''
    ]
  }

  const roles = (role, action, locked = false) =>
    `<div class="account-roles" role="group" aria-label="${action === 'account-role' ? 'Role for new invites' : 'Member role'}">${Object.entries(
      roleCopy
    )
      .map(([name, description]) =>
        button(
          action,
          name,
          icon(name === role ? 'circle-check' : 'circle') +
            `<span class="row-copy"><span class="row-label">${name}</span><span class="secondary">${description}</span></span>`,
          'action-row' + (name === role ? ' picked' : ''),
          name,
          `aria-pressed="${name === role}" ${locked ? 'disabled' : ''}`
        )
      )
      .join('')}</div>`

  function people(s) {
    const a = account(s)
    const self = a.people.find((p) => p.id === 'you')
    const owner = self.role === 'Owner'
    const canManage = owner || self.role === 'Admin'
    if (a.leftFamily)
      return [page(s, 'Share & members', notice('info', a.leftFamily) + primary('Done', 'account-back'))]
    const base = page(
      s,
      'Share & members',
      `<div class="account-inset">${intro(family)}</div>` +
        head('People in this space', `<span class="count">${a.people.length}</span>`) +
        a.people
          .map((p) => {
            const eligible = canManage && p.role !== 'Owner' && (owner || p.role !== 'Admin' || p.id === 'you')
            const name = p.id === 'you' ? (a.name || 'Alex') + ' (You)' : p.name
            return details(
              'user-round',
              name,
              p.role + ' · ' + p.devices + (p.devices === 1 ? ' device' : ' devices'),
              eligible ? ib('ellipsis-vertical', 'Change role for ' + name, 'account-overlay', 'role:' + p.id) : ''
            )
          })
          .join('') +
        (canManage
          ? row('user-round-plus', 'Invite someone', 'account-open', 'invite', arrow()) +
            '<div class="separate"></div>' +
            head('Pending join requests', `<span class="count">${Number(a.requestPending)}</span>`) +
            (a.requestPending
              ? `<div class="account-notice account-inset account-stack account-request">${details('user-round', 'Unnamed person · 7c2a', 'Requested Editor access')}${split(txt('Deny', 'account-request', 'deny') + primary('Approve', 'account-request', 'approve'))}</div>`
              : `<div class="account-inset">${paragraph('No pending requests.')}</div>`)
          : '') +
        '<div class="separate"></div>' +
        (owner
          ? row('trash-2', 'Delete space', 'account-overlay', 'delete').replace(
              'class="action-row"',
              'class="action-row danger"'
            )
          : row('log-out', 'Leave space', 'account-overlay', 'leave').replace(
              'class="action-row"',
              'class="action-row danger"'
            )),
      'account-list'
    )
    const person = a.people.find((p) => p.id === a.target)
    if (a.overlay === 'role' && person && person.role !== 'Owner')
      return [
        base,
        sheet(
          'Change role',
          `<div class="dialog-body">${paragraph(person.name)}${roles(person.role, 'account-member-role')}${
            person.id === 'you' ? '' : danger('Remove', 'account-overlay', 'remove-member:' + person.id)
          }</div>`
        )
      ]
    if (a.overlay === 'remove-member' && person && person.role !== 'Owner' && person.id !== 'you')
      return [
        base,
        dialog(
          'Remove ' + person.name + '?',
          paragraph('They’ll lose access to Family. They’ll keep the notes they already downloaded.') +
            split(txt('Cancel', 'account-close') + danger('Remove', 'account-member-remove'))
        )
      ]
    if (a.overlay === 'delete' && owner)
      return [
        base,
        dialog(
          'Delete space',
          paragraph('This deletes the space for everyone and cannot be undone. Type “Family” to confirm.') +
            form(
              'account-delete',
              input('Type the space name to confirm', 'confirm', '', wordAttrs) +
                split(txt('Cancel', 'account-close') + danger('Delete', 'account-delete', '', disabled)),
              family
            )
        )
      ]
    if (a.overlay === 'leave' && !owner)
      return [
        base,
        dialog(
          'Leave space',
          paragraph('You’ll lose access to Family on your devices. Other members can keep using the space.') +
            split(txt('Cancel', 'account-close') + danger('Leave space', 'account-leave'))
        )
      ]
    return [base]
  }

  function invite(s) {
    const a = account(s)
    const active = a.invites.find((item) => item.id === a.activeInvite)
    const canInvite = a.people.some((p) => p.id === 'you' && ['Owner', 'Admin'].includes(p.role))
    const activeInvites = a.invites.length
      ? a.invites
          .map((item) =>
            details('link', item.role, 'Expires ' + item.expiry, txt('Revoke', 'account-overlay', 'revoke:' + item.id))
          )
          .join('')
      : `<div class="account-inset">${paragraph('No active invites.')}</div>`
    const shareActions = active
      ? `<div class="account-inset account-stack">
      ${notice('lock-keyhole', 'This invite works once and expires after 24 hours. Share it privately and approve the request when it arrives.')}
      ${stack(primary('Share link', 'account-share', active.code) + split(txt('Show QR', 'account-overlay', 'invite-qr') + txt('Copy code', 'account-copy', active.code)))}
      </div>`
      : `<div class="account-inset account-stack">${paragraph('Single-use · Expires after 24 hours')}${primary('Create code', 'account-invite-create')}</div>`
    const base = page(
      s,
      'Invite someone',
      `<div class="account-inset">${intro(family, 'Choose what the person can do in this space.')}</div>` +
        (canInvite
          ? head('Role for new invites') +
            roles(a.role, 'account-role', Boolean(active)) +
            shareActions +
            '<div class="separate"></div>' +
            head('Active invites (' + a.invites.length + ')') +
            activeInvites
          : notice('info', 'An owner or admin can invite people.')),
      'account-list'
    )
    if (a.overlay === 'invite-qr' && active)
      return [
        base,
        dialog(
          'Invite to Family',
          stack(
            qr(active.code, 220) +
              `<div class="account-code">${formatCode(active.code)}</div>` +
              paragraph(active.role + ' · Single-use'),
            'account-qr-group'
          ) + primary('Done', 'account-close')
        )
      ]
    if (a.overlay === 'revoke')
      return [
        base,
        dialog(
          'Revoke invite?',
          paragraph('Anyone with this link or code will lose the ability to use it.') +
            split(txt('Cancel', 'account-close') + danger('Revoke', 'account-invite-revoke', a.target))
        )
      ]
    return [base]
  }

  function joinSpace(s) {
    const a = account(s)
    const body =
      a.joinStep === 'waiting'
        ? intro(
            'Waiting for approval…',
            'Your request to join Family was sent. Mira or another admin can approve it.'
          ) + txt('Cancel', 'account-join-cancel')
        : a.joinStep === 'preview'
          ? intro(family, 'Invited by Mira') +
            notice('users-round', 'Editor · Edit notes and folders.') +
            stack(
              primary('Request to join', 'account-join-request') + txt('Use a different code', 'account-join-entry')
            )
          : paragraph('Enter the invite link or 8-digit code someone shared with you.') +
            form(
              'account-join-preview',
              input(
                'Link or 8-digit code',
                'code',
                a.joinCode,
                'autocapitalize="none" spellcheck="false" placeholder="1234 5678"'
              ) +
                (a.feedback ? notice('circle-alert', a.feedback, true) : '') +
                primary(
                  'Join space',
                  'account-join-preview',
                  '',
                  'data-account-enable' + (parseInvite(a.joinCode) ? '' : ' disabled')
                ) +
                txt('Scan QR code', 'account-scan', 'space'),
              'invite-code'
            )
    return [page(s, 'Join a space', body)]
  }

  function logout(s) {
    const a = account(s)
    const last = a.devices.length === 1
    const explanation = 'Logging out erases the notes, spaces, and account key stored on this phone.'
    const base = page(
      s,
      'Log out of this device',
      (last ? intro('Log out of your only device', explanation) : paragraph(explanation)) +
        (last
          ? notice(
              'circle-alert',
              a.recoverySaved
                ? 'Recovery phrase saved. If this is the only copy of your notes, erasing this phone deletes them permanently.'
                : 'Recovery phrase not saved. If you erase your only device, you can lose access to your account and notes.'
            )
          : notice(
              'smartphone',
              'Notes that have synced to your other devices will stay there. Unsynced changes on this phone will be erased.'
            )) +
        (last
          ? form(
              'account-logout-confirm',
              input('Type “erase” to confirm', 'confirm', '', wordAttrs) +
                split(txt('Cancel', 'account-back') + danger('Erase', 'account-logout-confirm', '', disabled)),
              'erase'
            )
          : split(txt('Cancel', 'account-back') + danger('Log out and erase', 'account-overlay', 'logout-auth')))
    )
    if (a.overlay === 'logout-auth')
      return [
        base,
        dialog(
          'Unlock your device',
          paragraph('Confirm your screen lock to remove this phone’s account key and erase its PeerNotes data.') +
            split(txt('Cancel', 'account-close') + danger('Erase', 'account-logout-erase'))
        )
      ]
    return [base]
  }

  const formValues = (phone, action) => new FormData(phone.querySelector(`[data-account-form="${action}"]`))
  const parseInvite = (value) => {
    const match = /^(?:peernotes:\/\/link\?c=(\d{8})|(\d{4})\s?(\d{4}))$/.exec(value.trim())
    return match ? match[1] || match[2] + match[3] : ''
  }
  const expiryLabel = (expires) => {
    const seconds = Math.max(0, Math.ceil((expires - Date.now()) / 1000))
    return 'Expires in ' + Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0')
  }
  function clearOverlay(s) {
    const a = account(s)
    a.overlay = ''
    P.draw(s)
  }
  function changeStep(s, step) {
    const a = account(s)
    a.onboarding = step
    a.feedback = ''
    s.scrolls['account-onboarding'] = 0
    const old = s.phone?.querySelector('[data-scroll="account-onboarding"]')
    if (old) old.scrollTop = 0
    P.draw(s)
  }
  function finishOnboarding(s) {
    const a = account(s)
    if (a.firstRun) resetLibrary(s)
    a.onboarding = 'welcome'
    a.firstRun = false
    a.overlay = ''
    a.phrase = 'locked'
    s.stack = []
    P.go(s, 'home', true)
  }
  function backFrom(s) {
    const a = account(s)
    if (a.overlay) return clearOverlay(s)
    if (s.screen === 'join-space' && a.joinStep === 'waiting') {
      a.joinStep = 'preview'
      return P.draw(s)
    }
    if (s.screen === 'onboarding' && a.onboarding !== 'welcome')
      return changeStep(
        s,
        {
          code: 'existing',
          'link-waiting': 'code',
          'restore-phrase': 'existing',
          'restore-file': 'existing'
        }[a.onboarding] || 'welcome'
      )
    if (s.screen === 'phrase-show') a.phrase = 'locked'
    if (s.screen === 'phrase-verify') a.phrase = 'words'
    if (s.screen === 'link-device') a.linkExpires = 0
    if (s.screen === 'phrase-verify' && !s.stack.length) return P.go(s, 'phrase-show', true)
    P.backTo(s)
  }

  Object.assign(P.extra, {
    onboarding,
    'phrase-show': phraseShow,
    'phrase-verify': phraseVerify,
    'link-device': deviceLink,
    'scan-qr': scanner,
    'link-approve': linkApproval,
    devices,
    profile,
    people,
    invite,
    'join-space': joinSpace,
    logout
  })

  Object.assign(P.extraActions, {
    'account-open'(s, value) {
      const a = account(s)
      a.overlay = ''
      a.feedback = ''
      if (value === 'join-space') {
        a.joinStep = 'entry'
        a.joinCode = ''
      }
      P.go(s, value)
    },
    'account-back': backFrom,
    'account-close': clearOverlay,
    'account-overlay'(s, value) {
      const a = account(s)
      const [type, target] = value.split(':')
      a.overlay = type
      if (target) a.target = target
      s.pendingFocus = '.layer input, .layer button[data-act]:not(.scrim)'
      P.draw(s)
    },
    'account-step': changeStep,
    'account-create'(s, _, phone) {
      const data = formValues(phone, 'account-create')
      if (!data.get('name').trim()) return
      const a = account(s)
      a.name = data.get('name').trim()
      a.devices = [{ ...deviceFixtures[0], name: data.get('device').trim() || 'My Phone' }]
      a.firstRun = true
      a.recoverySaved = false
      a.phrase = 'words'
      P.go(s, 'phrase-show')
    },
    'account-device-code'(s, _, phone) {
      const data = formValues(phone, 'account-device-code')
      const a = account(s)
      a.deviceCode = data.get('code')
      a.newDevice = data.get('device').trim()
      if (digits(a.deviceCode).length !== 8 || !a.newDevice) return
      if (digits(a.deviceCode) !== pairCode) {
        a.feedback = 'That code couldn’t be found. Check it and try again.'
        return P.draw(s)
      }
      changeStep(s, 'link-waiting')
    },
    'account-restore'(s, _, phone) {
      const data = formValues(phone, 'account-restore')
      const a = account(s)
      a.restoreWords = phrase.map((_, i) => normalize(data.get('word-' + i)))
      if (!a.restoreWords.every(Boolean)) return
      a.newDevice = data.get('device').trim()
      a.badRestore = a.restoreWords.findIndex((word, i) => word !== phrase[i])
      if (a.badRestore !== -1) {
        a.feedback = 'Check word ' + (a.badRestore + 1) + ' and try again.'
        return P.draw(s)
      }
      a.restoreWords = null
      changeStep(s, 'waiting')
    },
    async 'account-restore-file'(s, _, phone) {
      const data = formValues(phone, 'account-restore-file')
      const file = data.get('file')
      if (!file.size || !data.get('password')) return
      let recovery
      if (file.size <= 16_384) {
        try {
          recovery = JSON.parse(await file.text())
        } catch {
          // Invalid JSON uses the same message as the wrong file kind.
        }
      }
      const a = account(s)
      if (s.screen !== 'onboarding' || a.onboarding !== 'restore-file' || !phone.isConnected) return
      if (recovery?.kind !== 'peernotes-recovery') {
        a.feedback = 'That is not a PeerNotes recovery file.'
        return P.draw(s)
      }
      changeStep(s, 'waiting')
    },
    'account-keep-waiting'(s) {
      account(s).keepWaiting = true
      P.draw(s)
    },
    'account-recovery'(s) {
      const a = account(s)
      a.phrase = 'locked'
      a.firstRun = false
      P.go(s, 'phrase-show')
    },
    'account-phrase-gate'(s, value) {
      account(s).phrase = value
      P.draw(s)
    },
    'account-verify-start'(s) {
      const a = account(s)
      const chosen = new Set()
      while (chosen.size < 3) chosen.add(Math.floor(Math.random() * phrase.length))
      a.challenge = [...chosen].sort((x, y) => x - y)
      a.answers = {}
      a.wrong = []
      a.verified = false
      P.go(s, 'phrase-verify')
    },
    'account-verify'(s, _, phone) {
      const a = account(s)
      const data = formValues(phone, 'account-verify')
      a.answers = Object.fromEntries(a.challenge.map((i) => [i, normalize(data.get('word-' + i))]))
      if (!a.challenge.every((i) => a.answers[i])) return
      a.wrong = a.challenge.filter((i) => a.answers[i] !== phrase[i])
      if (!a.wrong.length) {
        a.answers = {}
        a.recoverySaved = true
        a.verified = true
        a.phrase = 'locked'
        if (a.firstRun) return finishOnboarding(s)
      }
      P.draw(s)
    },
    'account-phrase-done'(s) {
      const a = account(s)
      if (a.firstRun) {
        a.overlay = 'phrase-skip'
        P.draw(s)
      } else if (a.verified && s.screen === 'phrase-verify') {
        a.verified = false
        a.phrase = 'locked'
        if (s.stack.at(-1)?.screen === 'phrase-show') s.stack.pop()
        P.backTo(s)
      } else backFrom(s)
    },
    'account-finish-onboarding': finishOnboarding,
    'account-new-link'(s) {
      account(s).linkExpires = 0
      P.draw(s)
    },
    'account-scan'(s, value) {
      account(s).scanMode = value
      P.go(s, 'scan-qr')
    },
    'account-camera'(s) {
      account(s).camera = 'ready'
      P.draw(s)
    },
    'account-manual'(s) {
      const a = account(s)
      a.feedback = ''
      if (a.scanMode === 'space') {
        a.joinStep = 'entry'
        return P.backTo(s)
      }
      a.onboarding = 'code'
      if (s.stack.at(-1)?.screen === 'onboarding') P.backTo(s)
      else P.go(s, 'onboarding', true)
    },
    'account-scan-sample'(s) {
      const a = account(s)
      if (a.scanMode === 'space') {
        a.joinCode = formatCode(spaceCode)
        a.joinStep = 'waiting'
        return P.backTo(s)
      }
      a.deviceCode = formatCode(pairCode)
      a.onboarding = 'link-waiting'
      if (s.stack.at(-1)?.screen === 'onboarding') P.backTo(s)
      else P.go(s, 'onboarding', true)
    },
    'account-link-reply'(s, value) {
      account(s).linkOutcome = value
      P.draw(s)
    },
    'account-deny'(s) {
      P.extraActions['account-link-reply'](s, 'Deny')
    },
    'account-background'(s) {
      const a = account(s)
      a.background = !a.background
      P.draw(s)
    },
    'account-rename'(s, _, phone) {
      const a = account(s)
      const device = a.devices.find((d) => d.id === a.target)
      const name = formValues(phone, 'account-rename').get('name').trim()
      if (!device || !name) return
      device.name = name
      clearOverlay(s)
    },
    'account-remove'(s, value) {
      const a = account(s)
      const device = a.devices.find((d) => d.id === a.target && !d.current)
      if (!device) return
      a.devices = a.devices.filter((d) => d !== device)
      clearOverlay(s)
      P.toast(s, value === 'erase' ? 'Device removed. Erase pending until it reconnects.' : 'Device removed')
    },
    'account-save-name'(s, _, phone) {
      const name = formValues(phone, 'account-save-name').get('name').trim()
      if (!name) return
      account(s).name = name
      clearOverlay(s)
    },
    'account-member-role'(s, value) {
      const a = account(s)
      const person = a.people.find((p) => p.id === a.target)
      if (!person || person.role === 'Owner' || !Object.hasOwn(roleCopy, value)) return
      person.role = value
      clearOverlay(s)
      P.toast(s, 'Role updated')
    },
    'account-member-remove'(s) {
      const a = account(s)
      a.people = a.people.filter((p) => p.id !== a.target || p.role === 'Owner' || p.id === 'you')
      clearOverlay(s)
      P.toast(s, 'Person removed')
    },
    'account-request'(s, value) {
      const a = account(s)
      if (!a.requestPending) return
      a.requestPending = false
      if (value === 'approve') a.people.push({ id: 'guest', name: 'Unnamed person · 7c2a', role: 'Editor', devices: 1 })
      P.draw(s)
      P.toast(s, value === 'approve' ? 'Request approved' : 'Request denied')
    },
    'account-delete'(s, _, phone) {
      if (normalize(formValues(phone, 'account-delete').get('confirm')) !== normalize(family)) return
      removeFamily(s, 'Family was deleted.')
    },
    'account-leave'(s) {
      removeFamily(s, 'You left Family.')
    },
    'account-role'(s, value) {
      account(s).role = value
      P.draw(s)
    },
    'account-invite-create'(s) {
      const a = account(s)
      const item = { id: a.nextInvite++, code: spaceCode, role: a.role, expiry: 'tomorrow, 9:41 am' }
      a.invites.unshift(item)
      a.activeInvite = item.id
      P.draw(s)
    },
    'account-invite-revoke'(s, value) {
      const a = account(s)
      const id = Number(value)
      a.invites = a.invites.filter((item) => item.id !== id)
      if (a.activeInvite === id) a.activeInvite = null
      clearOverlay(s)
      P.toast(s, 'Invite revoked')
    },
    async 'account-copy'(s, value) {
      const copied = await copyText(value)
      P.toast(s, copied ? 'Copied' : 'Couldn’t copy. Select the code to copy it.')
    },
    async 'account-share'(s, value) {
      const url = 'peernotes://link?c=' + value
      if (navigator.share) {
        try {
          await navigator.share({ title: 'Invite to Family', text: 'Join Family in PeerNotes\n' + url })
          return
        } catch (error) {
          if (error.name === 'AbortError') return
        }
      }
      P.toast(s, (await copyText(url)) ? 'Invite link copied' : 'Couldn’t share the invite link')
    },
    'account-join-preview'(s, _, phone) {
      const a = account(s)
      const code = parseInvite(formValues(phone, 'account-join-preview').get('code'))
      if (!code) return
      a.joinCode = formatCode(code)
      a.feedback = code === spaceCode ? '' : 'That invite couldn’t be found. Check the code and try again.'
      if (!a.feedback) a.joinStep = 'preview'
      P.draw(s)
    },
    'account-join-request'(s) {
      account(s).joinStep = 'waiting'
      P.draw(s)
    },
    'account-join-entry'(s) {
      account(s).joinStep = 'entry'
      P.draw(s)
    },
    'account-join-cancel'(s) {
      account(s).joinStep = 'preview'
      P.draw(s)
    },
    'account-logout-confirm'(s, _, phone) {
      if (normalize(formValues(phone, 'account-logout-confirm').get('confirm')) !== 'erase') return
      P.extraActions['account-overlay'](s, 'logout-auth')
    },
    'account-logout-erase'(s) {
      const fresh = P.create('onboarding')
      delete s.account
      Object.assign(s, fresh, { stack: [], shown: null })
      resetLibrary(s)
      const a = account(s)
      a.name = ''
      a.devices = []
      P.go(s, 'onboarding', true)
    }
  })

  function resetLibrary(s) {
    s.space = 'Personal'
    s.folder = ''
    s.folders = { Personal: [] }
    s.notes = []
    s.keptId = ''
    s.noteId = ''
  }

  function removeFamily(s, message) {
    const a = account(s)
    a.leftFamily = message
    a.overlay = ''
    delete s.folders[family]
    s.notes = s.notes.filter((n) => n.space !== family)
    if (s.space === family) {
      s.space = 'Personal'
      s.folder = ''
    }
    s.stack = []
    P.draw(s)
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text)
      return true
    } catch {
      return false
    }
  }

  function updateForm(form) {
    const field = (name) => form.elements.namedItem(name)
    const value = (name) => field(name)?.value.trim() || ''
    const gate = form.dataset.accountGate
    let valid
    if (gate === 'words')
      valid = Array.from(form.elements)
        .filter((el) => el.name.startsWith('word-'))
        .every((el) => el.value.trim())
    else if (gate === 'name') valid = Boolean(value('name'))
    else if (gate === 'device-code') valid = digits(value('code')).length === 8 && Boolean(value('device'))
    else if (gate === 'invite-code') valid = Boolean(parseInvite(value('code')))
    else if (gate === 'file') {
      const selected = Boolean(field('file').files.length)
      field('password').disabled = !selected
      valid = selected && Boolean(value('password'))
    } else valid = normalize(value('confirm')) === normalize(gate)
    form.querySelector('[data-account-enable]').disabled = !valid
  }

  document.addEventListener('input', (ev) => {
    const field = ev.target
    const form = field.closest('[data-account-form]')
    if (!form) return
    if (field.hasAttribute('data-account-code')) field.value = formatCode(digits(field.value).slice(0, 8))
    if (field.name === 'device') field.dataset.edited = ''
    if (form.dataset.accountForm === 'account-create' && field.name === 'name') {
      const device = form.elements.namedItem('device')
      if (!Object.hasOwn(device.dataset, 'edited'))
        device.value = field.value.trim() ? (field.value.trim() + "'s Phone").slice(0, 60) : 'My Phone'
    }
    updateForm(form)
  })
  document.addEventListener('paste', (ev) => {
    const field = ev.target
    if (!field.hasAttribute('data-account-word')) return
    const words = ev.clipboardData
      .getData('text/plain')
      .trim()
      .split(/[\s,;]+/)
    if (words.length < 2) return
    const fields = Array.from(field.form.querySelectorAll('[data-account-word]'))
    const start = words.length === fields.length ? 0 : fields.indexOf(field)
    fields.slice(start, start + words.length).forEach((el, i) => {
      el.value = words[i]
    })
    ev.preventDefault()
    updateForm(field.form)
  })
  document.addEventListener('keydown', (ev) => {
    if (
      ev.key === 'Enter' &&
      ev.target.matches('input:not([type="file"])') &&
      ev.target.form?.hasAttribute('data-account-form')
    ) {
      ev.preventDefault()
      ev.target.form.querySelector('[data-account-enable]:enabled')?.click()
    }
    if (ev.key !== 'Escape') return
    const phone = ev.target.closest('.phone') || document.querySelector('.single > .phone')
    if (!phone || !Object.hasOwn(P.extra, phone.dataset.screen)) return
    const dismiss =
      phone.querySelector('.account-dialog-layer .scrim, .utility-sheet .sheet-head [data-act="account-close"]') ||
      phone.querySelector(
        '.layer .scrim[data-act="account-close"], .surface:not([inert]) .appbar [data-act="account-back"]'
      )
    if (!dismiss) return
    ev.preventDefault()
    ev.stopImmediatePropagation()
    dismiss.click()
  })
  setInterval(() => {
    for (const el of document.querySelectorAll('[data-account-expires]')) {
      const expires = Number(el.dataset.accountExpires)
      el.textContent = expiryLabel(expires)
      const phone = el.closest('.phone')
      if (expires <= Date.now()) phone.querySelector('[data-act="account-copy"]')?.setAttribute('disabled', '')
    }
  }, 1000)
})()
