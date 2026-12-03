import React, { useCallback, useMemo, useState } from 'react'
import { ScrollView, StyleSheet, Switch, Text, TextInput, TouchableOpacity, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'

import { useNav, useBackHandler } from '../nav'
import { useTheme } from '../theme'
import { useSetting, useSettingsEntries, setSetting } from '../settings'
import { ChevronLeft, User, ChevronRight } from 'lucide-react-native'
import type { SettingEntry } from '@peernotes/shared/settings'
import { settingsSchema } from '@peernotes/shared/settings'
import { accentIds, fontIds } from '@peernotes/shared/tokens'
import {
  themeFamilyList,
  hasVariant,
  resolveVariant,
  resolveFamilyAccent,
  type ThemeFamilyId,
  type AccentName
} from '@peernotes/shared/palette'
import AccountSection from './AccountSection'
import UpdatesSection, { matchesUpdatesQuery } from '../updates/UpdatesSection'

import { radii as corner, space as spacing, type as textSize, weight as textWeight } from '../theme/tokens'

// The theme cards draw a miniature note; its checkbox is a tiny square, not a token-sized corner.
const PREVIEW_BOX_RADIUS = 2 // tokens-ignore: miniature drawing in the theme preview card
function ThemeCards({ value, onSelect }: { value: ThemeFamilyId; onSelect: (id: ThemeFamilyId) => void }) {
  const theme = useTheme()
  return (
    <View style={{ paddingVertical: spacing.sm }}>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={{ gap: spacing.md, paddingHorizontal: 4 }}
      >
        {themeFamilyList.map((family) => {
          const previewVariant = hasVariant(family.id, 'light') ? 'light' : 'dark'
          const colors = resolveVariant(family.id, previewVariant)
          const accent = resolveFamilyAccent(family.id, previewVariant, theme.accent)
          const selected = value === family.id
          return (
            <TouchableOpacity
              key={family.id}
              activeOpacity={0.7}
              accessibilityLabel={`Select theme ${family.label}`}
              onPress={() => {
                onSelect(family.id)
              }}
              style={{
                width: 88,
                gap: spacing.sm,
                padding: 8,
                borderRadius: corner.card,
                borderWidth: 2,
                borderColor: selected ? theme.colors.primary : theme.colors.border,
                backgroundColor: theme.colors.paper
              }}
            >
              <View
                style={{
                  height: 56,
                  borderRadius: corner.control,
                  backgroundColor: colors.paper,
                  borderWidth: 1,
                  borderColor: colors.ink + '20',
                  justifyContent: 'center',
                  gap: spacing.sm,
                  paddingHorizontal: 8
                }}
              >
                <View
                  style={{
                    height: 4,
                    width: '60%',
                    backgroundColor: colors.ink,
                    opacity: 0.8,
                    borderRadius: corner.pill
                  }}
                />
                <View
                  style={{
                    height: 4,
                    width: '40%',
                    backgroundColor: colors.ink,
                    opacity: 0.5,
                    borderRadius: corner.pill
                  }}
                />
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                  <View
                    style={{
                      width: 12,
                      height: 12,
                      borderRadius: PREVIEW_BOX_RADIUS,
                      borderWidth: 1.5,
                      borderColor: accent.accent
                    }}
                  />
                  <View
                    style={{
                      height: 4,
                      width: '35%',
                      backgroundColor: colors.ink,
                      opacity: 0.4,
                      borderRadius: corner.pill
                    }}
                  />
                </View>
              </View>
              <Text
                style={{
                  fontSize: textSize.small,
                  fontWeight: textWeight.semibold,
                  color: theme.colors.text,
                  textAlign: 'center'
                }}
                numberOfLines={1}
              >
                {family.label}
              </Text>
            </TouchableOpacity>
          )
        })}
      </ScrollView>
    </View>
  )
}

function SegmentedControl({
  options,
  optionLabels,
  value,
  onSelect
}: {
  options: readonly string[]
  optionLabels: Record<string, string> | undefined
  value: string
  onSelect: (option: string) => void
}) {
  const theme = useTheme()
  return (
    <View
      style={{
        flexDirection: 'row',
        borderRadius: corner.card,
        backgroundColor: theme.colors.paper2,
        padding: spacing.xs,
        gap: spacing.xs
      }}
    >
      {options.map((option) => {
        const selected = value === option
        return (
          <TouchableOpacity
            key={option}
            activeOpacity={0.7}
            onPress={() => {
              onSelect(option)
            }}
            style={{
              flex: 1,
              alignItems: 'center',
              justifyContent: 'center',
              paddingVertical: 8,
              paddingHorizontal: spacing.md,
              borderRadius: corner.card,
              backgroundColor: selected ? theme.colors.paper : 'transparent'
            }}
          >
            <Text
              style={{
                fontSize: textSize.ui,
                fontWeight: textWeight.semibold,
                color: selected ? theme.colors.text : theme.colors.textMuted
              }}
            >
              {optionLabels?.[option] ?? option}
            </Text>
          </TouchableOpacity>
        )
      })}
    </View>
  )
}

function Control({ entry }: { entry: SettingEntry }) {
  const [value, setValue] = useSetting(entry.key)
  const theme = useTheme()

  if (entry.type === 'boolean') {
    return (
      <Switch
        value={Boolean(value)}
        onValueChange={(on) => {
          void setValue(on)
        }}
        trackColor={{ true: theme.colors.primary }}
      />
    )
  }

  if (entry.type === 'enum') {
    if (entry.key === 'appearance.theme') {
      return (
        <ThemeCards
          value={String(value) as ThemeFamilyId}
          onSelect={(id) => {
            void setValue(id)
          }}
        />
      )
    }

    if (entry.key === 'appearance.mode') {
      return (
        <SegmentedControl
          options={entry.options}
          optionLabels={entry.optionLabels}
          value={String(value)}
          onSelect={(option) => {
            void setValue(option)
          }}
        />
      )
    }

    const options = entry.options
    return (
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, maxWidth: 180, justifyContent: 'flex-end' }}>
        {options.map((option) => {
          const label = entry.optionLabels?.[option] ?? option
          const selected = value === option
          return (
            <TouchableOpacity
              key={option}
              style={{
                paddingHorizontal: 12,
                paddingVertical: spacing.sm,
                borderRadius: corner.card,
                borderWidth: 1,
                borderColor: selected ? theme.colors.primary : theme.colors.border,
                backgroundColor: selected ? theme.colors.selected : theme.colors.bgElevated
              }}
              onPress={() => {
                void setValue(option)
              }}
              activeOpacity={0.7}
            >
              <Text
                style={{
                  fontSize: textSize.ui,
                  fontWeight: textWeight.semibold,
                  color: selected ? theme.colors.primary : theme.colors.text
                }}
              >
                {label}
              </Text>
            </TouchableOpacity>
          )
        })}
      </View>
    )
  }

  if (entry.type === 'font') {
    const options = [...fontIds]
    return (
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, maxWidth: 180, justifyContent: 'flex-end' }}>
        {options.map((option) => {
          const selected = value === option
          return (
            <TouchableOpacity
              key={option}
              style={{
                paddingHorizontal: 12,
                paddingVertical: spacing.sm,
                borderRadius: corner.card,
                borderWidth: 1,
                borderColor: selected ? theme.colors.primary : theme.colors.border,
                backgroundColor: selected ? theme.colors.selected : theme.colors.bgElevated
              }}
              onPress={() => {
                void setValue(option)
              }}
              activeOpacity={0.7}
            >
              <Text
                style={{
                  fontSize: textSize.ui,
                  fontWeight: textWeight.semibold,
                  color: selected ? theme.colors.primary : theme.colors.text
                }}
              >
                {option}
              </Text>
            </TouchableOpacity>
          )
        })}
      </View>
    )
  }

  if (entry.type === 'accent') {
    const options = [...accentIds]
    return (
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, maxWidth: 180, justifyContent: 'flex-end' }}>
        {options.map((option) => {
          const selected = value === option
          return (
            <TouchableOpacity
              key={option}
              style={{
                paddingHorizontal: 12,
                paddingVertical: spacing.sm,
                borderRadius: corner.card,
                borderWidth: 1,
                borderColor: selected ? theme.colors.primary : theme.colors.border,
                backgroundColor: selected ? theme.colors.selected : theme.colors.bgElevated
              }}
              onPress={() => {
                void setValue(option)
              }}
              activeOpacity={0.7}
            >
              <Text
                style={{
                  fontSize: textSize.ui,
                  fontWeight: textWeight.semibold,
                  color: selected ? theme.colors.primary : theme.colors.text
                }}
              >
                {option}
              </Text>
            </TouchableOpacity>
          )
        })}
      </View>
    )
  }

  if (entry.type === 'number') {
    return (
      <TextInput
        style={{
          width: 64,
          height: 32,
          borderRadius: corner.card,
          borderWidth: 1,
          borderColor: theme.colors.border,
          backgroundColor: theme.colors.bgElevated,
          color: theme.colors.text,
          textAlign: 'center',
          fontSize: textSize.body
        }}
        value={String(value ?? entry.default)}
        onChangeText={(text) => {
          const parsed = Number(text)
          if (!Number.isNaN(parsed)) {
            void setValue(parsed)
          }
        }}
        keyboardType="numeric"
      />
    )
  }

  return (
    <TextInput
      style={{
        width: 120,
        height: 32,
        borderRadius: corner.card,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.bgElevated,
        color: theme.colors.text,
        paddingHorizontal: 8,
        fontSize: textSize.body
      }}
      value={String(value ?? entry.default)}
      onChangeText={(text) => {
        void setValue(text)
      }}
    />
  )
}

function AccentDots() {
  const theme = useTheme()
  const [accent, setAccent] = useSetting<string>('appearance.accent')
  return (
    <View style={{ flexDirection: 'row', gap: 8 }}>
      {accentIds.map((id) => {
        const selected = accent === id
        const color = resolveFamilyAccent(theme.family, theme.variant, id as AccentName).accent
        return (
          <TouchableOpacity
            key={id}
            activeOpacity={0.7}
            accessibilityLabel={`Select ${id} accent`}
            onPress={() => {
              void setAccent(id)
            }}
            style={{
              minWidth: 44,
              minHeight: 44,
              alignItems: 'center',
              justifyContent: 'center',
              borderRadius: corner.pill,
              borderWidth: selected ? 2 : 0,
              borderColor: theme.colors.text
            }}
          >
            <View style={{ width: 24, height: 24, borderRadius: corner.card, backgroundColor: color }} />
          </TouchableOpacity>
        )
      })}
    </View>
  )
}

function AccentRow({ query }: { query: string }) {
  const theme = useTheme()
  const text = query.trim().toLowerCase()
  if (
    text !== '' &&
    !text.includes('accent') &&
    !text.includes('colour') &&
    !settingsSchema['appearance.accent'].label.toLowerCase().includes(text) &&
    !settingsSchema['appearance.accent'].description.toLowerCase().includes(text)
  ) {
    return null
  }
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
        paddingHorizontal: 16,
        paddingVertical: spacing.md,
        borderTopWidth: StyleSheet.hairlineWidth,
        borderTopColor: theme.colors.border
      }}
    >
      <View style={stylesStatic.rowText}>
        <Text style={[stylesStatic.rowLabel, { color: theme.colors.text }]}>
          {settingsSchema['appearance.accent'].label}
        </Text>
        <Text style={[stylesStatic.rowDescription, { color: theme.colors.textMuted }]}>
          {settingsSchema['appearance.accent'].description}
        </Text>
      </View>
      <AccentDots />
    </View>
  )
}

const stylesStatic = StyleSheet.create({
  rowText: { flex: 1, minWidth: 0, gap: 2 },
  rowLabel: { fontSize: textSize.body, fontWeight: textWeight.regular },
  rowDescription: { fontSize: textSize.small, lineHeight: 17 }
})

/** Rows whose control needs the full width: shown under the label, not beside it. */
export function isStackedEntry(entry: SettingEntry): boolean {
  const control = (entry as { control?: string }).control
  return entry.key === 'appearance.theme' || control === 'cards' || control === 'segmented'
}

export default function Settings() {
  const nav = useNav()
  const theme = useTheme()
  const styles = useStyles(theme)
  const { byCategory } = useSettingsEntries()
  const [query, setQuery] = useState('')

  useBackHandler(() => {
    if (query !== '') {
      setQuery('')
      return true
    }
    return false
  })

  const filtered = useMemo(() => {
    const text = query.trim().toLowerCase()
    if (text === '') return byCategory
    return byCategory
      .map<[string, SettingEntry[]]>(([category, entries]) => [
        category,
        entries.filter(
          (e) =>
            e.label.toLowerCase().includes(text) ||
            e.description.toLowerCase().includes(text) ||
            category.toLowerCase().includes(text)
        )
      ])
      .filter(([, entries]) => entries.length > 0)
  }, [byCategory, query])

  // Account is the first section; searching hides it unless the query fits.
  const showAccount = useMemo(() => {
    const text = query.trim().toLowerCase()
    if (text === '') return true
    return ['account', 'recovery phrase', 'devices', 'name'].some((w) => w.includes(text) || text.includes(w))
  }, [query])

  // The Profile row follows the same rule while searching.
  const showProfile = useMemo(() => {
    const text = query.trim().toLowerCase()
    if (text === '') return true
    return ['profile', 'name', 'devices', 'sync'].some((w) => w.includes(text) || text.includes(w))
  }, [query])

  return (
    <SafeAreaView edges={['top', 'left', 'right']} style={[styles.container, { backgroundColor: theme.colors.bg }]}>
      <View style={[styles.header, { borderBottomColor: theme.colors.border }]}>
        <TouchableOpacity
          onPress={() => {
            nav.pop()
          }}
          hitSlop={{ top: 10, bottom: 10, left: 4, right: 12 }}
        >
          <ChevronLeft size={28} color={theme.colors.primary} strokeWidth={1.75} />
        </TouchableOpacity>
        <Text style={[styles.headerTitle, { color: theme.colors.text }]} numberOfLines={1} ellipsizeMode="tail">
          Settings
        </Text>
        <View style={styles.headerSpacer} />
      </View>

      {/* One scrolling page (fix-mobile-settings-scroll): nothing above the
          ScrollView but the header, so every section can be reached on a
          small phone; the search box is child 0 and stays pinned on top. */}
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        stickyHeaderIndices={[0]}
      >
        <View style={[styles.searchWrap, { borderBottomColor: theme.colors.border, backgroundColor: theme.colors.bg }]}>
          <TextInput
            style={[
              styles.searchInput,
              { backgroundColor: theme.colors.bgElevated, borderColor: theme.colors.border, color: theme.colors.text }
            ]}
            value={query}
            onChangeText={setQuery}
            placeholder="Search settings"
            placeholderTextColor={theme.colors.textMuted}
            autoCorrect={false}
            accessibilityLabel="Search settings"
          />
        </View>

        {showProfile ? (
          <TouchableOpacity
            style={[styles.row, styles.rowFirst, { borderTopColor: theme.colors.border }]}
            onPress={() => {
              nav.push('profile')
            }}
            activeOpacity={0.7}
            accessibilityRole="button"
            accessibilityLabel="Profile"
          >
            <User size={20} color={theme.colors.textMuted} strokeWidth={1.75} />
            <View style={styles.rowText}>
              <Text style={[styles.rowLabel, { color: theme.colors.text }]}>Profile</Text>
              <Text style={[styles.rowDescription, { color: theme.colors.textMuted }]}>Name, devices, sync status</Text>
            </View>
            <ChevronRight size={20} color={theme.colors.textHint} strokeWidth={1.75} />
          </TouchableOpacity>
        ) : null}

        {showAccount ? <AccountSection /> : null}

        <UpdatesSection query={query} />
        {filtered.map(([category, entries]) => (
          <View key={category} style={[styles.section, { borderBottomColor: theme.colors.border }]}>
            <View style={styles.sectionHeader}>
              <Text
                style={[styles.sectionTitle, { color: theme.colors.textMuted }]}
                numberOfLines={1}
                ellipsizeMode="tail"
              >
                {category}
              </Text>
              <TouchableOpacity
                onPress={() => {
                  for (const e of entries) {
                    void setSetting(e.key, e.default)
                  }
                }}
              >
                <Text style={[styles.reset, { color: theme.colors.primary }]}>Reset</Text>
              </TouchableOpacity>
            </View>
            {entries.map((entry, idx) => (
              <View
                key={entry.key}
                style={[
                  styles.row,
                  { borderTopColor: theme.colors.border },
                  idx === 0 ? styles.rowFirst : null,
                  // Wide controls (theme cards, segmented buttons) go under the label at
                  // full width; beside it they squeeze the label to zero width, and the
                  // row grows into a tall empty block (fix-mobile-settings-scroll).
                  isStackedEntry(entry) ? styles.rowStacked : null
                ]}
              >
                <View style={styles.rowText}>
                  <Text style={[styles.rowLabel, { color: theme.colors.text }]}>{entry.label}</Text>
                  <Text style={[styles.rowDescription, { color: theme.colors.textMuted }]}>{entry.description}</Text>
                </View>
                <Control entry={entry} />
              </View>
            ))}
            {category === 'Appearance' ? <AccentRow query={query} /> : null}
          </View>
        ))}

        {filtered.length === 0 && !showAccount && !matchesUpdatesQuery(query) && query !== '' ? (
          <Text style={[styles.empty, { color: theme.colors.textMuted }]}>No settings match “{query}”.</Text>
        ) : null}
      </ScrollView>
    </SafeAreaView>
  )
}

function useStyles(theme: { colors: { text: string } }) {
  return useMemo(
    () =>
      StyleSheet.create({
        container: {
          flex: 1
        },
        header: {
          flexDirection: 'row',
          alignItems: 'center',
          gap: 8,
          paddingHorizontal: 12,
          paddingVertical: spacing.md,
          borderBottomWidth: StyleSheet.hairlineWidth
        },
        headerTitle: {
          flex: 1,
          minWidth: 0,
          fontSize: textSize.body,
          fontWeight: textWeight.semibold
        },
        headerSpacer: {
          width: 36
        },
        searchWrap: {
          borderBottomWidth: StyleSheet.hairlineWidth,
          paddingHorizontal: 16,
          paddingVertical: 8
        },
        // No fixed height: with the phone's font size a 36px box cut off the
        // top of the text. Padding keeps it tall enough for any font scale.
        searchInput: {
          minHeight: 44,
          paddingVertical: spacing.sm,
          borderRadius: corner.card,
          borderWidth: 1,
          paddingHorizontal: 12,
          fontSize: textSize.body
        },
        scroll: {
          flex: 1
        },
        content: {
          paddingBottom: 48
        },
        section: {
          paddingVertical: 12,
          borderBottomWidth: StyleSheet.hairlineWidth,
          gap: 2
        },
        sectionTitle: {
          flex: 1,
          minWidth: 0,
          fontSize: textSize.ui,
          fontWeight: textWeight.semibold
        },
        sectionHeader: {
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          paddingHorizontal: 16,
          marginBottom: spacing.sm
        },
        reset: {
          fontSize: textSize.ui,
          fontWeight: textWeight.semibold
        },
        row: {
          flexDirection: 'row',
          alignItems: 'center',
          gap: 12,
          paddingHorizontal: 16,
          paddingVertical: spacing.md,
          borderTopWidth: StyleSheet.hairlineWidth
        },
        rowFirst: {
          borderTopWidth: 0
        },
        rowStacked: {
          flexDirection: 'column',
          alignItems: 'stretch'
        },
        rowText: {
          flex: 1,
          minWidth: 0,
          gap: 2
        },
        rowLabel: {
          fontSize: textSize.body,
          fontWeight: textWeight.regular
        },
        rowDescription: {
          fontSize: textSize.small,
          lineHeight: 17
        },
        options: {
          flexDirection: 'row',
          flexWrap: 'wrap',
          gap: 8,
          maxWidth: 180,
          justifyContent: 'flex-end'
        },
        option: {
          paddingHorizontal: 12,
          paddingVertical: spacing.sm,
          borderRadius: corner.card,
          borderWidth: 1
        },
        optionText: {
          fontSize: textSize.ui,
          fontWeight: textWeight.semibold
        },
        numberInput: {
          width: 64,
          height: 32,
          borderRadius: corner.card,
          borderWidth: 1,
          textAlign: 'center',
          fontSize: textSize.body
        },
        textInput: {
          width: 120,
          height: 32,
          borderRadius: corner.card,
          borderWidth: 1,
          paddingHorizontal: 8,
          fontSize: textSize.body
        },
        empty: {
          textAlign: 'center',
          padding: 24,
          fontSize: textSize.body
        }
      }),
    [theme.colors.text]
  )
}
