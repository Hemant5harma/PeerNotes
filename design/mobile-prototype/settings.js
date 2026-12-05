;(() => {
  const P = globalThis.PN
  const { e, icon, button, ib, row, bar, head, sheet, segment, newTag, toggle, field, arrow } = P
  const p = P.prefs
  const label = (name, isNew = false) => `<h3 class="control-label">${e(name)}${isNew ? newTag() : ''}</h3>`
  function step(name, key, value, unit, newSetting = false) {
    const options =
      key === 'size'
        ? [15, 16, 17, 18, 20, 22, 24, 28, 34]
        : key === 'leading'
          ? [1.4, 1.5, 1.6, 1.7, 1.8, 2]
          : [12, 16, 20, 24, 32]
    return `<div class="step-setting">${label(name, newSetting)}<div class="step-control">${ib('minus', 'Decrease ' + name, 'step', key + '|-1', value === options[0] ? 'disabled' : '')}<output>${value}${unit}</output>${ib('plus', 'Increase ' + name, 'step', key + '|1', value === options.at(-1) ? 'disabled' : '')}</div></div>`
  }
  function preview() {
    return `<div class="type-preview"><p>The ferry leaves from <a href="#" data-act="sample-link">Cais do Sodré</a>. Keep the <code>09:20</code> crossing in mind.</p></div>`
  }
  function typography(s) {
    return sheet(
      'Typography',
      `<div class="scroll type-sheet-content" data-scroll="type"><div class="type-preview"><p>Take the first ferry to Cacilhas. The city looks different from the water.</p></div>${step('Text size', 'size', p.size, ' sp')}${step('Line spacing', 'leading', p.leading, '×')}${step('Margins', 'margin', p.margin, ' dp')}${label('Writing font')}${segment('Writing font', ['Serif', 'Sans', 'Mono'], p.font, 'font')}${label('View')}${segment('View', ['Live', 'Source', 'Reading'], s.view, 'note-mode')}${toggle('typewriter', 'Typewriter scrolling', p.typewriter)}${toggle('focus', 'Focus mode', p.focus)}</div>`,
      'typography-sheet'
    )
  }
  const groups = [
    ['circle-user-round', 'Profile', 'Name, profile and recovery status'],
    ['laptop', 'Account & devices', 'Recovery phrase, linked devices'],
    ['palette', 'Appearance', 'Theme, mode, accent, text size, writing font and line spacing'],
    [
      'text-cursor-input',
      'Editor',
      'Spell check, cursors, image quality, confirm delete, view, keyboard toolbar and typewriter scrolling'
    ],
    ['refresh-cw', 'Devices & sync', 'Background syncing'],
    ['shield', 'Privacy', 'Images from web links'],
    ['download', 'Updates', 'Update channel and checks'],
    ['info', 'About', 'PeerNotes version']
  ]
  function settingsResults(s) {
    const t = P.config,
      values = [
        'Alex',
        '2 devices',
        globalThis.PNPalette[t.theme].label,
        p.defaultView,
        p.background ? 'Background on' : 'Background off',
        p.webImages ? 'Web images on' : 'Web images off',
        p.channel,
        '0.1.0'
      ]
    const sections = [
      ['Account', 0, 2],
      ['Preferences', 2, 6],
      ['Application', 6, 8]
    ]
    let out = ''
    for (const [title, from, to] of sections) {
      const items = groups
        .slice(from, to)
        .map(([i, l, d], j) => [i, l, d, values[from + j]])
        .filter(([, l, d, v]) => (l + ' ' + d + ' ' + v).toLowerCase().includes(s.settingsQuery.toLowerCase()))
      if (items.length)
        out +=
          head(title) +
          items
            .map(([i, l, , v]) =>
              row(i, l, 'settings-group', l, '<span class="secondary value">' + e(v) + '</span>' + arrow())
            )
            .join('')
    }
    return out || '<p class="empty">No settings match “' + e(s.settingsQuery) + '”.</p>'
  }
  function settings(s) {
    return (
      bar('Settings') +
      `<div class="fixed-search">${field('Search settings', 'settings', s.settingsQuery, 'Search settings')}</div><div class="scroll settings-root" data-scroll="settings" data-settings-results>${settingsResults(s)}</div>`
    )
  }
  function gallery() {
    const c = P.config
    return `<div class="gallery">${Object.entries(globalThis.PNPalette)
      .map(([id, f]) => {
        const actual = f.modes[c.mode] ? c.mode : Object.keys(f.modes)[0]
        const vars = P.varsStyle(P.themeVars(id, actual, c.accent))
        return button(
          'theme',
          f.label,
          `<span class="mini-note" style="${e(vars)}"><span class="mini-title">Trip to Lisbon</span><span class="mini-prose">Take the first ferry.</span><span class="mini-link">Ferry timetable</span></span><span class="theme-name">${e(f.label)}${c.theme === id ? icon('circle-check') : ''}</span>`,
          'theme-card ' + (id === c.theme ? 'selected-theme' : ''),
          id,
          `aria-pressed="${id === c.theme}"`
        )
      })
      .join('')}</div>`
  }
  function appearance() {
    const c = P.config,
      f = globalThis.PNPalette[c.theme],
      names = ['Teal', 'Iris', 'Plum', 'Graphite']
    return (
      bar('Appearance') +
      `<div class="scroll settings-page" data-scroll="appearance">${label('Theme')}${gallery()}${label('Mode')}${segment(
        'Appearance mode',
        ['Match system', 'Light', 'Dark'],
        c.modeSetting === 'system' ? 'Match system' : c.mode[0].toUpperCase() + c.mode.slice(1),
        'theme-mode',
        ['Light', 'Dark'].filter((m) => !f.modes[m.toLowerCase()])
      )}${label('Accent')}${f.owned ? '<div class="locked-accent">' + icon('lock-keyhole') + 'Clay uses its own terracotta accent.</div>' : ''}<div class="swatches">${names
        .map((t) => {
          const id = t.toLowerCase(),
            v = P.themeVars(c.theme, c.mode, id)
          return button(
            'accent',
            t,
            `<span class="swatch" style="--accent:${v['--accent']};--on-accent:${v['--on-accent']}">${c.accent === id && !f.owned ? icon('check') : ''}</span><span>${t}</span>`,
            'swatch-btn',
            id,
            `aria-pressed="${c.accent === id && !f.owned}" ${f.owned ? 'disabled' : ''}`
          )
        })
        .join(
          ''
        )}</div>${label('Preview')}${preview()}${step('Text size', 'size', p.size, ' sp', true)}${label('Writing font', true)}${segment('Writing font', ['Serif', 'Sans', 'Mono'], p.font, 'font')}${step('Line spacing', 'leading', p.leading, '×', true)}</div>`
    )
  }
  function editorSettings() {
    return (
      bar('Editor') +
      `<div class="scroll settings-editor" data-scroll="editor-settings">${head('While writing')}${toggle('spell', 'Spell check', p.spell, 'Underline misspelled words.')}${toggle('cursors', 'Show other people’s cursors', p.cursors, 'See where others are editing.')}${toggle('original', 'Keep original image quality', p.original)}${toggle('confirm', 'Confirm before deleting notes', p.confirm)}<div class="settings-inset">${label('Default view', true)}${segment('Default view', ['Live', 'Reading'], p.defaultView, 'default-view')}</div>${head('Writing tools')}${button('custom-tools', 'Customise keyboard toolbar', `<span class="row-copy"><span class="row-label">Keyboard toolbar ${newTag()}</span><span class="secondary">Reorder or hide tools</span></span>${arrow()}`, 'action-row')}${toggle('typewriter', 'Typewriter scrolling', p.typewriter, 'Keep the current line near the centre.', true)}</div>`
    )
  }
  function toolSettings() {
    return sheet(
      'Keyboard toolbar',
      '<div class="scroll">' +
        p.tools
          .map(
            (t, i) =>
              `<div class="custom-tool"><span>${e(t)}</span>${ib('arrow-up', 'Move ' + t + ' up', 'reorder', t + '|-1', i === 0 ? 'disabled' : '')}${ib('arrow-down', 'Move ' + t + ' down', 'reorder', t + '|1', i === p.tools.length - 1 ? 'disabled' : '')}${ib(p.hidden.includes(t) ? 'eye-off' : 'eye', (p.hidden.includes(t) ? 'Show ' : 'Hide ') + t, 'hide-tool', t, ['More options', 'Hide keyboard'].includes(t) ? 'disabled' : '')}</div>`
          )
          .join('') +
        '</div>',
      'utility-sheet'
    )
  }
  Object.assign(P, { typography, settings, settingsResults, appearance, editorSettings, toolSettings })
})()
