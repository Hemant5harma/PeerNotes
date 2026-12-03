import React, { useCallback, useEffect, useRef } from 'react'
import { Animated, PanResponder, StyleSheet, TouchableOpacity, View, useWindowDimensions } from 'react-native'

import { NoteInfoPanel } from './noteinfo/NoteInfoPanel'
import { useBackHandler } from '../nav'
import { useTheme } from '../theme'

export interface NoteSheetProps {
  /** Whether the sheet is visible. */
  open: boolean
  /** Space id for the note being inspected. */
  spaceId: string
  /** Note id being inspected. */
  noteId: string
  /** Called once the close animation finishes. */
  onClose: () => void
  /** Called after the user confirms Delete inside the sheet and it succeeded. */
  onAfterDelete?: () => void
  /** Called when a heading in the Outline tab is tapped; the sheet closes first. */
  onJumpToLine?: (line: number) => void
}

const SLIDE_MS = 220

export function NoteSheet({ open, spaceId, noteId, onClose, onAfterDelete, onJumpToLine }: NoteSheetProps) {
  const theme = useTheme()
  const { width: screenWidth } = useWindowDimensions()
  const panelWidth = Math.min(360, Math.round(screenWidth * 0.88))

  // Animate from fully off-screen right (panelWidth) to 0.
  const slideAnim = useRef(new Animated.Value(panelWidth)).current
  const closingRef = useRef(false)

  // Latest props for the long-lived PanResponder and animation callbacks.
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  const panelWidthRef = useRef(panelWidth)
  panelWidthRef.current = panelWidth

  useEffect(() => {
    if (!open) return
    closingRef.current = false
    slideAnim.setValue(panelWidthRef.current)
    Animated.timing(slideAnim, {
      toValue: 0,
      duration: SLIDE_MS,
      useNativeDriver: true
    }).start()
    return () => {
      slideAnim.stopAnimation()
    }
  }, [open, slideAnim])

  const close = useCallback(() => {
    if (closingRef.current) return
    closingRef.current = true
    Animated.timing(slideAnim, {
      toValue: panelWidthRef.current,
      duration: SLIDE_MS,
      useNativeDriver: true
    }).start(() => {
      onCloseRef.current()
    })
  }, [slideAnim])

  const closeRef = useRef(close)
  closeRef.current = close

  const onBack = useCallback(() => {
    if (!open) return false
    close()
    return true
  }, [open, close])
  useBackHandler(onBack)

  // Swipe right to close. Only claim clearly horizontal drags so tab content can scroll.
  const panResponder = useRef(
    PanResponder.create({
      onMoveShouldSetPanResponder: (_, g) => g.dx > 12 && Math.abs(g.dx) > Math.abs(g.dy) * 2,
      onPanResponderMove: (_, g) => {
        slideAnim.setValue(Math.max(0, g.dx))
      },
      onPanResponderRelease: (_, g) => {
        if (g.dx > panelWidthRef.current * 0.25 || g.vx > 0.5) {
          closeRef.current()
        } else {
          Animated.spring(slideAnim, { toValue: 0, friction: 8, useNativeDriver: true }).start()
        }
      },
      onPanResponderTerminate: () => {
        Animated.spring(slideAnim, { toValue: 0, friction: 8, useNativeDriver: true }).start()
      }
    })
  ).current

  if (!open) return null

  return (
    <View style={[StyleSheet.absoluteFill, styles.overlay]} pointerEvents="box-none">
      <TouchableOpacity
        style={[StyleSheet.absoluteFill, { backgroundColor: theme.colors.scrim }]}
        activeOpacity={1}
        onPress={close}
        accessibilityRole="button"
        accessibilityLabel="Close note info"
      />
      <Animated.View
        style={[
          styles.panel,
          {
            width: panelWidth,
            backgroundColor: theme.colors.bg,
            borderLeftColor: theme.colors.border,
            transform: [{ translateX: slideAnim }]
          }
        ]}
        {...panResponder.panHandlers}
      >
        <NoteInfoPanel
          spaceId={spaceId}
          noteId={noteId}
          edges={['top', 'right', 'bottom']}
          openMode="push"
          closeLabel="Close"
          onClose={close}
          onJumpToLine={
            onJumpToLine
              ? (line) => {
                  close()
                  onJumpToLine(line)
                }
              : undefined
          }
          onAfterDelete={() => {
            onAfterDelete?.()
          }}
        />
      </Animated.View>
    </View>
  )
}

const styles = StyleSheet.create({
  overlay: {
    zIndex: 50,
    elevation: 50
  },
  panel: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    borderLeftWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden'
  }
})
