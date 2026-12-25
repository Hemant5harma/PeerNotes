import React, { useState, useEffect } from 'react'
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  StyleSheet,
  useColorScheme,
  type LayoutChangeEvent
} from 'react-native'
import { Check } from 'lucide-react-native'
import { themeModeSettings, resolveFamilyAccent } from '@peernotes/shared/palette'
import {
  ThemeStudio,
  featured,
  preview,
  studioPreview,
  draftIssue,
  preferenceChanges,
  accents,
  type Choice
} from '@peernotes/shared/theme-studio'
import { colourFields, fieldLabels, repair, isColour, encodeTheme, decodeTheme } from '@peernotes/shared/custom-theme'
import { call } from '../api'
import { getSetting, setSetting, useSetting } from '../settings'
import { useTheme } from '../theme'
import { space, radii, type as size, weight } from '../theme/tokens'

function selected(): Choice {
  return {
    theme: getSetting('appearance.theme'),
    accent: getSetting('appearance.accent'),
    mode: getSetting('appearance.mode'),
    font: getSetting('appearance.writingFont')
  }
}
async function persist(c: Choice) {
  await Promise.all(preferenceChanges(c, getSetting).map(([k, v]) => setSetting(k, v)))
}
const fonts = { serif: 'serif', sans: 'sans-serif', mono: 'monospace' }
const titles = { system: 'System', light: 'Light', dark: 'Dark', serif: 'Serif', sans: 'Sans', mono: 'Mono' }
export default function ThemeGallery({
  highlighted,
  onLayout
}: {
  highlighted?: boolean
  onLayout?: (e: LayoutChangeEvent) => void
}) {
  const { colors: c } = useTheme()
  const [studio] = useState(() => new ThemeStudio(selected(), call, persist))
  const [s, set] = useState(studio.state)
  const [picking, pickField] = useState<(typeof colourFields)[number] | null>(null)
  const [details, setDetails] = useState(false)
  useEffect(() => studio.connect(set), [studio])
  const [font] = useSetting<Choice['font']>('appearance.writingFont')
  useEffect(() => studio.writingFontChanged(font), [studio, font])
  const system = useColorScheme() === 'dark' ? 'dark' : 'light'
  const mode = s.mode === 'system' ? system : s.mode
  const { t, a, locked, name, mode: variant } = studioPreview(s, system)
  const d = s.draft
  const custom = decodeTheme(s.theme)
  const problem = d ? draftIssue(d) : ''
  const library = s.library.map(encodeTheme)
  if (custom && !library.includes(s.theme)) library.push(s.theme)
  const ids = featured(mode, s.expanded, s.theme)
  const inputStyle = [styles.input, { color: c.text, backgroundColor: c.paper, borderColor: c.borderStrong }]
  const label = (text: string) => <Text style={[styles.label, { color: c.text }]}>{text}</Text>
  const button = (title: string, action: () => void, active = false, disabled = false) => (
    <TouchableOpacity
      key={title}
      accessibilityRole="button"
      accessibilityLabel={title}
      accessibilityState={{ disabled: disabled || s.busy }}
      disabled={disabled || s.busy}
      onPress={action}
      style={[
        styles.button,
        {
          backgroundColor: active ? c.accent : c.bg,
          borderColor: active ? c.accent : c.border,
          opacity: disabled ? 0.5 : 1
        }
      ]}
    >
      <Text style={[styles.label, { color: active ? c.onAccent : c.accent }]}>{title}</Text>
    </TouchableOpacity>
  )
  const card = (id: string) => {
    const pick = preview(id, mode, s.accent)
    const active = s.theme === id
    const title = pick.name + (pick.mode === mode ? '' : ' · Dark only')
    return (
      <TouchableOpacity
        key={id}
        accessibilityRole="radio"
        accessibilityLabel={'Select theme ' + title}
        accessibilityState={{ checked: active }}
        disabled={s.busy}
        onPress={() => studio.select(id)}
        style={[styles.card, { backgroundColor: pick.t.paper, borderColor: active ? c.accent : c.borderStrong }]}
      >
        <View style={styles.row}>
          <Text style={[styles.heading, { color: pick.t.ink, fontFamily: 'serif' }]}>Aa</Text>
          <View style={[styles.line, { backgroundColor: pick.a.accent }]} />
          {active && <Check size={20} color={pick.a.accent} />}
        </View>
        <Text style={[styles.label, { color: pick.t.ink }]}>{title}</Text>
      </TouchableOpacity>
    )
  }
  const swatches = accents.map((id) => resolveFamilyAccent('default', d ? s.editing : mode, id).accent)
  const samples =
    d && picking
      ? featured(s.editing, false, '').map((id) => {
          const sample = preview(id, s.editing, s.accent)
          return { name: sample.name, value: picking === 'accent' ? sample.a.accent : sample.t[picking] }
        })
      : []
  return (
    <View style={[styles.section, highlighted && { backgroundColor: c.selected }]} onLayout={onLayout}>
      {d ? (
        <>
          {label(d.themeId ? 'Edit theme' : 'Create theme')}
          <TextInput
            style={inputStyle}
            accessibilityLabel="Theme name"
            value={d.name}
            onChangeText={(name) => studio.edit({ name })}
            maxLength={36}
          />
          <View style={styles.row}>
            {(['light', 'dark'] as const).map((v) =>
              button(titles[v], () => studio.patch({ editing: v }), v === s.editing)
            )}
          </View>
        </>
      ) : (
        <View style={styles.row}>
          {themeModeSettings.map((v) => button(titles[v], () => studio.patch({ mode: v }), v === s.mode))}
        </View>
      )}
      <TouchableOpacity
        accessibilityRole="button"
        accessibilityState={{ expanded: details }}
        accessibilityLabel={details ? 'Collapse preview' : 'Expand preview'}
        onPress={() => setDetails(!details)}
        style={[styles.preview, { backgroundColor: t.paper, borderColor: c.border, borderLeftColor: t.paper2 }]}
      >
        <Text style={[styles.heading, { fontFamily: fonts[d?.font ?? s.font], color: t.ink }]}>Trip to Lisbon</Text>
        <Text style={{ fontFamily: fonts[d?.font ?? s.font], fontSize: size.body, color: t.ink }}>
          Take the first ferry to Cacilhas.
        </Text>
        <Text
          style={{
            fontFamily: fonts[d?.font ?? s.font],
            fontSize: size.body,
            color: a.accent,
            textDecorationLine: 'underline'
          }}
        >
          Ferry timetable
        </Text>
        {details && (
          <>
            <Text style={[styles.label, { color: t.ink2 }]}>Saturday</Text>
            <Text style={[styles.task, { color: t.ink, backgroundColor: a.selected }]}>✓ Book the train</Text>
            <Text style={[styles.task, { color: t.warning, backgroundColor: t.warningSoft }]}>
              Remember the tickets
            </Text>
          </>
        )}
        <Text style={{ color: t.ink2 }}>{details ? 'Collapse preview' : 'Expand preview'}</Text>
      </TouchableOpacity>
      {d ? (
        <>
          {colourFields.map((k) => {
            const hex = d[s.editing][k]
            return (
              <View key={k}>
                <View style={styles.row}>
                  <View style={styles.grow}>{label(fieldLabels[k])}</View>
                  <TouchableOpacity
                    accessibilityRole="button"
                    accessibilityLabel={'Choose ' + fieldLabels[k] + ' colour'}
                    accessibilityState={{ expanded: picking === k }}
                    disabled={s.busy}
                    onPress={() => pickField(picking === k ? null : k)}
                    style={[styles.swatch, { borderColor: picking === k ? c.accent : c.border }]}
                  >
                    <View
                      style={[
                        styles.dot,
                        { backgroundColor: isColour(hex) ? hex : c.paper, borderColor: c.borderStrong }
                      ]}
                    />
                  </TouchableOpacity>
                  <TextInput
                    style={[inputStyle, styles.hex]}
                    editable={!s.busy}
                    accessibilityLabel={fieldLabels[k] + ' hex colour'}
                    value={hex}
                    autoCorrect={false}
                    autoCapitalize="characters"
                    maxLength={7}
                    onChangeText={(next) => studio.paint({ [k]: next })}
                  />
                </View>
                {picking === k && (
                  <View style={styles.row}>
                    {samples.map(({ name, value }) => (
                      <TouchableOpacity
                        key={name}
                        accessibilityRole="button"
                        accessibilityLabel={name + ' ' + fieldLabels[k] + ' colour'}
                        disabled={s.busy}
                        style={[styles.swatch, { borderColor: value === hex ? c.accent : c.border }]}
                        onPress={() => {
                          studio.paint({ [k]: value })
                          pickField(null)
                        }}
                      >
                        <View style={[styles.dot, { backgroundColor: value, borderColor: c.borderStrong }]} />
                      </TouchableOpacity>
                    ))}
                  </View>
                )}
              </View>
            )
          })}
          {label('Accent suggestions')}
        </>
      ) : (
        <>
          <View style={styles.row}>
            <View style={styles.grow}>{label(s.expanded ? 'All themes' : 'Featured')}</View>
            {button(s.expanded ? 'Show fewer' : 'See all', () => studio.patch({ expanded: !s.expanded }))}
          </View>
          <View accessibilityRole="radiogroup" accessibilityLabel="Themes" style={styles.row}>
            {ids.map(card)}
          </View>
          {!!library.length && (
            <>
              {label('My themes')}
              <View style={styles.row}>{library.map(card)}</View>
            </>
          )}
          {locked ? <Text style={{ color: c.textMuted }}>{name} uses its own accent.</Text> : label('Accent colour')}
        </>
      )}
      {(d || !locked) && (
        <View style={styles.row}>
          {accents.map((id, i) => {
            const checked = d ? d[s.editing].accent === swatches[i] : id === s.accent
            return (
              <TouchableOpacity
                key={id}
                accessibilityLabel={'Select ' + id + ' accent'}
                disabled={s.busy}
                accessibilityRole="radio"
                accessibilityState={{ checked }}
                onPress={() => (d ? studio.paint({ accent: swatches[i] }) : studio.patch({ accent: id }))}
                style={[styles.swatch, { borderColor: checked ? c.accent : 'transparent' }]}
              >
                <View style={[styles.dot, { backgroundColor: swatches[i], borderColor: c.border }]} />
              </TouchableOpacity>
            )
          })}
        </View>
      )}
      {d ? (
        <>
          <View style={styles.row}>
            {button('Build from accent', () => studio.generate())}
            {button('Generate ' + (s.editing === 'dark' ? 'light' : 'dark') + ' colours', () => studio.generate(true))}
          </View>
          {label('Writing font')}
          <View style={styles.row}>
            {(['serif', 'sans', 'mono'] as const).map((font) =>
              button(titles[font], () => studio.edit({ font }), font === d.font)
            )}
          </View>
          <Text accessibilityLiveRegion="polite" style={{ color: problem ? c.danger : c.success }}>
            {problem || 'Contrast checks passed'}
          </Text>
          {!!problem &&
            !!d.name.trim() &&
            button('Fix contrast', () =>
              studio.edit({ light: repair(d.light, 'light'), dark: repair(d.dark, 'dark') })
            )}
        </>
      ) : (
        <View style={styles.row}>
          {button(custom ? 'Duplicate' : 'Create theme', () => studio.start(variant))}
          {custom && button('Edit', () => studio.start(mode, false))}
          {custom && button('Delete', () => void studio.remove())}
        </View>
      )}
      <View style={styles.row}>
        {button('Cancel', () => {
          pickField(null)
          studio.cancel()
        })}
        {button(
          d ? 'Save & apply' : 'Apply theme',
          () => {
            pickField(null)
            void studio.apply()
          },
          true,
          !!problem
        )}
      </View>
      {!!s.message && (
        <Text accessibilityLiveRegion="polite" style={{ color: c.text }}>
          {s.message}
        </Text>
      )}
      {s.undo && button('Undo', () => void studio.undo())}
    </View>
  )
}
const styles = StyleSheet.create({
  section: { padding: space.lg, gap: space.md },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.sm, flexWrap: 'wrap' },
  grow: { flex: 1 },
  task: { padding: space.sm, borderRadius: radii.control },
  heading: { fontSize: size.title, fontWeight: weight.semibold },
  label: { fontSize: size.ui, fontWeight: weight.semibold },
  input: {
    borderRadius: radii.control,
    minHeight: 48,
    borderWidth: 1,
    paddingHorizontal: space.md,
    fontSize: size.body
  },
  hex: { width: 124, fontFamily: 'monospace' },
  button: {
    minHeight: 48,
    borderWidth: 1,
    paddingHorizontal: space.md,
    borderRadius: radii.control,
    alignItems: 'center',
    justifyContent: 'center',
    flexGrow: 1
  },
  card: { width: '48%', minHeight: 48, gap: space.xs, padding: space.md, borderWidth: 2, borderRadius: radii.card },
  preview: { borderWidth: 1, borderLeftWidth: 14, borderRadius: radii.card, padding: space.lg, gap: space.xs },
  dot: { height: 28, width: 28, borderRadius: radii.pill, borderWidth: 1 },
  swatch: {
    minHeight: 48,
    minWidth: 48,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 2,
    borderRadius: radii.card
  },
  line: { height: 3, width: 28, borderRadius: radii.pill }
})
