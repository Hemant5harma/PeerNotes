// Desktop command runtime.
//
// The desktop runtime imports the shared list and adds the AI writing commands,
// handler registry, `when` context and keymap.
// Toolbar buttons, context menus, the palette and the keyboard handler all go
// through run(commandId), so a control cannot exist without a handler.

import {
  COMMANDS,
  commandsFor,
  getCommand as getSharedCommand,
  type Command as SharedCommand,
  type CommandId as SharedCommandId,
  type CommandWhen
} from '@peernotes/shared/commands'
import { normalizeKey } from './shortcuts'
import { aiActions, type AiAction } from '@peernotes/shared/ai-actions'
import { writingActions } from './screens/ai/ai-writing'

type WritingCommandId = 'aiWriting.open' | `aiWriting.${AiAction}`
export type CommandId = SharedCommandId | WritingCommandId
export type Command = Omit<SharedCommand, 'id'> & { id: CommandId }
export { COMMANDS }
export type { CommandWhen }

export const WRITING_COMMANDS: Command[] = [
  {
    id: 'aiWriting.open',
    title: 'AI writing',
    icon: 'sparkles',
    category: 'Notes',
    when: 'note',
    shortcut: 'Ctrl+Shift+Y'
  },
  ...Object.values(aiActions).map(({ id, label }): Command => ({
    id: `aiWriting.${id}`,
    title: label,
    icon: 'sparkles',
    category: 'Notes',
    when: 'note',
    aliases: ['AI writing']
  }))
]

export function getCommand(id: string): Command | undefined {
  return getSharedCommand(id) ?? WRITING_COMMANDS.find((item) => item.id === id)
}

/**
 * True in a development build (Vite replaces `import.meta.env.DEV` at build
 * time). Under plain Node, as in the unit tests, there is no `import.meta.env`,
 * so this is false, the same as a production build.
 */
export function isDevBuild(): boolean {
  return import.meta.env?.DEV === true
}

/**
 * Commands the shared list marks as available on desktop. Developer-only
 * commands (the UI gallery) are included only in a development build, so they
 * are absent from the palette, the keymap and `run()` in production.
 */
export function desktopCommands(includeDevOnly: boolean = isDevBuild()): Command[] {
  return [...commandsFor('desktop', includeDevOnly), ...WRITING_COMMANDS]
}

// --- handlers ---------------------------------------------------------------

const handlers = new Map<CommandId, () => void>()

/** Register (or replace) the handler for a command. */
export function registerCommand(id: CommandId, handler: () => void): void {
  handlers.set(id, handler)
}

export function hasHandler(id: string): boolean {
  return handlers.has(id as CommandId)
}

/** Desktop-available command ids that have no registered handler (dead commands). */
export function missingHandlers(): CommandId[] {
  return desktopCommands()
    .filter((c) => !handlers.has(c.id))
    .map((c) => c.id)
}

// --- `when` context -----------------------------------------------------------

export type CommandContext = Record<CommandWhen, boolean> & {
  spaceOwner?: boolean
  sharedSpace?: boolean
  writable?: boolean
  reading?: boolean
  handwritten?: boolean
  aiSelection?: boolean
}

let context: CommandContext = {
  space: false,
  note: false,
  editable: false,
  navBack: false,
  navForward: false,
  spaceAdmin: false
}

/** The host (App) publishes its current state here on every render. */
export function setCommandContext(next: CommandContext): void {
  context = next
}

export function getCommandContext(): CommandContext {
  return context
}

export function whenSatisfied(command: Command, ctx: CommandContext = context): boolean {
  // The desktop ink reader has no text editor. Keep note management available.
  if (ctx.handwritten && (command.category === 'Editor' || command.id.startsWith('aiWriting.'))) return false
  if (command.id === 'aiWriting.open' && ctx.writable === false) return false
  if (
    command.id.startsWith('aiWriting.') &&
    command.id !== 'aiWriting.open' &&
    !writingActions(ctx.aiSelection === true).some((action) => command.id === 'aiWriting.' + action)
  )
    return false
  return !command.when || ctx[command.when]
}

const spaceMutations = new Set<CommandId>([
  'note.new',
  'folder.new',
  'note.pin',
  'note.rename',
  'note.move',
  'note.delete',
  'tab.new',
  'daily.open'
])

/** Commands to offer in the palette: desktop, handled, and `when` satisfied. */
export function availableCommands(ctx: CommandContext = context): Command[] {
  return desktopCommands().filter((c) => {
    if (ctx.writable === false && spaceMutations.has(c.id)) return false
    if (ctx.reading && (c.id === 'editor.toggleFocus' || c.id === 'editor.toggleTypewriter')) return false
    if (['space.share', 'members.open', 'space.delete', 'space.leave'].includes(c.id) && ctx.sharedSpace === false)
      return false
    if (c.id === 'space.delete' && !ctx.spaceOwner) return false
    if (c.id === 'space.leave' && ctx.spaceOwner) return false
    return handlers.has(c.id) && whenSatisfied(c, ctx)
  })
}

// --- running --------------------------------------------------------------------

/**
 * Run a command by id. Unknown ids, unavailable commands, commands whose `when`
 * is not satisfied and commands without a handler do nothing and return false.
 * `ignoreWhen` is for context menus, which act on the row that was clicked
 * rather than on the open note.
 */
export function run(id: CommandId, opts: { ignoreWhen?: boolean } = {}): boolean {
  const command = getCommand(id)
  if (!command) return false
  if (!desktopCommands().includes(command)) return false
  if (!opts.ignoreWhen && !whenSatisfied(command)) return false
  const handler = handlers.get(id)
  if (!handler) return false
  handler()
  return true
}

/** Same as run(); kept for call sites that read better with the longer name. */
export const runCommand = run

// --- keyboard -------------------------------------------------------------------

/** Normalized shortcut chord -> command id, for desktop-available commands only. */
export function buildKeymap(mac: boolean = isMacPlatform()): Map<string, CommandId> {
  const map = new Map<string, CommandId>()
  for (const command of desktopCommands()) {
    const shortcut = shortcutLabel(command.id, mac)
    if (shortcut) map.set(normalizeKey(shortcut), command.id)
  }
  return map
}

/** True on macOS, where Cmd plays the role that Ctrl has in the shortcut registry. */
export function isMacPlatform(): boolean {
  return typeof navigator !== 'undefined' && /^mac/i.test(navigator.platform ?? '')
}

/** "Ctrl+N" ("Cmd+N" on macOS) for a command, or '' when it has none (for tooltips and menus). */
export function shortcutLabel(id: CommandId, mac: boolean = isMacPlatform()): string {
  const shortcut = getCommand(id)?.shortcut ?? ''
  if (!mac) return shortcut
  if (id === 'nav.back' || id === 'nav.forward') return `Cmd+${shortcut}`
  return shortcut.replace(/\bCtrl\b/, 'Cmd')
}

export function settingShortcutLabel(key: string): string {
  return key === 'editor.focusMode' ? shortcutLabel('editor.toggleFocus') : ''
}

const KEY_ALIASES: Record<string, string> = {
  Delete: 'Del',
  Del: 'Del',
  Escape: 'Esc',
  Esc: 'Esc',
  ArrowUp: 'ArrowUp',
  ArrowDown: 'ArrowDown',
  ArrowLeft: 'ArrowLeft',
  ArrowRight: 'ArrowRight',
  ' ': 'Space'
}

const MODIFIER_KEYS = new Set(['Control', 'Shift', 'Alt', 'Meta'])

/**
 * Turn a keyboard event into a normalized chord ("Ctrl+N", "Del", ...), or null
 * when the event is not a usable shortcut (a lone modifier, or no key).
 */
export function chordForEvent(
  e: {
    ctrlKey?: boolean
    metaKey?: boolean
    shiftKey?: boolean
    altKey?: boolean
    key?: string
    code?: string
  },
  mac: boolean = isMacPlatform()
): string | null {
  const key = (e.key ?? '').trim()
  if (key === '' || MODIFIER_KEYS.has(key)) return null

  if (mac && e.ctrlKey) return null
  const parts: string[] = []
  if (e.ctrlKey) parts.push('Ctrl')
  if (e.metaKey) parts.push('Cmd')
  if (e.altKey) parts.push('Alt')
  if (e.shiftKey) parts.push('Shift')

  // With Ctrl+Alt (or Alt alone) some layouts change `key`; digits are matched
  // by physical key so Ctrl+Alt+1 works everywhere.
  let main = KEY_ALIASES[key] ?? (key.length === 1 ? key.toUpperCase() : key)
  if (e.altKey && e.code && /^Digit[0-9]$/.test(e.code)) main = e.code.slice(5)
  // Option+Shift can change the character in the Writing Focus chord.
  if (e.altKey && (mac ? e.metaKey : e.ctrlKey) && e.code === 'KeyF' && e.shiftKey) main = 'F'
  parts.push(main)
  return parts.join('+')
}
