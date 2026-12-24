import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Keyboard,
  Platform,
  ScrollView,
  Share,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  TouchableOpacity,
  View,
  type LayoutChangeEvent,
  type TouchableOpacityProps
} from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import {
  ArrowDown,
  ArrowUp,
  Bold,
  Check,
  CodeXml,
  ChevronDown,
  ChevronUp,
  CircleUserRound,
  Download,
  FileDown,
  FileText,
  Heading,
  Indent,
  Highlighter,
  Image,
  Info,
  Italic,
  KeyboardOff,
  Laptop,
  Link,
  List,
  ListChecks,
  ListOrdered,
  LockKeyhole,
  Minus,
  Palette,
  Outdent,
  Plus,
  Quote,
  Redo2,
  RefreshCw,
  Search,
  Shield,
  SquareCode,
  Strikethrough,
  TextCursorInput,
  Undo2,
  X
} from 'lucide-react-native'
import { accentIds, fontIds } from '@peernotes/shared/tokens'
import { settingsSchema, type SettingEntry } from '@peernotes/shared/settings'
import {
  cleanKeyboardTools,
  DEFAULT_KEYBOARD_TOOLS,
  KEYBOARD_TOOL_CHOICES,
  type KeyboardToolChoice
} from '@peernotes/shared/format-toolbar'
import {
  themeFamilyList,
  hasVariant,
  resolveVariant,
  resolveFamilyAccent,
  type ThemeFamilyId
} from '@peernotes/shared/palette'

import { useAccountStatus } from '../account'
import { isBackgroundSyncEnabled, onBackgroundSyncEnabledChanged } from '../foreground'
import { userMessage } from '../labels'
import { useNav, useBackHandler, type Route } from '../nav'
import { useSetting, useSettingsEntries, setSetting } from '../settings'
import { useTheme } from '../theme'
import { radii as corner, space, type as size, weight } from '../theme/tokens'
import { installedVersion, updates, updateResult, useUpdates } from '../updates'
import AccountSection, { accountRows, SettingsHeading, SettingsRow, SettingsHeader } from './AccountSection'
import { ProfileSyncRows, useProfileSync } from './Profile'
import { AiSettings } from '../ai/AiSettings'

const groups = [
  {
    name: 'Account',
    pages: [
      { id: 'profile', title: 'Profile', icon: CircleUserRound, keywords: 'Name, devices, sync status, recovery' },
      { id: 'account', title: 'Account & devices', icon: Laptop, keywords: 'Linked devices and recovery phrase' }
    ]
  },
  {
    name: 'Preferences',
    pages: [
      { id: 'appearance', title: 'Appearance', icon: Palette, keywords: '' },
      { id: 'editor', title: 'Editor', icon: TextCursorInput, keywords: '' },
      { id: 'ai', title: 'AI writing', icon: TextCursorInput, keywords: 'Provider, API key, model, Ollama' },
      {
        id: 'sync',
        title: 'Devices & sync',
        icon: RefreshCw,
        keywords: 'Background sync, your devices, sync by space'
      },
      { id: 'privacy', title: 'Privacy', icon: Shield, keywords: '' }
    ]
  },
  {
    name: 'Application',
    pages: [
      { id: 'updates', title: 'Updates', icon: Download, keywords: '' },
      { id: 'about', title: 'About', icon: Info, keywords: 'PeerNotes version' }
    ]
  }
] as const
type PageItem = (typeof groups)[number]['pages'][number]
const pages = groups.flatMap<PageItem>(({ pages }) => pages)
type Page = PageItem['id']
type Destination = { page: Page; target?: string; subpage?: 'keyboardToolbar' }
type SearchResult = Destination & { label: string; detail: string; icon: PageItem['icon'] }
type OnLayout = (event: LayoutChangeEvent) => void
type ScrollInstance = React.ComponentRef<typeof ScrollView>
type SettingsState = { destination: Destination | null; query: string }

// Account actions open separate routes, so Settings can unmount while one is open.
const settingsRoutes = new WeakMap<Route, SettingsState>()

function stateForRoute(route: Route): SettingsState {
  const page = route.params?.page
  return (
    settingsRoutes.get(route) ?? {
      destination: page === 'account' || page === 'updates' || page === 'ai' ? { page } : null,
      query: ''
    }
  )
}

const accentEntry = settingsSchema['appearance.accent']
const defaultViewEntry = settingsSchema['editor.defaultView']
const keyboardToolsEntry = settingsSchema['editor.keyboardTools']
const editorTail = [
  defaultViewEntry,
  settingsSchema['editor.newNote'],
  keyboardToolsEntry,
  settingsSchema['editor.typewriterScrolling'],
  settingsSchema['editor.focusMode']
]
const diagnosticsRows = [
  { id: 'diagnostics', label: 'View diagnostics', description: 'Local app and background sync information' },
  { id: 'diagnostics-export', label: 'Export diagnostics', description: 'Share a diagnostics snapshot' }
] as const
const updateRows = [
  { id: 'update-version', label: 'Installed version', description: 'PeerNotes app version' },
  { id: 'update-channel', label: 'Channel', description: 'Stable or Beta updates' },
  { id: 'update-auto', label: 'Check for updates automatically', description: 'Automatic checks' },
  { id: 'update-data', label: 'Download over mobile data', description: 'Download updates on a mobile connection' },
  { id: 'update-last', label: 'Last checked', description: 'Last update check' },
  { id: 'update-check', label: 'Check for updates', description: '' },
  { id: 'update-download', label: 'Download update', description: '' },
  { id: 'update-install', label: 'Install update', description: '' }
] as const

const toolbarTools = {
  plus: { label: 'Insert', icon: Plus },
  checklist: { label: 'Checklist', icon: ListChecks },
  bullet: { label: 'Bullet list', icon: List },
  numbered: { label: 'Numbered list', icon: ListOrdered },
  heading: { label: 'Heading', icon: Heading },
  photo: { label: 'Photo', icon: Image },
  undo: { label: 'Undo', icon: Undo2 },
  redo: { label: 'Redo', icon: Redo2 },
  bold: { label: 'Bold', icon: Bold },
  italic: { label: 'Italic', icon: Italic },
  highlight: { label: 'Highlight', icon: Highlighter },
  link: { label: 'Link', icon: Link },
  strike: { label: 'Strike', icon: Strikethrough },
  code: { label: 'Inline code', icon: CodeXml },
  quote: { label: 'Quote', icon: Quote },
  codeblock: { label: 'Code block', icon: SquareCode },
  outdent: { label: 'Outdent', icon: Outdent },
  indent: { label: 'Indent', icon: Indent },
  hide: { label: 'Hide keyboard', icon: KeyboardOff }
} satisfies Record<KeyboardToolChoice | 'plus' | 'hide', { label: string; icon: typeof Plus }>

const toolbarMoves = [
  { name: 'moveUp', label: 'Move up', offset: -1, icon: ArrowUp },
  { name: 'moveDown', label: 'Move down', offset: 1, icon: ArrowDown }
] as const
const units: Partial<Record<string, string>> = {
  'appearance.mobileTextSize': ' sp',
  'appearance.lineSpacing': '×',
  'appearance.margins': ' dp'
}
const displayName = (id: string) => id.charAt(0).toUpperCase() + id.slice(1)

function ThemeGallery({ value, select }: { value: string; select: (value: ThemeFamilyId) => void }) {
  const theme = useTheme()
  return (
    <View style={s.gallery}>
      {themeFamilyList.map((family) => {
        const variant = hasVariant(family.id, theme.variant)
          ? theme.variant
          : hasVariant(family.id, 'light')
            ? 'light'
            : 'dark'
        const palette = resolveVariant(family.id, variant)
        const accent = resolveFamilyAccent(family.id, variant, theme.accent)
        const selected = value === family.id
        return (
          <TouchableOpacity
            key={family.id}
            accessibilityRole="radio"
            accessibilityLabel={'Select theme ' + family.label}
            accessibilityState={{ checked: selected }}
            activeOpacity={0.7}
            onPress={() => {
              select(family.id)
            }}
            style={[s.themeCard, { borderColor: selected ? theme.colors.accent : theme.colors.borderStrong }]}
          >
            <View style={[s.noteSwatch, { backgroundColor: palette.paper, borderBottomColor: palette.rule }]}>
              <Text style={[s.sectionLabel, { color: palette.ink }]}>Trip to Lisbon</Text>
              <Text style={[s.previewText, { color: palette.ink }]}>Take the first ferry.</Text>
              <Text style={[s.previewText, s.underlined, { color: accent.accent }]}>Ferry timetable</Text>
            </View>
            <View style={s.themeLabel}>
              <Text style={[s.sectionLabel, s.shrink, { color: theme.colors.text }]}>{family.label}</Text>
              {selected ? <Check size={18} color={theme.colors.accent} strokeWidth={1.75} /> : null}
            </View>
          </TouchableOpacity>
        )
      })}
    </View>
  )
}

function Segments({
  label,
  options,
  value,
  select
}: {
  label: string
  options: readonly { id: string; label: string; disabled?: boolean }[]
  value: string
  select: (value: string) => void
}) {
  const { colors } = useTheme()
  return (
    <View
      accessibilityRole="radiogroup"
      accessibilityLabel={label}
      style={[s.segments, { borderColor: colors.borderStrong }]}
    >
      {options.map((option) => {
        const selected = value === option.id
        return (
          <TouchableOpacity
            key={option.id}
            accessibilityRole="radio"
            accessibilityLabel={option.label}
            accessibilityState={{ checked: selected, disabled: option.disabled }}
            disabled={option.disabled}
            activeOpacity={0.7}
            onPress={() => {
              select(option.id)
            }}
            style={[s.segment, selected ? { backgroundColor: colors.selected, borderColor: colors.accent } : null]}
          >
            <Text
              style={[
                s.segmentText,
                selected ? s.underlined : null,
                { color: option.disabled ? colors.textMuted : colors.text }
              ]}
            >
              {option.label}
            </Text>
          </TouchableOpacity>
        )
      })}
    </View>
  )
}

function AccentChoices({ value, select }: { value: string; select: (value: string) => void }) {
  const { colors, family, variant } = useTheme()
  const locked = family === 'clay'
  return (
    <>
      {locked ? (
        <View style={s.inline}>
          <LockKeyhole size={18} color={colors.textMuted} strokeWidth={1.75} />
          <Text style={[s.description, s.shrink, { color: colors.textMuted }]}>
            Clay uses its own terracotta accent.
          </Text>
        </View>
      ) : null}
      <View accessibilityRole="radiogroup" accessibilityLabel="Accent colour" style={s.accents}>
        {accentIds.map((id) => {
          const { accent, onAccent } = resolveFamilyAccent(family, variant, id)
          const selected = !locked && value === id
          return (
            <TouchableOpacity
              key={id}
              accessibilityRole="radio"
              accessibilityLabel={'Select ' + id + ' accent'}
              accessibilityState={{ checked: selected, disabled: locked }}
              disabled={locked}
              onPress={() => {
                select(id)
              }}
              activeOpacity={0.7}
              style={s.accentOption}
            >
              <View style={[s.dot, { backgroundColor: accent }]}>
                {selected ? <Check size={18} color={onAccent} strokeWidth={1.75} /> : null}
              </View>
              <Text style={[s.segmentText, { color: colors.text }]}>{displayName(id)}</Text>
            </TouchableOpacity>
          )
        })}
      </View>
    </>
  )
}

function NumberStepper({
  entry,
  value,
  select
}: {
  entry: Extract<SettingEntry, { type: 'number' }>
  value: number
  select: (value: number) => void
}) {
  const { colors } = useTheme()
  const stops = entry.allowedValues
  const previous = stops
    ? (stops.filter((stop) => stop < value).at(-1) ?? value)
    : Math.max(entry.min ?? -Infinity, value - 1)
  const following = stops ? (stops.find((stop) => stop > value) ?? value) : Math.min(entry.max ?? Infinity, value + 1)
  return (
    <View style={[s.stepper, { borderColor: colors.borderStrong }]}>
      {[-1, 1].map((direction) => {
        const decrease = direction < 0
        const Icon = decrease ? Minus : Plus
        const next = decrease ? previous : following
        const disabled = next === value
        return (
          <React.Fragment key={direction}>
            {!decrease ? (
              <Text accessibilityLiveRegion="polite" style={[s.stepValue, { color: colors.text }]}>
                {value}
                {units[entry.key] ?? ''}
              </Text>
            ) : null}
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel={(decrease ? 'Decrease ' : 'Increase ') + entry.label}
              accessibilityState={{ disabled }}
              disabled={disabled}
              onPress={() => {
                if (!disabled) select(next)
              }}
              style={s.iconButton}
            >
              <Icon size={20} color={disabled ? colors.textMuted : colors.accent} strokeWidth={1.75} />
            </TouchableOpacity>
          </React.Fragment>
        )
      })}
    </View>
  )
}

function SettingToggle({
  label,
  hint,
  value,
  select,
  ...actions
}: {
  label: string
  hint?: string
  value: boolean
  select: (value: boolean) => void
} & Pick<TouchableOpacityProps, 'accessibilityActions' | 'onAccessibilityAction'>) {
  const { colors } = useTheme()
  return (
    <TouchableOpacity
      accessibilityRole="switch"
      accessibilityLabel={label}
      accessibilityHint={hint}
      accessibilityState={{ checked: value }}
      {...actions}
      onPress={() => {
        select(!value)
      }}
      activeOpacity={0.7}
      style={s.iconButton}
    >
      <View pointerEvents="none" importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
        <Switch value={value} trackColor={{ false: colors.borderStrong, true: colors.accent }} />
      </View>
    </TouchableOpacity>
  )
}

function KeyboardToolbarPage() {
  const { colors } = useTheme()
  const [stored, setTools] = useSetting<readonly string[]>(keyboardToolsEntry.key, DEFAULT_KEYBOARD_TOOLS)
  const shown = cleanKeyboardTools(stored)
  const hidden = KEYBOARD_TOOL_CHOICES.filter((id) => !shown.includes(id))
  const save = (tools: readonly string[]) => {
    void setTools(cleanKeyboardTools(tools))
  }

  return (
    <ScrollView contentContainerStyle={s.content}>
      <Text style={[s.inset, s.description, { color: colors.textMuted }]}>
        Insert stays first. Actions that do not fit are available under More editor actions.
      </Text>
      {(['plus', ...shown, 'hide', ...hidden] as const).map((id) => {
        const { label, icon: Icon } = toolbarTools[id]
        if (id === 'plus' || id === 'hide') {
          return (
            <SettingsRow key={id} label={label} icon={<Icon size={20} color={colors.textMuted} strokeWidth={1.75} />} />
          )
        }
        const index = shown.indexOf(id)
        const visible = index !== -1
        const canMove = (offset: number) => visible && index + offset >= 0 && index + offset < shown.length
        const move = (offset: number) => {
          if (!canMove(offset)) return
          const next = [...shown]
          const destination = index + offset
          next[index] = next[destination]
          next[destination] = id
          save(next)
        }
        return (
          <React.Fragment key={id}>
            {id === hidden[0] ? <SettingsHeading>Overflow only</SettingsHeading> : null}
            <View style={[s.setting, { borderBottomColor: colors.border }]}>
              <Icon size={20} color={colors.textMuted} strokeWidth={1.75} />
              <Text style={[s.body, s.settingCopy, { color: colors.text }]}>{label}</Text>
              {visible
                ? toolbarMoves.map(({ name, label: actionLabel, offset, icon: Arrow }) => {
                    const disabled = !canMove(offset)
                    return (
                      <TouchableOpacity
                        key={name}
                        accessibilityRole="button"
                        accessibilityLabel={actionLabel + ' for ' + label}
                        accessibilityState={{ disabled }}
                        disabled={disabled}
                        onPress={() => move(offset)}
                        style={s.iconButton}
                      >
                        <Arrow size={20} color={disabled ? colors.textMuted : colors.accent} strokeWidth={1.75} />
                      </TouchableOpacity>
                    )
                  })
                : null}
              <SettingToggle
                label={'Show ' + label}
                value={visible}
                select={(show) => save(show ? [...shown, id] : shown.filter((tool) => tool !== id))}
                accessibilityActions={toolbarMoves
                  .filter(({ offset }) => canMove(offset))
                  .map(({ name, label }) => ({ name, label }))}
                onAccessibilityAction={({ nativeEvent }) => {
                  const action = toolbarMoves.find(({ name }) => name === nativeEvent.actionName)
                  if (action) move(action.offset)
                }}
              />
            </View>
          </React.Fragment>
        )
      })}
      <TouchableOpacity
        accessibilityRole="button"
        accessibilityLabel="Reset to default"
        onPress={() => save(DEFAULT_KEYBOARD_TOOLS)}
        style={s.reset}
      >
        <Text style={[s.sectionLabel, { color: colors.accent }]}>Reset to default</Text>
      </TouchableOpacity>
    </ScrollView>
  )
}

function Control({ entry }: { entry: SettingEntry }) {
  const [stored, setValue] = useSetting(entry.key)
  const theme = useTheme()
  const value = stored ?? entry.default
  const select = (next: string | number | boolean) => {
    void setValue(next)
  }
  if (entry.type === 'boolean') {
    return <SettingToggle label={entry.label} hint={entry.description} value={Boolean(value)} select={select} />
  }
  if (entry.key === 'appearance.theme') return <ThemeGallery value={String(value)} select={select} />
  if (entry.key === 'appearance.accent' || entry.type === 'accent')
    return <AccentChoices value={String(value)} select={select} />
  if (entry.type === 'enum' || entry.type === 'font') {
    const options =
      entry.type === 'font'
        ? fontIds.map((id) => ({ id, label: displayName(id) }))
        : entry.options.map((id) => ({
            id,
            label: entry.optionLabels?.[id] ?? displayName(id),
            disabled:
              entry.key === 'appearance.mode' && (id === 'light' || id === 'dark') && !hasVariant(theme.family, id)
          }))
    return <Segments label={entry.label} options={options} value={String(value)} select={select} />
  }
  if (entry.type === 'number') return <NumberStepper entry={entry} value={Number(value)} select={select} />
  return (
    <TextInput
      accessibilityLabel={entry.label}
      style={[s.input, { color: theme.colors.text, borderColor: theme.colors.borderStrong }]}
      value={String(value)}
      onChangeText={select}
    />
  )
}

export function isStackedEntry(entry: SettingEntry): boolean {
  return entry.type !== 'boolean' && entry.type !== 'number'
}

function SettingRow({
  entry,
  highlighted,
  onLayout
}: {
  entry: SettingEntry
  highlighted?: boolean
  onLayout?: OnLayout
}) {
  const { colors } = useTheme()
  const stacked = isStackedEntry(entry)
  return (
    <View
      onLayout={onLayout}
      style={[
        s.setting,
        stacked ? s.stacked : null,
        { borderBottomColor: colors.border },
        highlighted ? { backgroundColor: colors.selected } : null
      ]}
    >
      <View style={stacked ? s.settingLabel : s.settingCopy}>
        <Text style={[stacked || entry.type === 'number' ? s.sectionLabel : s.body, { color: colors.text }]}>
          {entry.label}
        </Text>
        {!stacked && entry.description ? (
          <Text style={[s.description, { color: colors.textMuted }]}>{entry.description}</Text>
        ) : null}
      </View>
      <Control entry={entry} />
    </View>
  )
}

function TypographyPreview() {
  const { colors } = useTheme()
  const [textSize] = useSetting<number>('appearance.mobileTextSize')
  const [lineSpacing] = useSetting<number>('appearance.lineSpacing')
  const [margins] = useSetting<number>('appearance.margins')
  const fontSize = textSize ?? size.body
  const lineHeight = fontSize * (lineSpacing ?? 1.6)
  return (
    <View
      style={[
        s.preview,
        { backgroundColor: colors.paper2, borderColor: colors.border, paddingHorizontal: margins ?? space.lg }
      ]}
    >
      <Text style={{ color: colors.text, fontSize, lineHeight }}>
        The ferry leaves from <Text style={{ color: colors.accent }}>Cais do Sodré</Text>. Keep the 09:20 crossing in
        mind.
      </Text>
    </View>
  )
}

function useEffectiveBackgroundSync() {
  const [enabled, setEnabled] = useState(isBackgroundSyncEnabled)
  useEffect(() => {
    const unsubscribe = onBackgroundSyncEnabledChanged(setEnabled)
    setEnabled(isBackgroundSyncEnabled())
    return unsubscribe
  }, [])
  return enabled
}

function SyncDetails() {
  const { colors } = useTheme()
  const background = useEffectiveBackgroundSync()
  const { sync, syncError } = useProfileSync()
  return (
    <>
      <SettingsRow
        icon={<RefreshCw size={20} color={colors.textMuted} strokeWidth={1.75} />}
        label="Background sync"
        detail={background ? 'On · Syncing in the background may pause' : 'Off · Syncing while the app is open'}
      />
      <SettingsHeading>Sync by space</SettingsHeading>
      <ProfileSyncRows sync={sync} error={syncError} />
    </>
  )
}

function PrivacyDetails({ target, onTargetLayout }: { target?: string; onTargetLayout: OnLayout }) {
  const { colors } = useTheme()
  const background = useEffectiveBackgroundSync()
  const [expanded, setExpanded] = useState(target === diagnosticsRows[0].id)
  const [error, setError] = useState('')
  const snapshot = [
    'PeerNotes ' + installedVersion,
    'Platform · ' + displayName(Platform.OS),
    'Background sync · ' + (background ? 'On' : 'Off')
  ].join('\n')
  const Icon = expanded ? ChevronUp : ChevronDown
  return (
    <>
      <View style={s.inset}>
        <Text accessibilityRole="header" style={[s.pageTitle, { color: colors.text }]}>
          No analytics, no telemetry
        </Text>
        <Text style={[s.description, { color: colors.textMuted }]}>
          Diagnostics stay on this device unless you share them. They exclude note content, names and keys.
        </Text>
      </View>
      <TouchableOpacity
        accessibilityRole="button"
        accessibilityLabel={diagnosticsRows[0].label}
        accessibilityState={{ expanded }}
        onPress={() => {
          setExpanded(!expanded)
        }}
        onLayout={target === diagnosticsRows[0].id ? onTargetLayout : undefined}
        style={[s.diagnosticsRow, target === diagnosticsRows[0].id ? { backgroundColor: colors.selected } : null]}
      >
        <FileText size={20} color={colors.textMuted} strokeWidth={1.75} />
        <Text style={[s.body, s.settingCopy, { color: colors.text }]}>{diagnosticsRows[0].label}</Text>
        <Icon size={18} color={colors.textMuted} strokeWidth={1.75} />
      </TouchableOpacity>
      {expanded ? (
        <View style={[s.preview, { borderColor: colors.border, backgroundColor: colors.paper2 }]}>
          <Text selectable style={[s.description, { color: colors.text }]}>
            {snapshot}
          </Text>
        </View>
      ) : null}
      <SettingsRow
        icon={<FileDown size={20} color={colors.textMuted} strokeWidth={1.75} />}
        label={diagnosticsRows[1].label}
        highlighted={target === diagnosticsRows[1].id}
        onLayout={target === diagnosticsRows[1].id ? onTargetLayout : undefined}
        onPress={() => {
          setError('')
          void Share.share({ title: 'PeerNotes diagnostics', message: snapshot }).catch((error: unknown) => {
            setError(userMessage(error))
          })
        }}
      />
      {error ? (
        <Text accessibilityRole="alert" style={[s.inset, s.description, { color: colors.danger }]}>
          {error}
        </Text>
      ) : null}
    </>
  )
}

function UpdatesPage({
  target,
  onTargetLayout,
  scroll,
  onContentSizeChange
}: {
  target?: string
  onTargetLayout: OnLayout
  scroll: React.RefObject<ScrollInstance | null>
  onContentSizeChange: () => void
}) {
  const { colors } = useTheme()
  const { status, enabled, available, lastCheck } = useUpdates()
  const [channel, setChannel] = useSetting<string>('updates.channel', 'stable')
  const [autoCheck, setAutoCheck] = useSetting<boolean>('updates.autoCheck', true)
  const [mobileData, setMobileData] = useSetting<boolean>('updates.mobileData', false)
  const [versionRow, channelRow, autoRow, dataRow, lastRow, checkRow, downloadRow, installRow] = updateRows
  const busy = status.state === 'checking' || status.state === 'downloading'
  const task =
    status.state === 'ready'
      ? { row: installRow, label: 'Install', run: updates.install }
      : available && !busy
        ? { row: downloadRow, label: 'Download', run: updates.download }
        : null
  const message =
    updateResult(status) ||
    (available
      ? 'Version ' + available.version + ' is available. Connect to Wi-Fi or allow mobile data to download.'
      : '')
  const layout = (id: string) => (target === id ? onTargetLayout : undefined)
  const highlight = (id: string) => (target === id ? { backgroundColor: colors.selected } : null)
  return (
    <>
      <ScrollView
        ref={scroll}
        style={s.screen}
        contentContainerStyle={s.content}
        onContentSizeChange={onContentSizeChange}
      >
        <SettingsRow
          label={versionRow.label}
          value={installedVersion}
          highlighted={target === versionRow.id}
          onLayout={layout(versionRow.id)}
        />
        {enabled ? (
          <>
            <View style={[s.inset, highlight(channelRow.id)]} onLayout={layout(channelRow.id)}>
              <Text style={[s.sectionLabel, { color: colors.text }]}>{channelRow.label}</Text>
              <Segments
                label={channelRow.label}
                options={['stable', 'beta'].map((id) => ({ id, label: displayName(id), disabled: busy }))}
                value={channel}
                select={(value) => {
                  void setChannel(value)
                }}
              />
              <Text style={[s.description, { color: colors.textMuted }]}>
                Beta gets new versions earlier, with less testing.
              </Text>
            </View>
            {[
              { row: autoRow, value: autoCheck, set: setAutoCheck },
              { row: dataRow, value: mobileData, set: setMobileData }
            ].map(({ row, value, set }) => (
              <View
                key={row.id}
                style={[s.setting, { borderBottomColor: colors.border }, highlight(row.id)]}
                onLayout={layout(row.id)}
              >
                <Text style={[s.body, s.settingCopy, { color: colors.text }]}>{row.label}</Text>
                <SettingToggle
                  label={row.label}
                  value={value}
                  select={(value) => {
                    void set(value)
                  }}
                />
              </View>
            ))}
            <View style={[s.inset, highlight(lastRow.id)]} onLayout={layout(lastRow.id)}>
              {message ? (
                <Text accessibilityLiveRegion="polite" style={[s.description, { color: colors.textMuted }]}>
                  {message}
                </Text>
              ) : null}
              {status.state === 'downloading' ? (
                <View
                  accessibilityRole="progressbar"
                  accessibilityLabel="Download update"
                  accessibilityValue={{ min: 0, max: 100, now: Math.round(status.percent) }}
                  style={[s.progress, { backgroundColor: colors.paper2 }]}
                >
                  <View style={{ flex: status.percent, backgroundColor: colors.accent }} />
                  <View style={{ flex: 100 - status.percent }} />
                </View>
              ) : null}
              <Text style={[s.metadata, { color: colors.textMuted }]}>
                Last checked: {lastCheck === null ? 'Never' : new Date(lastCheck).toLocaleString()}
              </Text>
            </View>
          </>
        ) : (
          <Text style={[s.inset, s.description, { color: colors.textMuted }]}>
            Updates are managed by your app store.
          </Text>
        )}
      </ScrollView>
      {enabled ? (
        <View style={[s.updateFooter, { borderTopColor: colors.border }]}>
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel={checkRow.label}
            accessibilityState={{ disabled: busy }}
            disabled={busy}
            onPress={() => {
              void updates.check()
            }}
            style={[s.updateButton, highlight(checkRow.id), !task && !busy ? { backgroundColor: colors.accent } : null]}
          >
            <Text style={[s.sectionLabel, { color: busy ? colors.textMuted : task ? colors.accent : colors.onAccent }]}>
              {checkRow.label}
            </Text>
          </TouchableOpacity>
          {task ? (
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel={task.row.label}
              onPress={() => {
                void task.run()
              }}
              style={[
                s.updateButton,
                { backgroundColor: colors.accent },
                target === task.row.id ? { borderWidth: 2, borderColor: colors.text } : null
              ]}
            >
              <Text style={[s.sectionLabel, { color: colors.onAccent }]}>{task.label}</Text>
            </TouchableOpacity>
          ) : null}
        </View>
      ) : null}
    </>
  )
}

function getSearchResults(
  categories: ReadonlyMap<string, readonly SettingEntry[]>,
  summaries: Record<Page, string>,
  query: string,
  hasKey: boolean
) {
  const matches = (...words: string[]) => words.some((word) => word.toLowerCase().includes(query))
  return pages.flatMap<SearchResult>(({ id: page, title, keywords, icon }) => {
    const entries = categories.get(title) ?? []
    const extra =
      page === 'account'
        ? accountRows.filter((row) => row.id !== 'account-key' || hasKey)
        : page === 'privacy'
          ? diagnosticsRows
          : page === 'updates'
            ? updateRows
            : []
    const rows = [
      ...entries.map((entry) => ({ id: entry.key, label: entry.label, description: entry.description })),
      ...extra
    ].filter((row) => matches(row.label, row.description))
    if (rows.length > 0) return rows.map((row) => ({ page, target: row.id, label: row.label, detail: title, icon }))
    if (matches(title, keywords, summaries[page])) {
      return [{ page, target: undefined, label: title, detail: summaries[page], icon }]
    }
    return []
  })
}

export default function Settings() {
  const nav = useNav()
  const { colors } = useTheme()
  const { byCategory } = useSettingsEntries()
  const { status, refresh } = useAccountStatus(30000)
  const route = nav.current
  const [local, setLocal] = useState(() => ({ route, state: stateForRoute(route) }))
  const { destination, query } = local.route === route ? local.state : stateForRoute(route)
  const setScreen = (state: SettingsState) => {
    settingsRoutes.set(route, state)
    setLocal({ route, state })
  }
  const setQuery = (query: string) => {
    setScreen({ destination, query })
  }
  const setDestination = (destination: Destination | null) => {
    setScreen({ destination, query })
  }
  const scroll = useRef<ScrollInstance>(null)
  const targetY = useRef<{ route: Route; y: number } | null>(null)
  const [family] = useSetting<string>('appearance.theme')
  const [defaultView] = useSetting<(typeof defaultViewEntry.options)[number]>(
    defaultViewEntry.key,
    defaultViewEntry.default
  )
  const [background] = useSetting<boolean>('sync.backgroundSync')
  const [webImages] = useSetting<boolean>('privacy.webImages')
  const [channel] = useSetting<string>('updates.channel', 'stable')

  const back = () => {
    if (destination?.subpage) setDestination({ page: destination.page, target: destination.target })
    else if (destination) {
      targetY.current = null
      setDestination(null)
    } else if (query !== '') setQuery('')
    else return false
    return true
  }
  useBackHandler(back)

  const open = (page: Page, target?: string) => {
    Keyboard.dismiss()
    if (page === 'profile') {
      // Profile is also reachable directly from the app shell.
      nav.push('profile')
    } else {
      targetY.current = null
      setDestination({ page, target })
    }
  }
  const jumpToTarget = useCallback(() => {
    if (targetY.current?.route === route) scroll.current?.scrollTo({ y: targetY.current.y, animated: false })
  }, [route])
  const selectTarget = useCallback(
    (event: LayoutChangeEvent) => {
      targetY.current = { route, y: event.nativeEvent.layout.y }
      jumpToTarget()
    },
    [route, jumpToTarget]
  )
  const categories = useMemo(() => {
    const entries = new Map<string, readonly SettingEntry[]>(byCategory)
    const appearance = (entries.get('Appearance') ?? []).filter((entry) => entry.key !== accentEntry.key)
    const accentIndex = appearance.findIndex((entry) => entry.key === 'appearance.mode')
    appearance.splice(accentIndex < 0 ? appearance.length : accentIndex + 1, 0, accentEntry)
    entries.set('Appearance', appearance)
    const editor = (entries.get('Editor') ?? []).filter((entry) => !editorTail.some((item) => item.key === entry.key))
    entries.set('Editor', [...editor, ...editorTail])
    return entries
  }, [byCategory])

  const summaries: Record<Page, string> = {
    profile: status?.displayName || 'Name and recovery',
    account: status ? status.devices.length + (status.devices.length === 1 ? ' device' : ' devices') : 'Linked devices',
    appearance: themeFamilyList.find((item) => item.id === family)?.label ?? 'PeerNotes',
    editor: defaultViewEntry.optionLabels[defaultView],
    ai: 'Writing help and connection settings',
    sync: background ? 'Background on' : 'Background off',
    privacy: webImages ? 'Web images on' : 'Web images off',
    updates: channel === 'beta' ? 'Beta' : 'Stable',
    about: installedVersion
  }
  const page = pages.find((item) => item.id === destination?.page)
  const entries = categories.get(page?.title ?? '') ?? []
  const needle = query.trim().toLowerCase()
  const results = needle
    ? getSearchResults(categories, summaries, needle, Boolean(status && status.hasAccountKey !== false))
    : []
  const penDrawing = settingsSchema['beta.penDrawing']
  const showBeta =
    Platform.OS === 'android' &&
    (!needle || `Beta ${penDrawing.label} ${penDrawing.description}`.toLowerCase().includes(needle))
  const target = destination?.target

  return (
    <SafeAreaView edges={['top', 'left', 'right', 'bottom']} style={[s.screen, { backgroundColor: colors.paper }]}>
      <SettingsHeader
        title={destination?.subpage ? keyboardToolsEntry.label : (page?.title ?? 'Settings')}
        onBack={() => {
          if (!back()) nav.pop()
        }}
      />
      {!page ? (
        <ScrollView contentContainerStyle={s.content} keyboardShouldPersistTaps="handled" stickyHeaderIndices={[0]}>
          <View style={[s.searchShelf, { backgroundColor: colors.paper, borderBottomColor: colors.border }]}>
            <View style={[s.searchBox, { borderColor: colors.borderStrong }]}>
              <Search size={20} color={colors.textMuted} strokeWidth={1.75} />
              <TextInput
                style={[s.searchInput, { color: colors.text }]}
                value={query}
                onChangeText={setQuery}
                placeholder="Search settings"
                placeholderTextColor={colors.textMuted}
                autoCorrect={false}
                returnKeyType="search"
                accessibilityLabel="Search settings"
                onSubmitEditing={() => {
                  if (results[0]) open(results[0].page, results[0].target)
                }}
              />
              {query ? (
                <TouchableOpacity
                  accessibilityRole="button"
                  accessibilityLabel="Clear search"
                  style={s.iconButton}
                  onPress={() => {
                    setQuery('')
                  }}
                >
                  <X size={20} color={colors.textMuted} strokeWidth={1.75} />
                </TouchableOpacity>
              ) : null}
            </View>
          </View>
          {needle ? (
            results.length > 0 || showBeta ? (
              results.map(({ page, target, label, detail, icon: Icon }) => (
                <SettingsRow
                  key={target ?? page}
                  icon={<Icon size={20} color={colors.textMuted} strokeWidth={1.75} />}
                  label={label}
                  detail={detail}
                  onPress={() => {
                    open(page, target)
                  }}
                />
              ))
            ) : (
              <Text style={[s.empty, { color: colors.textMuted }]}>No settings match “{query}”.</Text>
            )
          ) : (
            groups.map((group) => (
              <React.Fragment key={group.name}>
                <SettingsHeading>{group.name}</SettingsHeading>
                {group.pages.map(({ id, title, icon: Icon }) => (
                  <SettingsRow
                    key={id}
                    label={title}
                    value={summaries[id]}
                    icon={<Icon size={20} color={colors.textMuted} strokeWidth={1.75} />}
                    onPress={() => {
                      open(id)
                    }}
                  />
                ))}
              </React.Fragment>
            ))
          )}
          {showBeta && (
            <>
              <SettingsHeading>Beta</SettingsHeading>
              <SettingRow entry={penDrawing} />
            </>
          )}
        </ScrollView>
      ) : destination?.subpage ? (
        <KeyboardToolbarPage />
      ) : page.id === 'updates' ? (
        <UpdatesPage target={target} onTargetLayout={selectTarget} scroll={scroll} onContentSizeChange={jumpToTarget} />
      ) : (
        <ScrollView
          key={page.id}
          ref={scroll}
          contentContainerStyle={s.content}
          keyboardShouldPersistTaps="handled"
          onContentSizeChange={jumpToTarget}
        >
          {page.id === 'account' ? (
            <AccountSection status={status} refresh={refresh} target={target} onTargetLayout={selectTarget} />
          ) : null}
          {page.id === 'about' ? <SettingsRow label="Installed version" value={installedVersion} /> : null}
          {page.id === 'editor' ? <SettingsHeading>While writing</SettingsHeading> : null}
          {page.id === 'ai' ? <AiSettings /> : null}
          {entries.map((entry) => (
            <React.Fragment key={entry.key}>
              {entry.key === 'appearance.mobileTextSize' ? (
                <>
                  <SettingsHeading>Preview</SettingsHeading>
                  <TypographyPreview />
                </>
              ) : null}
              {entry.key === keyboardToolsEntry.key ? (
                <>
                  <SettingsHeading>Writing tools</SettingsHeading>
                  <SettingsRow
                    label={entry.label}
                    detail={entry.description}
                    highlighted={target === entry.key}
                    onLayout={target === entry.key ? selectTarget : undefined}
                    onPress={() => setDestination({ page: 'editor', target, subpage: 'keyboardToolbar' })}
                  />
                </>
              ) : entry.key === 'sync.backgroundSync' ? (
                <SettingsRow
                  icon={<Laptop size={20} color={colors.textMuted} strokeWidth={1.75} />}
                  label={entry.label}
                  detail="Manage background sync and linked devices"
                  highlighted={target === entry.key}
                  onLayout={target === entry.key ? selectTarget : undefined}
                  onPress={() => void nav.push('devices')}
                />
              ) : (
                <SettingRow
                  entry={entry}
                  highlighted={target === entry.key}
                  onLayout={target === entry.key ? selectTarget : undefined}
                />
              )}
            </React.Fragment>
          ))}
          {page.id === 'sync' ? <SyncDetails /> : null}
          {page.id === 'privacy' ? <PrivacyDetails target={target} onTargetLayout={selectTarget} /> : null}
          {entries.some((entry) => entry.key !== accentEntry.key) ? (
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel={'Reset ' + page.title + ' settings'}
              style={s.reset}
              onPress={() => {
                for (const entry of entries)
                  if (entry.key !== accentEntry.key) void setSetting(entry.key, entry.default)
              }}
            >
              <Text style={[s.sectionLabel, { color: colors.accent }]}>Reset</Text>
            </TouchableOpacity>
          ) : null}
        </ScrollView>
      )}
    </SafeAreaView>
  )
}

const s = StyleSheet.create({
  screen: { flex: 1 },
  content: { paddingBottom: space.xl },
  searchShelf: { paddingHorizontal: space.lg, paddingTop: space.md, paddingBottom: space.sm, borderBottomWidth: 1 },
  searchBox: {
    minHeight: 50,
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: space.md,
    gap: space.sm,
    borderWidth: 1,
    borderRadius: corner.control
  },
  searchInput: { flex: 1, minHeight: 48, paddingVertical: space.sm, paddingRight: space.sm, fontSize: size.body },
  iconButton: { minWidth: 48, minHeight: 48, justifyContent: 'center', alignItems: 'center' },
  empty: { fontSize: size.body, padding: space.xl, textAlign: 'center' },
  body: { fontSize: size.body, lineHeight: 22 },
  description: { fontSize: size.ui, lineHeight: 20 },
  sectionLabel: { fontSize: size.ui, lineHeight: 20, fontWeight: weight.semibold },
  setting: {
    minHeight: 56,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    paddingHorizontal: space.lg,
    paddingVertical: space.xs,
    borderBottomWidth: 1
  },
  stacked: { flexDirection: 'column', alignItems: 'stretch', paddingVertical: space.lg, borderBottomWidth: 0 },
  settingCopy: { flex: 1, minWidth: 0, gap: space.tight },
  settingLabel: { gap: space.tight },
  gallery: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  themeCard: {
    width: '48%',
    flexGrow: 1,
    minHeight: 48,
    borderWidth: 1,
    borderRadius: corner.card,
    overflow: 'hidden'
  },
  noteSwatch: { paddingHorizontal: space.md, paddingVertical: space.sm, borderBottomWidth: 1 },
  previewText: { fontSize: size.ui, lineHeight: 20 },
  themeLabel: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: space.sm,
    paddingHorizontal: space.md,
    paddingVertical: space.sm
  },
  shrink: { flexShrink: 1 },
  underlined: { textDecorationLine: 'underline' },
  segments: { flexDirection: 'row', flexWrap: 'wrap', borderWidth: 1, borderRadius: corner.control },
  segment: {
    flex: 1,
    minWidth: 48,
    minHeight: 48,
    paddingHorizontal: space.xs,
    paddingVertical: space.sm,
    justifyContent: 'center',
    alignItems: 'center',
    borderWidth: 1,
    borderColor: 'transparent',
    borderRadius: corner.control
  },
  segmentText: { fontSize: size.ui, textAlign: 'center' },
  accents: { flexDirection: 'row', flexWrap: 'wrap', gap: space.xs },
  accentOption: {
    flexGrow: 1,
    minWidth: 48,
    minHeight: 48,
    gap: space.xs,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: space.xs
  },
  inline: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  dot: { width: 28, height: 28, borderRadius: corner.pill, alignItems: 'center', justifyContent: 'center' },
  stepper: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    borderWidth: 1,
    borderRadius: corner.control
  },
  stepValue: { minWidth: 48, textAlign: 'center', fontSize: size.body },
  input: {
    minHeight: 48,
    borderWidth: 1,
    borderRadius: corner.control,
    fontSize: size.body,
    paddingHorizontal: space.md
  },
  preview: { marginHorizontal: space.lg, borderWidth: 1, borderRadius: corner.card, padding: space.lg },
  pageTitle: { fontSize: size.title, lineHeight: 28, fontWeight: weight.semibold },
  inset: { padding: space.lg, gap: space.sm },
  diagnosticsRow: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: space.lg,
    paddingVertical: space.sm,
    gap: space.md
  },
  reset: { alignSelf: 'flex-end', minHeight: 48, minWidth: 48, paddingHorizontal: space.lg, justifyContent: 'center' },
  metadata: { fontSize: size.small, lineHeight: 16 },
  progress: { flexDirection: 'row', height: 4, overflow: 'hidden', borderRadius: corner.pill },
  updateFooter: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'flex-end',
    gap: space.sm,
    paddingHorizontal: space.lg,
    paddingVertical: space.sm,
    borderTopWidth: 1
  },
  updateButton: {
    minHeight: 48,
    minWidth: 48,
    flexShrink: 1,
    borderRadius: corner.control,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    justifyContent: 'center'
  }
})
