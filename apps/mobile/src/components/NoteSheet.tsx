import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AccessibilityInfo,
  Animated,
  PanResponder,
  StyleSheet,
  TouchableOpacity,
  View,
  useWindowDimensions
} from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'

import { NoteInfoPanel } from './noteinfo/NoteInfoPanel'
import { useBackHandler } from '../nav'
import { DETAILS_PANE_WIDTH, detailsDragSnap, detailsLayout } from '../sheetState'
import { useTheme } from '../theme'
import { radii } from '../theme/tokens'

export interface NoteSheetProps {
  open: boolean
  docked?: boolean
  spaceId: string
  noteId: string
  onClose: () => void
  onJumpToLine?: (line: number) => void
}

const SLIDE_MS = 220

export function NoteSheet({ open, ...props }: NoteSheetProps) {
  if (!open) return null
  return <OpenDetails key={`${props.spaceId}:${props.noteId}`} {...props} />
}

function OpenDetails({ spaceId, noteId, onClose, onJumpToLine, docked }: Omit<NoteSheetProps, 'open'>) {
  const theme = useTheme()
  const insets = useSafeAreaInsets()
  const window = useWindowDimensions()
  const [hostHeight, setHostHeight] = useState<number | null>(null)
  // The app shell already reserves the bottom inset. Absolute layout inside
  // the editor includes the top inset, so subtract it once here.
  const availableHeight = (hostHeight ?? window.height - insets.bottom) - insets.top
  const { pane, compactHeight, expandedHeight } = detailsLayout(window.width, availableHeight)
  const [expanded, setExpanded] = useState(false)
  const targetHeight = expanded ? expandedHeight : compactHeight
  const height = useRef(new Animated.Value(0)).current
  const paneOffset = useRef(new Animated.Value(DETAILS_PANE_WIDTH)).current
  const closing = useRef(false)
  const afterClose = useRef(onClose)
  const reduceMotion = useRef(false)
  afterClose.current = onClose

  useEffect(() => {
    let active = true
    void AccessibilityInfo.isReduceMotionEnabled().then((value) => {
      if (active) reduceMotion.current = value
    })
    const subscription = AccessibilityInfo.addEventListener('reduceMotionChanged', (value) => {
      reduceMotion.current = value
    })
    return () => {
      active = false
      subscription.remove()
      height.stopAnimation()
      paneOffset.stopAnimation()
    }
  }, [height, paneOffset])

  const animate = useCallback(
    (toHeight: number, toOffset: number, done?: () => void) => {
      Animated.timing(pane ? paneOffset : height, {
        toValue: pane ? toOffset : toHeight,
        duration: reduceMotion.current ? 0 : SLIDE_MS,
        useNativeDriver: pane
      }).start(({ finished }) => {
        if (finished) done?.()
      })
    },
    [height, pane, paneOffset]
  )

  useEffect(() => {
    if (!closing.current) animate(targetHeight, 0)
  }, [animate, targetHeight])

  const close = useCallback(() => {
    if (closing.current) return
    closing.current = true
    animate(0, DETAILS_PANE_WIDTH, () => afterClose.current())
  }, [animate])

  const onBack = useCallback(() => {
    close()
    return true
  }, [close])
  useBackHandler(onBack, 'overlay')

  const verticalDrag = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponderCapture: (_, { dx, dy }) =>
          !closing.current && Math.abs(dy) > 8 && Math.abs(dy) > Math.abs(dx) * 2,
        onPanResponderMove: (_, { dy }) => {
          if (!closing.current) height.setValue(Math.max(0, Math.min(expandedHeight, targetHeight - dy)))
        },
        onPanResponderRelease: (_, { dy, vy }) => {
          if (closing.current) return
          const snap = detailsDragSnap(expanded, dy, vy)
          if (snap === 'closed') {
            close()
          } else if ((snap === 'expanded') !== expanded) {
            setExpanded(snap === 'expanded')
          } else {
            animate(targetHeight, 0)
          }
        },
        onPanResponderTerminate: () => {
          if (!closing.current) animate(targetHeight, 0)
        }
      }),
    [animate, close, expanded, expandedHeight, height, targetHeight]
  )

  const horizontalDrag = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponder: (_, { dx, dy }) => !closing.current && dx > 12 && dx > Math.abs(dy) * 2,
        onPanResponderMove: (_, { dx }) => {
          if (!closing.current) paneOffset.setValue(Math.max(0, dx))
        },
        onPanResponderRelease: (_, { dx, vx }) => {
          if (closing.current) return
          if (dx > DETAILS_PANE_WIDTH * 0.25 || vx > 0.5) close()
          else animate(targetHeight, 0)
        },
        onPanResponderTerminate: () => {
          if (!closing.current) animate(targetHeight, 0)
        }
      }),
    [animate, close, paneOffset, targetHeight]
  )

  const jumpToLine = onJumpToLine
    ? (line: number) => {
        if (closing.current) return
        onJumpToLine(line)
        if (!pane) close()
      }
    : undefined

  return (
    <View
      style={[docked ? [styles.dock, { right: insets.right }] : StyleSheet.absoluteFill, styles.overlay]}
      pointerEvents="box-none"
      onLayout={(event) => setHostHeight(event.nativeEvent.layout.height)}
    >
      {pane ? null : (
        <TouchableOpacity
          style={[StyleSheet.absoluteFill, { backgroundColor: theme.colors.scrim }]}
          activeOpacity={1}
          onPress={close}
          accessibilityRole="button"
          accessibilityLabel="Close details sheet"
        />
      )}
      <Animated.View
        style={[
          styles.panel,
          { backgroundColor: theme.colors.paper, borderColor: theme.colors.borderStrong },
          pane
            ? [styles.pane, { top: insets.top, width: DETAILS_PANE_WIDTH, transform: [{ translateX: paneOffset }] }]
            : [styles.sheet, { height }]
        ]}
        accessibilityViewIsModal={!pane}
        {...(pane ? horizontalDrag.panHandlers : {})}
      >
        <NoteInfoPanel
          spaceId={spaceId}
          noteId={noteId}
          edges={pane ? (docked ? [] : ['right']) : ['left', 'right']}
          pane={pane}
          onClose={close}
          onJumpToLine={jumpToLine}
          dragHandlers={pane ? undefined : verticalDrag.panHandlers}
          expanded={expanded}
          onToggleExpand={!pane && expandedHeight > compactHeight ? () => setExpanded((value) => !value) : undefined}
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
  dock: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    width: DETAILS_PANE_WIDTH,
    overflow: 'hidden'
  },
  panel: {
    position: 'absolute',
    right: 0,
    bottom: 0,
    overflow: 'hidden'
  },
  pane: {
    borderLeftWidth: 1
  },
  sheet: {
    left: 0,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopLeftRadius: radii.dialog,
    borderTopRightRadius: radii.dialog
  }
})
