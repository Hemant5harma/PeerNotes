import React, { useCallback } from 'react'
import { Platform, Pressable, StyleSheet, ToastAndroid, View, type PressableStateCallbackType } from 'react-native'
import {
  Bold,
  CheckSquare,
  ChevronDown,
  CodeXml,
  Heading,
  Highlighter,
  Image,
  Indent,
  Italic,
  Link,
  List,
  ListOrdered,
  Outdent,
  Plus,
  Quote,
  SquareCode,
  Strikethrough,
  MoreVertical,
  Redo2,
  Undo2
} from 'lucide-react-native'
import * as Haptics from 'expo-haptics'

import { useTheme } from '../theme'
import type { BarItemId } from '@peernotes/shared/format-toolbar'

import { radii as corner } from '../theme/tokens'
export interface KeyboardBarProps {
  items: BarItemId[]
  canUndo: boolean
  onCommand: (name: string, arg?: string) => void
  onPlus: () => void
  onPhoto: () => void
  onHide: () => void
  plusOpen: boolean
}

const ICONS: Record<BarItemId, { icon: React.ComponentType<{ size: number; color: string }>; label: string }> = {
  plus: { icon: Plus, label: 'More options' },
  checklist: { icon: CheckSquare, label: 'Checklist' },
  bullet: { icon: List, label: 'Bullet list' },
  heading: { icon: Heading, label: 'Heading' },
  photo: { icon: Image, label: 'Photo or file' },
  undo: { icon: Undo2, label: 'Undo (long-press for redo)' },
  redo: { icon: Redo2, label: 'Redo' },
  more: { icon: MoreVertical, label: 'More editor actions' },
  hide: { icon: ChevronDown, label: 'Hide keyboard' },
  outdent: { icon: Outdent, label: 'Outdent' },
  indent: { icon: Indent, label: 'Indent' },
  numbered: { icon: ListOrdered, label: 'Numbered list' },
  bold: { icon: Bold, label: 'Bold' },
  italic: { icon: Italic, label: 'Italic' },
  highlight: { icon: Highlighter, label: 'Highlight' },
  link: { icon: Link, label: 'Link' },
  strike: { icon: Strikethrough, label: 'Strike' },
  code: { icon: CodeXml, label: 'Inline code' },
  quote: { icon: Quote, label: 'Quote' },
  codeblock: { icon: SquareCode, label: 'Code block' }
}

const COMMAND_FOR: Partial<Record<BarItemId, string>> = {
  checklist: 'checklist',
  bullet: 'list',
  heading: 'heading',
  numbered: 'numbered',
  outdent: 'outdent',
  indent: 'indent',
  bold: 'bold',
  italic: 'italic',
  highlight: 'highlight',
  link: 'link',
  strike: 'strike',
  code: 'code',
  quote: 'quote',
  codeblock: 'codeblock',
  undo: 'undo'
}

export function KeyboardBar({ items, canUndo, onCommand, onPlus, onPhoto, onHide, plusOpen }: KeyboardBarProps) {
  const theme = useTheme()

  const onPress = useCallback(
    (id?: BarItemId) => {
      if (!id) return
      if (id === 'plus') {
        onPlus()
        return
      }
      if (id === 'photo') {
        onPhoto()
        return
      }
      if (id === 'hide') {
        onHide()
        return
      }
      const cmd = COMMAND_FOR[id]
      if (cmd) onCommand(cmd)
    },
    [onCommand, onPlus, onPhoto, onHide]
  )

  const onLongPress = useCallback(
    (id?: BarItemId) => {
      if (id !== 'undo') return
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {
        // Ignore: haptics may be disabled; the redo still happens.
      })
      onCommand('redo')
      if (Platform.OS === 'android') {
        ToastAndroid.show('Redo', ToastAndroid.SHORT)
      }
    },
    [onCommand]
  )

  const baseColor = theme.colors.text

  return (
    <View style={[styles.bar, { backgroundColor: theme.colors.bgElevated, borderTopColor: theme.colors.border }]}>
      {items.map((id) => {
        const conf = ICONS[id]
        const disabled = id === 'undo' && !canUndo
        const active = id === 'plus' && plusOpen
        return (
          <Pressable
            key={id}
            style={({ pressed }: PressableStateCallbackType) => [
              styles.button,
              (pressed || active) && { backgroundColor: theme.colors.selected }
            ]}
            onPress={() => onPress(id)}
            onLongPress={() => onLongPress(id)}
            disabled={disabled}
            accessibilityLabel={conf.label}
            accessibilityRole="button"
          >
            <conf.icon size={22} color={disabled ? theme.colors.textHint : baseColor} />
          </Pressable>
        )
      })}
    </View>
  )
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-evenly',
    height: 48,
    borderTopWidth: StyleSheet.hairlineWidth
  },
  button: {
    flex: 1,
    minWidth: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: corner.control
  }
})
