// Recovery phrase widgets. The words are only ever held in the props/state of
// the screen that uses them: no clipboard writes, no logging, no storage. The
// list is not selectable on screen, so a long-press cannot copy it either.

import React, { useCallback, useMemo, useRef, useState } from 'react'
import { StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native'
import { wordlist } from '@scure/bip39/wordlists/english'

import { useTheme } from '../theme'

import { radii as corner, space as spacing, type as textSize, weight as textWeight } from '../theme/tokens'

// Word-number column; the suggestion chips line up with the input after it.
const ROW_NUM_WIDTH = 28
export const PHRASE_LENGTH = 24
export const emptyWords = (): string[] => Array.from({ length: PHRASE_LENGTH }, () => '')

const wordSet = new Set<string>(wordlist)

/** Read-only numbered list of the 24 words. */
export function PhraseWords({ words }: { words: string[] }) {
  const theme = useTheme()
  return (
    <View
      style={[p.grid, { backgroundColor: theme.colors.paper, borderColor: theme.colors.border }]}
      accessibilityLabel="Your 24 recovery words"
    >
      {words.map((word, i) => (
        <View key={i} style={p.cell} accessible accessibilityLabel={`Word ${i + 1}: ${word}`}>
          <Text style={[p.num, { color: theme.colors.textHint }]} selectable={false}>
            {i + 1}
          </Text>
          <Text style={[p.word, { color: theme.colors.text }]} selectable={false}>
            {word}
          </Text>
        </View>
      ))}
    </View>
  )
}

type InputProps = {
  words: string[]
  onChange: (words: string[]) => void
  /** 0-based index of the word the core said is wrong (INVALID_PHRASE). */
  errorIndex?: number | null
  editable?: boolean
}

/** 24 numbered boxes with word suggestions; pasting several words fills them all. */
export function PhraseInput({ words, onChange, errorIndex = null, editable = true }: InputProps) {
  const theme = useTheme()
  const refs = useRef<(React.ElementRef<typeof TextInput> | null)[]>([])
  const [focused, setFocused] = useState<number | null>(null)

  const focusAt = useCallback((i: number) => {
    if (i >= 0 && i < PHRASE_LENGTH) refs.current[i]?.focus()
    else refs.current[PHRASE_LENGTH - 1]?.blur()
  }, [])

  const setAt = useCallback(
    (i: number, text: string) => {
      const tokens = text
        .toLowerCase()
        .split(/[\s,;]+/)
        .filter((t) => t !== '')
      const next = words.slice()
      if (tokens.length > 1) {
        // Pasted several words: a full phrase fills every box, otherwise it
        // fills from this box onwards.
        const start = tokens.length >= PHRASE_LENGTH ? 0 : i
        tokens.slice(0, PHRASE_LENGTH - start).forEach((t, k) => {
          next[start + k] = t
        })
        onChange(next)
        focusAt(Math.min(PHRASE_LENGTH - 1, start + tokens.length))
        return
      }
      next[i] = tokens[0] ?? ''
      onChange(next)
      // A space after a complete word moves on to the next box.
      if (tokens.length === 1 && /\s$/.test(text) && wordSet.has(tokens[0])) focusAt(i + 1)
    },
    [words, onChange, focusAt]
  )

  const suggestions = useMemo(() => {
    if (focused === null) return []
    const w = words[focused] ?? ''
    if (w === '' || wordSet.has(w)) return []
    return wordlist.filter((x) => x.startsWith(w)).slice(0, 6)
  }, [focused, words])

  const accept = useCallback(
    (i: number, word: string) => {
      const next = words.slice()
      next[i] = word
      onChange(next)
      focusAt(i + 1)
    },
    [words, onChange, focusAt]
  )

  return (
    <View style={p.inputs}>
      {words.map((word, i) => {
        const isFocused = focused === i
        const unknown = word !== '' && !wordSet.has(word) && !isFocused
        const wrong = errorIndex === i || unknown
        const borderColor = wrong ? theme.colors.danger : isFocused ? theme.colors.primary : theme.colors.borderStrong
        return (
          <View key={i}>
            <View style={p.row}>
              <Text style={[p.rowNum, { color: wrong ? theme.colors.danger : theme.colors.textHint }]}>{i + 1}</Text>
              <TextInput
                ref={(el) => {
                  refs.current[i] = el
                }}
                style={[
                  p.field,
                  {
                    color: theme.colors.text,
                    backgroundColor: theme.colors.inputBg,
                    borderColor,
                    borderWidth: wrong || isFocused ? 2 : 1
                  }
                ]}
                value={word}
                editable={editable}
                onChangeText={(t) => {
                  setAt(i, t)
                }}
                onFocus={() => {
                  setFocused(i)
                }}
                onBlur={() => {
                  setFocused((f) => (f === i ? null : f))
                }}
                onSubmitEditing={() => {
                  if (suggestions.length === 1) accept(i, suggestions[0])
                  else focusAt(i + 1)
                }}
                returnKeyType={i === PHRASE_LENGTH - 1 ? 'done' : 'next'}
                blurOnSubmit={false}
                autoCapitalize="none"
                autoCorrect={false}
                spellCheck={false}
                autoComplete="off"
                importantForAutofill="no"
                // visible-password keeps Android keyboards from learning the words.
                keyboardType="visible-password"
                accessibilityLabel={`Word ${i + 1}`}
              />
            </View>
            {isFocused && suggestions.length > 0 ? (
              <View style={p.chips} accessibilityLabel="Word suggestions">
                {suggestions.map((s) => (
                  <TouchableOpacity
                    key={s}
                    onPress={() => {
                      accept(i, s)
                    }}
                    style={[p.chip, { borderColor: theme.colors.borderStrong, backgroundColor: theme.colors.paper }]}
                    accessibilityRole="button"
                    accessibilityLabel={`Use ${s}`}
                  >
                    <Text style={[p.chipText, { color: theme.colors.text }]}>{s}</Text>
                  </TouchableOpacity>
                ))}
              </View>
            ) : null}
          </View>
        )
      })}
    </View>
  )
}

/** Words the person has filled in, in order, when all 24 look valid. */
export function completeWords(words: string[]): string[] | null {
  const clean = words.map((w) => w.trim().toLowerCase())
  return clean.every((w) => wordSet.has(w)) ? clean : null
}

const p = StyleSheet.create({
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    borderWidth: 1,
    borderRadius: corner.card,
    paddingVertical: 8,
    paddingHorizontal: 8
  },
  cell: {
    width: '50%',
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 8,
    paddingHorizontal: 8,
    minHeight: 48
  },
  num: { width: 28, fontSize: textSize.ui },
  word: { fontSize: textSize.body, fontWeight: textWeight.semibold },
  inputs: { gap: 8 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  rowNum: { width: ROW_NUM_WIDTH, fontSize: textSize.ui, textAlign: 'right' },
  field: { flex: 1, minHeight: 48, borderRadius: corner.card, paddingHorizontal: 12, fontSize: textSize.body },
  chips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginLeft: ROW_NUM_WIDTH + spacing.sm,
    marginTop: spacing.sm
  },
  chip: { minHeight: 48, borderWidth: 1, borderRadius: corner.pill, paddingHorizontal: 16, justifyContent: 'center' },
  chipText: { fontSize: textSize.body, fontWeight: textWeight.semibold }
})
