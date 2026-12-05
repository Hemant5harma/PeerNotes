/* global location */
// Shared fixture data. Each board frame gets an independent session.
;(() => {
  const screens = {
    home: 'Spaces home',
    drawer: 'Library drawer',
    folder: 'Folder',
    multiselect: 'Select notes',
    'editor-writing': 'Writing',
    'editor-selection': 'Text selection',
    'plus-panel': 'Insert panel',
    reading: 'Reading',
    'typography-sheet': 'Typography',
    'details-outline': 'Details · Outline',
    'details-links': 'Details · Links',
    'details-history': 'Details · History',
    'details-info': 'Details · Info',
    'note-actions': 'Note actions',
    'move-picker': 'Move destination',
    search: 'Search',
    today: 'Today',
    settings: 'Settings',
    'settings-appearance': 'Appearance',
    'settings-editor': 'Editor settings'
  }
  const family = 'Family'
  const portugal = 'Travel/Portugal'
  const intro = 'Take the first ferry to Cacilhas. Meet Mira by the ticket hall before the morning rush.'
  const trip = [
    intro,
    '',
    '## Before we leave',
    '- [x] Save the tickets offline',
    '- [ ] Pack the paper map',
    '',
    '## Crossing the Tagus',
    '![Lisbon from the Cacilhas ferry.](lisbon.jpg)',
    '',
    'From the open deck you can see the whole slope of the city. Sit on the right for the view back to the waterfront.',
    '',
    '> [!tip] Tickets',
    '> Keep the return fare on the same card. There is a machine beside the entrance at Cais do Sodré.',
    '',
    '### Ferry times',
    '| Depart | Arrive | From | To |',
    '| --- | --- | --- | --- |',
    '| 09:20 | 09:30 | Cais do Sodré | Cacilhas |',
    '| 10:00 | 10:10 | Cais do Sodré | Cacilhas |',
    '',
    'See [[Ferry timetable]] for the later crossings.',
    '',
    '## Lunch in Almada',
    'Walk along the river before heading uphill for lunch. Jo marked a few places in [[Places to eat]].',
    '',
    'Leave the afternoon open. If the weather holds, we can walk back to the quay as the lights come on.'
  ].join('\n')
  const seeds = [
    ['trip', 'Trip to Lisbon', trip, portugal, '12 min', 'Mira', false],
    [
      'quarter',
      'Quarterly plan',
      'Set aside one Sunday for the family budget.\n\n## December\n- [ ] Review the household budget\n- [ ] Choose dates for the next visit',
      'Plans',
      '1 hr',
      'Jo',
      true
    ],
    [
      'books',
      'Reading list',
      'Books to take on the train this winter.\n\n- The Book of Disquiet\n- A Field Guide to Getting Lost',
      'Books',
      'Yesterday',
      'Mira',
      true
    ],
    [
      'recipes',
      'Recipes for December',
      'Start with the white bean soup and rosemary oil.\n\n## Sunday supper\nSoak the beans overnight. Serve with toasted sourdough.',
      'Kitchen',
      '38 min',
      'Jo',
      false
    ],
    [
      'ferry',
      'Ferry timetable',
      'The ferry leaves Cais do Sodré every twenty minutes.\n\n## Return crossing\nUse the same card on the way back. See [[Trip to Lisbon]].',
      portugal,
      '2 hr',
      'Mira',
      false
    ],
    [
      'food',
      'Places to eat',
      'Lunch by the water, then a bakery in Almada.\n\nMeet next to the ferry terminal for lunch. #food',
      portugal,
      '4 hr',
      'Sam',
      false
    ],
    [
      'market',
      'Saturday market',
      'Pick up oranges, olives and a loaf for the walk.\n\nThe stalls by the garden open at nine.',
      portugal,
      'Yesterday',
      'You',
      false
    ],
    [
      'walk',
      'Waterfront walk',
      'Follow the quay west from the ferry landing.\n\nBring the directions from [[Trip to Lisbon]]. #walks',
      portugal,
      'Thu',
      'Sam',
      false
    ],
    [
      'stay',
      'Apartment booking',
      'The keys will be in the lockbox by the green door.',
      portugal + '/Bookings',
      'Wed',
      'You',
      false
    ],
    [
      'packing',
      'Packing list',
      'A light layer for the open deck of the ferry.\n\n- [ ] Raincoat\n- [ ] Camera',
      'Travel',
      'Tue',
      'You',
      false
    ],
    [
      'journal',
      'A quiet morning',
      'Coffee by the window before anyone else was awake.',
      'Daily',
      'Yesterday',
      'You',
      false,
      'Personal'
    ]
  ]
  const devices = {
    Mira: ['iris', 'Tablet'],
    Jo: ['moss', 'Laptop'],
    Sam: ['amber', 'Phone'],
    You: ['sky', 'This phone']
  }
  const ordinary = [
    ['plus', 'More options'],
    ['list-checks', 'Checklist'],
    ['list', 'Bullet list'],
    ['heading', 'Heading'],
    ['image', 'Photo'],
    ['undo-2', 'Undo'],
    ['keyboard-off', 'Hide keyboard']
  ]
  const selected = [
    ['bold', 'Bold'],
    ['italic', 'Italic'],
    ['highlighter', 'Highlight'],
    ['link', 'Link'],
    ['strikethrough', 'Strike'],
    ['keyboard-off', 'Hide keyboard']
  ]
  const inserts = [
    ['heading-1', 'Heading 1'],
    ['heading-2', 'Heading 2'],
    ['heading-3', 'Heading 3'],
    ['list-ordered', 'Numbered list'],
    ['quote', 'Quote'],
    ['table-2', 'Table'],
    ['minus', 'Divider'],
    ['square-code', 'Code block'],
    ['message-square-text', 'Callout'],
    ['calendar-days', 'Today'],
    ['file-symlink', 'Link note'],
    ['image', 'Photo'],
    ['camera', 'Camera'],
    ['paperclip', 'File'],
    ['clipboard-paste', 'Paste image']
  ]
  const prefs = {
    size: 17,
    leading: 1.6,
    margin: 16,
    font: 'Serif',
    defaultView: 'Live',
    spell: true,
    cursors: true,
    original: false,
    confirm: true,
    typewriter: false,
    focus: false,
    tools: ordinary.map((t) => t[1]),
    hidden: [],
    recentTools: ['Table', 'Link note'],
    background: true,
    webImages: false,
    channel: 'Stable',
    autoUpdate: true,
    mobileUpdate: false
  }
  const initial = new URLSearchParams(location.search)
  const validDate =
    /^\d{4}-\d\d-\d\d$/.test(initial.get('date') || '') && Number.isFinite(Date.parse(initial.get('date')))
  const today = validDate ? new Date(initial.get('date') + 'T12:00:00') : new Date()
  function create(screen) {
    return {
      screen,
      space: family,
      folder: portugal,
      folders: {
        Family: ['Travel', portugal, portugal + '/Bookings', 'Plans', 'Kitchen', 'Books'],
        Personal: ['Daily', 'Notes']
      },
      expanded: new Set(['Travel']),
      drill: '',
      notes: seeds.map(([id, title, body, folder, time, writer, pinned, space = family]) => ({
        id,
        title,
        body,
        folder,
        time,
        writer,
        pinned,
        space
      })),
      noteId: 'trip',
      selection: new Set(['trip', 'ferry']),
      picker: '',
      pickSpace: family,
      moving: [],
      pickerKind: 'move',
      stack: [],
      modal: null,
      kept: { trip: intro },
      keptId: 'trip',
      query: screen === 'search' ? (initial.get('q') ?? 'ferry') : '',
      scope: 'This space',
      filters: [],
      recents: ['ferry', 'Lisbon', 'packing'],
      sorts: {},
      expandedSheet: false,
      date: new Date(today),
      view: 'Live',
      noteViews: {},
      keyboard: true,
      mockCaret: true,
      sampleSelection: screen === 'editor-selection',
      selectionRange: null,
      scrolls: {},
      jump: '',
      revisions: {},
      undo: [],
      redo: [],
      pendingFocus: '',
      settingsQuery: '',
      find: null,
      findIndex: 0,
      syncOverride: null,
      lastList: 'home',
      editorContext: 'prose'
    }
  }
  function note(s) {
    return s.notes.find((n) => n.id === s.noteId) || s.notes[0]
  }
  function title(n) {
    return (
      n?.title ||
      n?.body
        .split('\n')
        .find((s) => s.trim())
        ?.slice(0, 60) ||
      'Untitled'
    )
  }
  function excerpt(n) {
    return (
      n?.body
        .split('\n')
        .map((s) => s.replace(/^[-#> [\]x]+/, '').trim())
        .find((s) => s && s !== n.title) || 'No text yet'
    )
  }
  function children(s, parent = '', space = s.space) {
    return (s.folders[space] || []).filter((p) => p.split('/').slice(0, -1).join('/') === parent)
  }
  function dateId(d) {
    return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-')
  }
  const path = (folder) => folder.split('/').filter(Boolean).join(' › ')
  const ages = {
    'Just now': 0,
    '12 min': 12,
    '38 min': 38,
    '1 hr': 60,
    '2 hr': 120,
    '4 hr': 240,
    Yesterday: 1440,
    Thu: 2880,
    Wed: 4320,
    Tue: 5760
  }
  const byEdited = (a, b) => (b.edited ?? -ages[b.time]) - (a.edited ?? -ages[a.time])
  function touch(n) {
    Object.assign(n, { dirty: true, time: 'Just now', writer: 'You', edited: Date.now(), receipt: 'Saved here' })
  }
  const options = (id) => screens[id] || id
  globalThis.PN = {
    screens,
    // Screen files (account.js, system.js) register renderers and click actions here.
    extra: {},
    extraActions: {},
    create,
    note,
    title,
    excerpt,
    children,
    dateId,
    today,
    path,
    options,
    devices,
    prefs,
    ordinary,
    selected,
    inserts,
    intro,
    portugal,
    byEdited,
    touch
  }
})()
