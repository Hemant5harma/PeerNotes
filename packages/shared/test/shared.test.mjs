import { parseQuery } from '../src/search.ts'
import { defaultShortcuts, detectConflicts, normalizeKey, assignShortcut } from '../src/shortcuts.ts'
import { COMMANDS, commandIds, commandsFor, getCommand, missingHandlers, isAvailableOn } from '../src/commands.ts'
import { builtinThemes, validateTheme, defaultThemeId } from '../src/theme.ts'
import {
  settingsSchema,
  settingsRegistrySchema,
  settingsFor,
  isValidSettingValue,
  unknownSettings,
  missingApplies
} from '../src/settings.ts'

const assert = (cond, msg) => {
  if (!cond) {
    console.error('FAIL: ' + msg)
    process.exit(1)
  }
}

// search query parser
const q = parseQuery(
  'hello "exact phrase" -skip tag:#work is:pinned has:task task:open created:>2026-01-01 updated:<7d space:Personal prop:status=active'
)
assert(q.terms[0] === 'hello', 'bare term')
assert(q.phrases[0] === 'exact phrase', 'phrase')
assert(q.exclude[0] === 'skip', 'exclude')
assert(q.tags[0] === '#work', 'tag')
assert(q.is[0] === 'pinned', 'is')
assert(q.has[0] === 'task', 'has')
assert(q.tasks[0] === 'open', 'task status')
assert(q.created && q.created.op === '>' && q.created.value === '2026-01-01', 'created')
assert(q.updated && q.updated.op === '<' && q.updated.value === '7d', 'updated')
assert(q.space === 'Personal', 'space')
assert(q.props.length === 1 && q.props[0].key === 'status', 'prop')

// shortcuts
assert(normalizeKey('ctrl+n') === 'Ctrl+N', 'normalize')
assert(normalizeKey('Cmd Shift P') === 'Cmd+Shift+P', 'normalize cmd')
assert(Object.keys(defaultShortcuts).length >= 20, 'at least 20 default shortcuts')
assert(detectConflicts(defaultShortcuts).length === 0, 'no conflicts')
const { conflicts } = assignShortcut(defaultShortcuts, 'note.new', 'Ctrl+K')
assert(conflicts.length > 0, 'conflict detected')

// commands
const ids = commandIds()
assert(ids.length >= 15, 'at least 15 commands')
// shortcuts are derived from the registry: never for unknown or unbuilt commands
for (const [action, sc] of Object.entries(defaultShortcuts)) {
  const cmd = getCommand(action)
  assert(cmd, 'shortcut maps to a known command: ' + action)
  assert(!cmd.platforms || cmd.platforms.length > 0, 'shortcut maps to an available command: ' + action)
  assert(sc.key === cmd.shortcut, 'shortcut matches the command: ' + action)
}
// Tabs are now implemented on desktop; note.saveVersion remains unbuilt.
for (const id of ['note.saveVersion']) {
  assert(getCommand(id) && !isAvailableOn(getCommand(id), 'desktop'), id + ' stays declared but unavailable on desktop')
  assert(!defaultShortcuts[id], id + ' has no default shortcut')
}
for (const id of ['tab.new', 'tab.close', 'tab.next', 'tab.previous']) {
  const cmd = getCommand(id)
  assert(cmd && isAvailableOn(cmd, 'desktop'), id + ' is available on desktop')
  assert(cmd?.shortcut, id + ' has a default shortcut')
  assert(defaultShortcuts[id]?.key === cmd?.shortcut, id + ' shortcut matches registry')
}
assert(
  getCommand('panel.right') && isAvailableOn(getCommand('panel.right'), 'desktop'),
  'panel.right is available on desktop'
)
assert(new Set(ids).size === ids.length, 'command ids are unique')
for (const c of COMMANDS) {
  assert(typeof c.title === 'string' && c.title.length > 0, 'command has a title: ' + c.id)
}
// every command with a default shortcut must have a matching, non-conflicting
// entry in the shortcut registry.
const shortcutByCommand = new Map(COMMANDS.filter((c) => c.shortcut).map((c) => [c.id, c.shortcut]))
const shortcutConflicts = detectConflicts(
  Object.fromEntries(
    [...shortcutByCommand].map(([id, key]) => [id, { action: id, key, description: '', category: '' }])
  )
)
assert(shortcutConflicts.length === 0, 'no shortcut conflicts between commands')
assert(commandsFor('desktop').length > 0, 'desktop commands exist')
assert(commandsFor('mobile').length > 0, 'mobile commands exist')
// developer-only commands are in the registry but not in the default (production) lists
assert(getCommand('ui.gallery')?.devOnly === true, 'ui.gallery is marked devOnly')
assert(!commandsFor('desktop').some((c) => c.id === 'ui.gallery'), 'ui.gallery is not offered by default')
assert(
  commandsFor('desktop', true).some((c) => c.id === 'ui.gallery'),
  'ui.gallery is offered when dev commands are included'
)
assert(!commandsFor('mobile', true).some((c) => c.id === 'ui.gallery'), 'ui.gallery is never offered on mobile')
assert(
  commandsFor('desktop', true).length ===
    commandsFor('desktop').length + COMMANDS.filter((c) => c.devOnly && isAvailableOn(c, 'desktop')).length,
  'only devOnly commands differ'
)
assert(getCommand('note.new')?.id === 'note.new', 'getCommand resolves')
assert(missingHandlers(COMMANDS, new Set(ids)).length === 0, 'no missing handlers when all handled')
assert(missingHandlers(COMMANDS, new Set()).length === ids.length, 'all missing when none handled')

// themes
assert(defaultThemeId === 'paper', 'default theme id')
assert(Object.keys(builtinThemes).length === 5, '5 builtin themes')
for (const theme of Object.values(builtinThemes)) {
  assert(validateTheme(theme).id === theme.id, 'theme valid: ' + theme.id)
}

// settings coverage helpers
assert(
  JSON.stringify(unknownSettings(['sync.startAtLogin', 'not.a.setting'], settingsSchema)) ===
    JSON.stringify(['not.a.setting']),
  'unknownSettings reports key not in schema'
)
assert(
  JSON.stringify(missingApplies(['sync.startAtLogin', 'sync.backgroundSync'], new Set(['sync.startAtLogin']))) ===
    JSON.stringify(['sync.backgroundSync']),
  'missingApplies reports unregistered applies'
)
assert(JSON.stringify(missingApplies([], new Set())) === JSON.stringify([]), 'missingApplies empty lists')

// settings schema: valid, every entry has a human label, help and control
settingsRegistrySchema.parse(settingsSchema)
for (const e of Object.values(settingsSchema)) {
  assert(e.label && e.description && e.control, 'setting has label, help and control: ' + e.key)
  if (e.type === 'enum') {
    assert(
      Object.keys(e.optionLabels || {})
        .sort()
        .join() === [...e.options].sort().join(),
      'enum has a human label per option: ' + e.key
    )
    assert(isValidSettingValue(e, e.default), 'default valid: ' + e.key)
    assert(!isValidSettingValue(e, '__nope__'), 'rejects unknown option: ' + e.key)
  }
}
for (const gone of [
  'appearance.layout',
  'appearance.sidebarWidth',
  'appearance.zoom',
  'appearance.density',
  'storage.cacheLimitGb',
  'advanced.safeMode'
]) {
  assert(!(gone in settingsSchema), 'removed setting is gone: ' + gone)
}
assert(settingsFor('desktop').length >= 8, 'desktop shows at least 8 settings')
assert(!settingsFor('desktop').some((e) => e.key === 'sync.backgroundSync'), 'background sync is not shown on desktop')

// spell check (add-spell-check): the toggle is shown on both platforms; the languages list is desktop-only and device-scoped
{
  const spell = settingsSchema['editor.spellCheck']
  assert(
    spell.platforms.includes('desktop') && spell.platforms.includes('mobile'),
    'spell check is shown on desktop and mobile'
  )
  assert(
    settingsFor('mobile').some((e) => e.key === 'editor.spellCheck'),
    'mobile shows spell check'
  )
  const langs = settingsSchema['editor.spellLanguages']
  assert(langs.type === 'stringList' && langs.scope === 'device', 'spellLanguages is a device-scoped string list')
  assert(JSON.stringify(langs.platforms) === JSON.stringify(['desktop']), 'spellLanguages is desktop only')
  assert(
    Array.isArray(langs.default) && langs.default.length === 0,
    'spellLanguages defaults to the system language ([])'
  )
  assert(!settingsFor('mobile').some((e) => e.key === 'editor.spellLanguages'), 'mobile does not show spellLanguages')
  assert(
    isValidSettingValue(langs, []) && isValidSettingValue(langs, ['en-US', 'de-DE']),
    'spellLanguages accepts string lists'
  )
  assert(
    !isValidSettingValue(langs, 'en-US') && !isValidSettingValue(langs, [1]) && !isValidSettingValue(langs, ['']),
    'spellLanguages rejects non-lists and bad items'
  )
}

console.log('shared tests OK')
