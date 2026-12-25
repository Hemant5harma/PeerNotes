import { DEFAULT_KEYBOARD_TOOLS } from '@peernotes/shared/format-toolbar'
import { decodeTheme } from './custom-theme'
// @peernotes/shared — settings registry schema.
//
// One schema drives everything: the Settings UI is generated from it (search
// box + categories), values are validated against it (sync, storage, MCP),
// and MCP reads the same definitions. Scope: 'synced' settings live in the
// Personal space and follow the user across devices; 'device' settings stay
// on this device only. `mcp` controls whether the MCP server may read
// ('read'), read and write ('write'), or never see ('hidden') the setting.

import { z } from 'zod'
import { accentIds, fontIds, themeFamilyIds, themeFamilyLabels, themeModeSettings } from './tokens'

/** Platforms that show (and therefore must apply) a setting. */
export const settingPlatforms = ['desktop', 'mobile'] as const
export type SettingPlatform = (typeof settingPlatforms)[number]

/** How the Settings UI renders a setting. */
export const settingControls = ['segmented', 'cards', 'toggle', 'dots', 'multiselect', 'stepper'] as const

const entryBase = {
  /** Setting identifier; matches the entry's key in the registry. */
  key: z.string().min(1),
  /** Where the value is stored (synced = Personal space; device = this device). */
  scope: z.enum(['synced', 'device']),
  /** Settings-UI section. */
  category: z.string().min(1),
  /** Short user-facing label. */
  label: z.string().min(1),
  /** One-line help text shown under the label. */
  description: z.string(),
  /**
   * Platforms that SHOW this setting (and so must register an apply for it).
   * [] = declared but not shown anywhere yet.
   */
  platforms: z.array(z.enum(settingPlatforms)).readonly(),
  /** Control used to render it. */
  control: z.enum(settingControls),
  /** Human labels for enum options (never show the raw option value). */
  optionLabels: z.record(z.string(), z.string()).optional(),
  /** Whether the MCP server may read/write this setting. */
  mcp: z.enum(['read', 'write', 'hidden'])
}

/**
 * A single settings entry. `default` is validated against `type`
 * (and, for enums, must be one of `options`).
 */
export const settingEntrySchema = z.discriminatedUnion('type', [
  z.object({ ...entryBase, type: z.literal('boolean'), default: z.boolean() }),
  z
    .object({
      ...entryBase,
      type: z.literal('number'),
      default: z.number(),
      min: z.number().optional(),
      max: z.number().optional(),
      allowedValues: z.array(z.number()).nonempty().readonly().optional()
    })
    .refine((e) => e.min === undefined || e.max === undefined || e.max >= e.min, {
      message: 'max must be >= min'
    })
    .refine((e) => e.allowedValues === undefined || e.allowedValues.includes(e.default), {
      message: 'default must be one of allowedValues'
    }),
  z.object({ ...entryBase, type: z.literal('string'), default: z.string() }),
  z.object({ ...entryBase, type: z.literal('stringList'), default: z.array(z.string()).readonly() }),
  z
    .object({
      ...entryBase,
      type: z.literal('enum'),
      default: z.string(),
      options: z.array(z.string().min(1)).readonly()
    })
    .refine((e) => e.options.includes(e.default), {
      message: 'default must be one of options'
    }),
  z.object({ ...entryBase, type: z.literal('font'), default: z.enum(fontIds) }),
  z.object({ ...entryBase, type: z.literal('accent'), default: z.enum(accentIds) })
])

export type SettingEntry = z.infer<typeof settingEntrySchema>

/** The settings registry: setting key → entry. */
export type SettingsSchema = Record<string, SettingEntry>

/** Validates a whole registry, including that each entry's `key` matches its position. */
export const settingsRegistrySchema = z
  .record(z.string(), settingEntrySchema)
  .refine((registry) => Object.entries(registry).every(([key, entry]) => entry.key === key), {
    message: 'entry.key must match its registry key'
  })

/**
 * The settings schema. Rule: a setting exists only if changing it
 * visibly does something, immediately. Each entry says which platforms SHOW
 * it; every platform must register an `apply` for every key it shows (the
 * coverage tests compare this list with the registered appliers).
 *
 * Dropped from the earlier 22-key schema: layout (View menu), sidebar width
 * (drag only), zoom and density (cut), cache limit (app-managed), safe mode
 * (replaced by the web-images switch), editor font/size/line height/width
 * (replaced by the four Appearance controls), smart quotes and auto-pair
 * brackets (not wired yet), daily-note/template/shortcut keys (come back with
 * their screens). Old stored values for removed keys are ignored.
 */
export const settingsSchema = {
  'appearance.theme': {
    key: 'appearance.theme',
    type: 'enum',
    default: 'default',
    options: themeFamilyIds,
    optionLabels: themeFamilyLabels,
    control: 'cards',
    platforms: ['desktop', 'mobile'],
    scope: 'synced',
    category: 'Appearance',
    label: 'Theme',
    description: 'Colours for the whole app.',
    mcp: 'write'
  },
  'appearance.mode': {
    key: 'appearance.mode',
    type: 'enum',
    default: 'system',
    options: themeModeSettings,
    optionLabels: { system: 'Match system', light: 'Light', dark: 'Dark' },
    control: 'segmented',
    platforms: ['desktop', 'mobile'],
    scope: 'synced',
    category: 'Appearance',
    label: 'Mode',
    description: 'Light, dark, or follow the system.',
    mcp: 'write'
  },
  'appearance.accent': {
    key: 'appearance.accent',
    type: 'enum',
    default: 'teal',
    options: ['teal', 'iris', 'plum', 'graphite'],
    optionLabels: { teal: 'Teal', iris: 'Iris', plum: 'Plum', graphite: 'Graphite' },
    control: 'dots',
    platforms: ['desktop'],
    scope: 'synced',
    category: 'Appearance',
    label: 'Accent colour',
    description: 'Used for buttons, links and highlights.',
    mcp: 'write'
  },
  'appearance.reduceMotion': {
    key: 'appearance.reduceMotion',
    type: 'boolean',
    default: false,
    control: 'toggle',
    platforms: ['desktop', 'mobile'],
    scope: 'device',
    category: 'Appearance',
    label: 'Reduce motion',
    description: 'Minimise transitions on this device. System reduced motion always takes priority.',
    mcp: 'hidden'
  },
  'appearance.textSize': {
    key: 'appearance.textSize',
    type: 'enum',
    default: 'm',
    options: ['s', 'm', 'l', 'xl'],
    optionLabels: { s: 'S', m: 'M', l: 'L', xl: 'XL' },
    control: 'segmented',
    platforms: ['desktop'],
    scope: 'synced',
    category: 'Appearance',
    label: 'Text size',
    description: 'Makes the editor and the rest of the app larger or smaller.',
    mcp: 'write'
  },
  'appearance.mobileTextSize': {
    key: 'appearance.mobileTextSize',
    type: 'number',
    default: 17,
    allowedValues: [14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24],
    control: 'stepper',
    platforms: ['mobile'],
    scope: 'device',
    category: 'Appearance',
    label: 'Text size',
    description: 'Changes the size of text in your notes.',
    mcp: 'write'
  },
  'appearance.writingFont': {
    key: 'appearance.writingFont',
    type: 'enum',
    default: 'serif',
    options: ['serif', 'sans', 'mono'],
    optionLabels: { serif: 'Serif', sans: 'Sans', mono: 'Mono' },
    control: 'cards',
    platforms: ['desktop', 'mobile'],
    scope: 'synced',
    category: 'Appearance',
    label: 'Writing font',
    description: 'The font your notes are written in.',
    mcp: 'write'
  },
  'appearance.lineSpacing': {
    key: 'appearance.lineSpacing',
    type: 'number',
    default: 1.6,
    allowedValues: [1.3, 1.4, 1.5, 1.6, 1.7, 1.8, 1.9, 2],
    control: 'stepper',
    platforms: ['desktop', 'mobile'],
    scope: 'device',
    category: 'Appearance',
    label: 'Line spacing',
    description: 'Changes the space between lines in your notes.',
    mcp: 'write'
  },
  'appearance.margins': {
    key: 'appearance.margins',
    type: 'number',
    default: 16,
    allowedValues: [12, 16, 20, 24, 32],
    control: 'stepper',
    platforms: ['desktop', 'mobile'],
    scope: 'device',
    category: 'Appearance',
    label: 'Margins',
    description: 'Changes the space on either side of your notes.',
    mcp: 'write'
  },
  'appearance.lineWidth': {
    key: 'appearance.lineWidth',
    type: 'enum',
    default: 'narrow',
    options: ['narrow', 'wide'],
    optionLabels: { narrow: 'Narrow', wide: 'Wide' },
    control: 'segmented',
    platforms: ['desktop'],
    scope: 'synced',
    category: 'Appearance',
    label: 'Line width',
    description: 'How wide a line of text can get in the editor.',
    mcp: 'write'
  },
  'editor.openIn': {
    key: 'editor.openIn',
    type: 'enum',
    default: 'live',
    options: ['live', 'source'],
    optionLabels: { live: 'Live', source: 'Source' },
    control: 'segmented',
    platforms: ['desktop'],
    scope: 'synced',
    category: 'Editor',
    label: 'Default editing view',
    description: 'How a note looks when you open it.',
    mcp: 'write'
  },
  'editor.toolbar': {
    key: 'editor.toolbar',
    type: 'boolean',
    default: true,
    control: 'toggle',
    platforms: ['desktop'],
    scope: 'synced',
    category: 'Editor',
    label: 'Show formatting toolbar',
    description: 'Show a formatting bar above the editor (hidden in Reading mode).',
    mcp: 'write'
  },
  'editor.spellCheck': {
    key: 'editor.spellCheck',
    type: 'boolean',
    default: true,
    control: 'toggle',
    platforms: ['desktop', 'mobile'],
    scope: 'synced',
    category: 'Editor',
    label: 'Spell check',
    description: 'Underline misspelled words while you type.',
    mcp: 'write'
  },
  'editor.typewriterScrolling': {
    key: 'editor.typewriterScrolling',
    type: 'boolean',
    default: false,
    control: 'toggle',
    platforms: ['desktop', 'mobile'],
    scope: 'device',
    category: 'Editor',
    label: 'Typewriter scrolling',
    description: 'Keep the current line near the centre.',
    mcp: 'write'
  },
  'editor.newNote': {
    key: 'editor.newNote',
    type: 'enum',
    default: 'note',
    options: ['note', 'ink', 'ask'],
    optionLabels: { note: 'Text', ink: 'Handwritten', ask: 'Ask' },
    control: 'segmented',
    platforms: ['mobile'],
    scope: 'device',
    category: 'Editor',
    label: 'Default new note',
    description: 'Choose what opens when you tap New note on this device.',
    mcp: 'hidden'
  },
  'editor.defaultView': {
    key: 'editor.defaultView',
    type: 'enum',
    default: 'live',
    options: ['live', 'reading'],
    optionLabels: { live: 'Live', reading: 'Reading' },
    control: 'segmented',
    platforms: ['mobile'],
    scope: 'device',
    category: 'Editor',
    label: 'Default view',
    description: 'How a note looks when you open it.',
    mcp: 'write'
  },
  'editor.keyboardTools': {
    key: 'editor.keyboardTools',
    type: 'stringList',
    default: [...DEFAULT_KEYBOARD_TOOLS],
    control: 'multiselect',
    platforms: ['mobile'],
    scope: 'device',
    category: 'Editor',
    label: 'Keyboard toolbar',
    description: 'Reorder or hide tools',
    mcp: 'write'
  },
  'editor.focusMode': {
    key: 'editor.focusMode',
    type: 'boolean',
    default: false,
    control: 'toggle',
    platforms: ['desktop', 'mobile'],
    scope: 'device',
    category: 'Editor',
    label: 'Focus mode',
    description: 'Dim the rest of the note while you write.',
    mcp: 'write'
  },
  'editor.focusUnit': {
    key: 'editor.focusUnit',
    type: 'enum',
    default: 'paragraph',
    options: ['paragraph', 'sentence'],
    optionLabels: { paragraph: 'Paragraph', sentence: 'Sentence' },
    control: 'segmented',
    platforms: ['desktop'],
    scope: 'device',
    category: 'Editor',
    label: 'Focus on',
    description: 'Choose what stays undimmed when Focus mode is on.',
    mcp: 'write'
  },
  'editor.showCursors': {
    key: 'editor.showCursors',
    type: 'boolean',
    default: true,
    control: 'toggle',
    platforms: ['desktop', 'mobile'],
    scope: 'device',
    category: 'Editor',
    label: "Show other people's cursors",
    description: 'Show live cursors and selections for other people editing this note.',
    mcp: 'write'
  },
  'editor.spellLanguages': {
    key: 'editor.spellLanguages',
    type: 'stringList',
    default: [],
    control: 'multiselect',
    platforms: ['desktop'],
    scope: 'device',
    category: 'Editor',
    label: 'Spelling languages',
    description: 'Languages used to check spelling on this device.',
    // Language codes depend on this machine's spell checker, so MCP never sees them.
    mcp: 'hidden'
  },
  'editor.originalImages': {
    key: 'editor.originalImages',
    type: 'boolean',
    default: false,
    control: 'toggle',
    platforms: ['desktop', 'mobile'],
    scope: 'synced',
    category: 'Editor',
    label: 'Keep original image quality',
    description: 'Don\u2019t shrink large photos when adding them.',
    mcp: 'write'
  },
  'notes.confirmDelete': {
    key: 'notes.confirmDelete',
    type: 'boolean',
    default: true,
    control: 'toggle',
    platforms: ['desktop', 'mobile'],
    scope: 'synced',
    category: 'Editor',
    label: 'Confirm before deleting notes',
    description:
      'Ask for confirmation before a note is deleted. Turn off to delete without asking (Undo still appears).',
    mcp: 'write'
  },
  'sync.startAtLogin': {
    key: 'sync.startAtLogin',
    type: 'boolean',
    default: false,
    control: 'toggle',
    platforms: ['desktop'],
    scope: 'device',
    category: 'Devices & sync',
    label: 'Start PeerNotes when I log in',
    description: 'Keeps your notes syncing in the background after you sign in.',
    mcp: 'write'
  },
  'sync.backgroundSync': {
    key: 'sync.backgroundSync',
    type: 'boolean',
    default: true,
    control: 'toggle',
    platforms: ['mobile'],
    scope: 'device',
    category: 'Devices & sync',
    label: 'Keep syncing in the background',
    description: 'Keep syncing while the app is closed.',
    mcp: 'read'
  },
  'beta.penDrawing': {
    key: 'beta.penDrawing',
    type: 'boolean',
    default: false,
    control: 'toggle',
    platforms: ['mobile'],
    scope: 'device',
    category: 'Beta',
    label: 'Pen drawing (beta)',
    description: 'Draw in notes with a pen or your finger.',
    mcp: 'hidden'
  },
  'privacy.webImages': {
    key: 'privacy.webImages',
    type: 'boolean',
    default: false,
    control: 'toggle',
    platforms: ['desktop', 'mobile'],
    scope: 'device',
    category: 'Privacy',
    label: 'Show images from web links',
    description: 'Off by default: loading a web image tells its website that you opened the note.',
    mcp: 'write'
  }
} as const satisfies SettingsSchema

/** Settings shown on `platform`, in schema order. */
export function settingsFor(platform: SettingPlatform, schema: SettingsSchema = settingsSchema): SettingEntry[] {
  return Object.values(schema)
    .filter((entry) => entry.platforms.includes(platform))
    .map((entry) =>
      // Mobile stores settings locally; the desktop retains the registry scope.
      platform === 'mobile' && entry.key === 'appearance.writingFont' ? { ...entry, scope: 'device' } : entry
    )
}

/**
 * True when `value` is acceptable for `entry` (right type; enums must be one
 * of the options). Used to ignore stale or corrupt stored values.
 */
export function isValidSettingValue(entry: SettingEntry, value: unknown): boolean {
  switch (entry.type) {
    case 'boolean':
      return typeof value === 'boolean'
    case 'number':
      return (
        typeof value === 'number' &&
        Number.isFinite(value) &&
        (entry.min === undefined || value >= entry.min) &&
        (entry.max === undefined || value <= entry.max) &&
        (entry.allowedValues === undefined || entry.allowedValues.includes(value))
      )
    case 'enum':
      if (entry.key === 'appearance.theme' && decodeTheme(value)) return true
      return typeof value === 'string' && (entry.options as readonly string[]).includes(value)
    case 'font':
      return typeof value === 'string' && (fontIds as readonly string[]).includes(value)
    case 'accent':
      return typeof value === 'string' && (accentIds as readonly string[]).includes(value)
    case 'stringList':
      return Array.isArray(value) && value.every((v) => typeof v === 'string' && v.length > 0)
    case 'string':
    default:
      return typeof value === 'string'
  }
}

/** Defaults for every setting: `{ [key]: entry.default }`. */
export function defaultSettings<S extends SettingsSchema>(schema: S): { [K in keyof S]: S[K]['default'] } {
  const defaults: Record<string, unknown> = {}
  for (const entry of Object.values(schema)) {
    defaults[entry.key] = entry.default
  }
  return defaults as { [K in keyof S]: S[K]['default'] }
}

/** Shown setting keys that are not present in the schema. */
export function unknownSettings(shown: readonly string[], schema: SettingsSchema): string[] {
  return shown.filter((k) => !(k in schema))
}

/** Shown setting keys that have no registered apply handler. */
export function missingApplies(shown: readonly string[], applied: ReadonlySet<string>): string[] {
  return shown.filter((k) => !applied.has(k))
}
