// Command registry — the single source of truth for every action the app can
// run. A command declares its id, title, aliases,
// icon name, default shortcut, the platforms it is available on and a `when`
// condition. Desktop and mobile register handlers for the commands they
// implement; the coverage tests fail when a command has no handler on a
// platform where it is marked available, when a shortcut points at an unknown
// or unavailable command, or when a UI control references an unknown id.
//
// This module is data + pure helpers only (no DOM / React / React Native).
// The desktop runtime (handler registry, keymap) lives in
// apps/desktop/src/commands.ts and imports this list; it does not mirror it.
//
// `platforms: []` means "not available anywhere yet": the command is declared
// so its id and intended shortcut are reserved, but no palette entry or
// shortcut is generated until a platform lists it.

export type CommandPlatform = 'desktop' | 'mobile'

/**
 * Conditions a command needs before it is offered (palette) or runs from a
 * shortcut. Evaluated by the host against its current state.
 *  - space:        a space is open
 *  - note:         a note is open
 *  - editable:     a note is open, writable and not in Reading mode
 *  - navBack/Forward: there is a note to go back / forward to
 *  - spaceAdmin:   the person is an admin of the open space
 */
export type CommandWhen = 'space' | 'note' | 'editable' | 'navBack' | 'navForward' | 'spaceAdmin'

export type CommandCategory = 'Notes' | 'Spaces' | 'General' | 'Editor' | 'Layout' | 'Navigation' | 'Tabs'

export type CommandId =
  | 'note.new'
  | 'folder.new'
  | 'note.pin'
  | 'note.rename'
  | 'note.move'
  | 'note.delete'
  | 'note.history'
  | 'note.export'
  | 'palette.open'
  | 'quick.open'
  | 'search.full'
  | 'settings.open'
  | 'profile.open'
  | 'mode.live'
  | 'mode.source'
  | 'editor.toggleFocus'
  | 'editor.toggleTypewriter'
  | 'mode.reading'
  | 'sidebar.toggle'
  | 'layout.three'
  | 'layout.two'
  | 'layout.focus'
  | 'space.new'
  | 'space.share'
  | 'space.join'
  | 'space.leave'
  | 'space.delete'
  | 'space.settings'
  | 'members.open'
  | 'attachments.open'
  | 'fmt.bold'
  | 'fmt.italic'
  | 'fmt.strike'
  | 'fmt.highlight'
  | 'fmt.code'
  | 'fmt.h1'
  | 'fmt.h2'
  | 'fmt.h3'
  | 'task.toggle'
  | 'nav.back'
  | 'nav.forward'
  | 'tab.new'
  | 'tab.close'
  | 'tab.next'
  | 'tab.previous'
  | 'tab.1'
  | 'tab.2'
  | 'tab.3'
  | 'tab.4'
  | 'tab.5'
  | 'tab.6'
  | 'tab.7'
  | 'tab.8'
  | 'tab.9'
  | 'tab.closeOthers'
  | 'tab.closeRight'
  | 'panel.right'
  | 'split.toggle'
  | 'note.saveVersion'
  | 'daily.open'
  | 'backup.now'
  | 'backup.open'
  | 'backup.restore'
  | 'ui.gallery'
  | 'theme.change'

export interface Command {
  id: CommandId
  title: string
  /** Extra words for fuzzy matching. */
  aliases?: string[]
  /** Icon name (lucide-style, kebab-case); each platform maps it to its icon set. */
  icon?: string
  /** Default keyboard shortcut (normalized form, e.g. "Ctrl+N"), if any. */
  shortcut?: string
  /** Shortcut-list grouping. */
  category: CommandCategory
  /** Platforms the command is available on. Defaults to both; [] = not yet available. */
  platforms?: CommandPlatform[]
  /** Condition for the command to be offered / run. Omitted = always. */
  when?: CommandWhen
  /** Developer tool: offered only by development builds (see `commandsFor`). */
  devOnly?: boolean
}

const DESKTOP: CommandPlatform[] = ['desktop']
const NONE: CommandPlatform[] = []

export const COMMANDS: Command[] = [
  { id: 'note.new', title: 'New note', icon: 'file-plus', shortcut: 'Ctrl+N', category: 'Notes', when: 'space' },
  {
    id: 'folder.new',
    title: 'New folder',
    icon: 'folder-plus',
    shortcut: 'Ctrl+Shift+N',
    category: 'Notes',
    when: 'space'
  },
  {
    id: 'note.pin',
    title: 'Pin note',
    icon: 'pin',
    shortcut: 'Ctrl+P',
    aliases: ['unpin', 'pin'],
    category: 'Notes',
    when: 'note'
  },
  { id: 'note.rename', title: 'Rename note', icon: 'pencil', shortcut: 'F2', category: 'Notes', when: 'note' },
  { id: 'note.move', title: 'Move note to folder', icon: 'folder-input', category: 'Notes', when: 'note' },
  { id: 'note.delete', title: 'Delete note', icon: 'trash-2', shortcut: 'Del', category: 'Notes', when: 'note' },
  {
    id: 'note.history',
    title: 'History',
    icon: 'archive-restore',
    aliases: ['versions', 'revisions'],
    category: 'Notes',
    platforms: DESKTOP,
    when: 'note'
  },
  {
    id: 'note.export',
    title: 'Share or export…',
    icon: 'share-2',
    aliases: ['copy markdown', 'share as markdown', 'export as markdown', 'pdf', 'plain text'],
    category: 'Notes',
    platforms: DESKTOP,
    when: 'note'
  },
  { id: 'palette.open', title: 'Command palette', icon: 'command', shortcut: 'Ctrl+K', category: 'General' },
  { id: 'quick.open', title: 'Quick switcher', icon: 'file-text', shortcut: 'Ctrl+O', category: 'General' },
  {
    id: 'search.full',
    title: 'Search all notes',
    icon: 'search',
    shortcut: 'Ctrl+Shift+F',
    aliases: ['find', 'full text'],
    category: 'General',
    when: 'space'
  },
  {
    id: 'settings.open',
    title: 'Settings',
    icon: 'settings',
    shortcut: 'Ctrl+,',
    aliases: ['preferences', 'options'],
    category: 'General'
  },
  { id: 'profile.open', title: 'Profile', icon: 'circle-user', category: 'General', platforms: DESKTOP },
  { id: 'mode.live', title: 'Live mode', icon: 'pen-line', category: 'Editor', when: 'note' },
  { id: 'mode.source', title: 'Source mode', icon: 'code', shortcut: 'Ctrl+Shift+E', category: 'Editor', when: 'note' },
  {
    id: 'mode.reading',
    title: 'Toggle Reading mode',
    icon: 'book-open',
    shortcut: 'Ctrl+E',
    category: 'Editor',
    when: 'note'
  },
  {
    id: 'editor.toggleFocus',
    title: 'Toggle writing focus mode',
    icon: 'pen-line',
    shortcut: 'Ctrl+Alt+Shift+F',
    category: 'Editor',
    platforms: DESKTOP,
    when: 'note'
  },
  {
    id: 'editor.toggleTypewriter',
    title: 'Toggle typewriter scrolling',
    icon: 'pen-line',
    shortcut: 'Ctrl+Alt+T',
    category: 'Editor',
    platforms: DESKTOP,
    when: 'note'
  },
  { id: 'sidebar.toggle', title: 'Toggle sidebar', icon: 'panel-left', shortcut: 'Ctrl+\\', category: 'Layout' },
  // View menu. Focus is a toggle — Ctrl+. exits
  // back to the previous pane layout.
  {
    id: 'layout.three',
    title: 'View: three panes',
    icon: 'layout-template',
    aliases: ['layout', 'panes'],
    category: 'Layout',
    platforms: DESKTOP
  },
  {
    id: 'layout.two',
    title: 'View: two panes',
    icon: 'layout-template',
    aliases: ['layout', 'panes'],
    category: 'Layout',
    platforms: DESKTOP
  },
  {
    id: 'layout.focus',
    title: 'View: focus on the editor',
    icon: 'layout-template',
    shortcut: 'Ctrl+.',
    aliases: ['focus mode', 'zen', 'distraction free'],
    category: 'Layout',
    platforms: DESKTOP
  },
  {
    id: 'split.toggle',
    title: 'Split view',
    icon: 'columns-2',
    shortcut: 'Ctrl+Shift+O',
    aliases: ['side by side', 'two notes', 'open to the side'],
    category: 'Layout',
    platforms: DESKTOP,
    when: 'space'
  },
  { id: 'space.new', title: 'New space', icon: 'plus', category: 'Spaces' },
  { id: 'space.share', title: 'Share space', icon: 'share-2', category: 'Spaces', when: 'space' },
  {
    id: 'space.join',
    title: 'Join with invite code',
    icon: 'user-plus',
    aliases: ['invite', 'join space'],
    category: 'Spaces',
    platforms: DESKTOP
  },
  { id: 'space.leave', title: 'Leave space', icon: 'log-out', category: 'Spaces', platforms: DESKTOP, when: 'space' },
  {
    id: 'space.delete',
    title: 'Delete space',
    icon: 'trash-2',
    category: 'Spaces',
    platforms: DESKTOP,
    when: 'spaceAdmin'
  },
  // No space-settings screen exists on desktop yet (members and sharing have
  // their own commands), so it stays declared but unavailable.
  { id: 'space.settings', title: 'Space settings', icon: 'settings-2', category: 'Spaces', platforms: ['mobile'] },
  { id: 'members.open', title: 'Members', icon: 'users', category: 'Spaces', when: 'space' },
  { id: 'attachments.open', title: 'Attachments', icon: 'paperclip', category: 'Spaces', when: 'space' },
  // Git backup (desktop only; Android has no backup engine).
  {
    id: 'backup.now',
    title: 'Back up now',
    icon: 'cloud-upload',
    aliases: ['git backup', 'github backup'],
    category: 'General',
    platforms: DESKTOP
  },
  {
    id: 'backup.open',
    title: 'Open backup repository',
    icon: 'external-link',
    aliases: ['git backup', 'github'],
    category: 'General',
    platforms: DESKTOP
  },
  // Hidden design-system gallery (desktop only; also opens at #/__ui).
  {
    id: 'ui.gallery',
    title: 'Open UI gallery',
    icon: 'palette',
    aliases: ['design system', 'tokens', 'themes'],
    category: 'General',
    platforms: DESKTOP,
    devOnly: true
  },
  {
    id: 'theme.change',
    title: 'Change theme',
    icon: 'palette',
    shortcut: 'Ctrl+Shift+T',
    aliases: ['colour', 'appearance'],
    category: 'General',
    platforms: DESKTOP
  },
  {
    id: 'backup.restore',
    title: 'Restore from Git backup',
    icon: 'archive-restore',
    aliases: ['git backup', 'import backup'],
    category: 'General',
    platforms: DESKTOP
  },

  // Editor formatting: run against the open note's editor.
  {
    id: 'fmt.bold',
    title: 'Bold',
    icon: 'bold',
    shortcut: 'Ctrl+B',
    category: 'Editor',
    platforms: DESKTOP,
    when: 'editable'
  },
  {
    id: 'fmt.italic',
    title: 'Italic',
    icon: 'italic',
    shortcut: 'Ctrl+I',
    category: 'Editor',
    platforms: DESKTOP,
    when: 'editable'
  },
  {
    id: 'fmt.strike',
    title: 'Strikethrough',
    icon: 'strikethrough',
    shortcut: 'Ctrl+Shift+X',
    category: 'Editor',
    platforms: DESKTOP,
    when: 'editable'
  },
  {
    id: 'fmt.highlight',
    title: 'Highlight',
    icon: 'highlighter',
    shortcut: 'Ctrl+Shift+H',
    category: 'Editor',
    platforms: DESKTOP,
    when: 'editable'
  },
  {
    id: 'fmt.code',
    title: 'Code',
    icon: 'code-2',
    shortcut: 'Ctrl+Shift+C',
    aliases: ['inline code', 'code block'],
    category: 'Editor',
    platforms: DESKTOP,
    when: 'editable'
  },
  {
    id: 'fmt.h1',
    title: 'Heading 1',
    icon: 'heading-1',
    shortcut: 'Ctrl+Alt+1',
    category: 'Editor',
    platforms: DESKTOP,
    when: 'editable'
  },
  {
    id: 'fmt.h2',
    title: 'Heading 2',
    icon: 'heading-2',
    shortcut: 'Ctrl+Alt+2',
    category: 'Editor',
    platforms: DESKTOP,
    when: 'editable'
  },
  {
    id: 'fmt.h3',
    title: 'Heading 3',
    icon: 'heading-3',
    shortcut: 'Ctrl+Alt+3',
    category: 'Editor',
    platforms: DESKTOP,
    when: 'editable'
  },
  {
    id: 'task.toggle',
    title: 'Toggle task',
    icon: 'check-square',
    shortcut: 'Ctrl+L',
    aliases: ['checklist', 'todo'],
    category: 'Editor',
    platforms: DESKTOP,
    when: 'editable'
  },

  // Note navigation history.
  {
    id: 'nav.back',
    title: 'Go back',
    icon: 'arrow-left',
    shortcut: 'Alt+ArrowLeft',
    category: 'Navigation',
    platforms: DESKTOP,
    when: 'navBack'
  },
  {
    id: 'nav.forward',
    title: 'Go forward',
    icon: 'arrow-right',
    shortcut: 'Alt+ArrowRight',
    category: 'Navigation',
    platforms: DESKTOP,
    when: 'navForward'
  },

  // Tab strip (desktop only).
  {
    id: 'tab.new',
    title: 'New tab',
    icon: 'file-plus',
    shortcut: 'Ctrl+T',
    category: 'Tabs',
    platforms: DESKTOP,
    when: 'space'
  },
  {
    id: 'tab.close',
    title: 'Close tab',
    icon: 'x',
    shortcut: 'Ctrl+W',
    category: 'Tabs',
    platforms: DESKTOP,
    when: 'note'
  },
  {
    id: 'tab.next',
    title: 'Next tab',
    icon: 'chevron-right',
    shortcut: 'Ctrl+Tab',
    category: 'Tabs',
    platforms: DESKTOP,
    when: 'note'
  },
  {
    id: 'tab.previous',
    title: 'Previous tab',
    icon: 'chevron-left',
    shortcut: 'Ctrl+Shift+Tab',
    category: 'Tabs',
    platforms: DESKTOP,
    when: 'note'
  },
  { id: 'tab.1', title: 'Go to first tab', shortcut: 'Ctrl+1', category: 'Tabs', platforms: DESKTOP, when: 'note' },
  { id: 'tab.2', title: 'Go to tab 2', shortcut: 'Ctrl+2', category: 'Tabs', platforms: DESKTOP, when: 'note' },
  { id: 'tab.3', title: 'Go to tab 3', shortcut: 'Ctrl+3', category: 'Tabs', platforms: DESKTOP, when: 'note' },
  { id: 'tab.4', title: 'Go to tab 4', shortcut: 'Ctrl+4', category: 'Tabs', platforms: DESKTOP, when: 'note' },
  { id: 'tab.5', title: 'Go to tab 5', shortcut: 'Ctrl+5', category: 'Tabs', platforms: DESKTOP, when: 'note' },
  { id: 'tab.6', title: 'Go to tab 6', shortcut: 'Ctrl+6', category: 'Tabs', platforms: DESKTOP, when: 'note' },
  { id: 'tab.7', title: 'Go to tab 7', shortcut: 'Ctrl+7', category: 'Tabs', platforms: DESKTOP, when: 'note' },
  { id: 'tab.8', title: 'Go to tab 8', shortcut: 'Ctrl+8', category: 'Tabs', platforms: DESKTOP, when: 'note' },
  { id: 'tab.9', title: 'Go to last tab', shortcut: 'Ctrl+9', category: 'Tabs', platforms: DESKTOP, when: 'note' },
  { id: 'tab.closeOthers', title: 'Close other tabs', icon: 'x', category: 'Tabs', platforms: DESKTOP, when: 'note' },
  {
    id: 'tab.closeRight',
    title: 'Close tabs to the right',
    icon: 'x',
    category: 'Tabs',
    platforms: DESKTOP,
    when: 'note'
  },
  {
    id: 'panel.right',
    title: 'Toggle right panel',
    icon: 'panel-right',
    shortcut: 'Ctrl+Shift+R',
    category: 'Layout',
    platforms: DESKTOP,
    when: 'note'
  },
  { id: 'note.saveVersion', title: 'Save version', shortcut: 'Ctrl+Shift+S', category: 'Notes', platforms: NONE },
  {
    id: 'daily.open',
    title: 'Daily note',
    icon: 'calendar-days',
    shortcut: 'Ctrl+Shift+D',
    category: 'Notes',
    platforms: DESKTOP,
    when: 'space'
  }
]

/** True when the command is available on `platform` (platforms defaults to both). */
export function isAvailableOn(command: Command, platform: CommandPlatform): boolean {
  return !command.platforms || command.platforms.includes(platform)
}

/**
 * Commands available on a platform. Developer-only commands (`devOnly`) are
 * left out unless `includeDevOnly` is true, so a caller that forgets the flag
 * gets the production list.
 */
export function commandsFor(platform: CommandPlatform, includeDevOnly = false): Command[] {
  return COMMANDS.filter((c) => isAvailableOn(c, platform) && (includeDevOnly || !c.devOnly))
}

export function getCommand(id: string): Command | undefined {
  return COMMANDS.find((c) => c.id === id)
}

/**
 * Command ids in `commands` whose id is not in `handled`. Pure, so both the
 * desktop and mobile coverage tests (and a static checker) can reuse it.
 */
export function missingHandlers(commands: Command[], handled: ReadonlySet<string>): string[] {
  return commands.filter((c) => !handled.has(c.id)).map((c) => c.id)
}

/** Every command id, in declaration order. */
export function commandIds(): CommandId[] {
  return COMMANDS.map((c) => c.id)
}
