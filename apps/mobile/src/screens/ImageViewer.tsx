import React, { useCallback, useEffect, useMemo, useState } from 'react'
import {
  ActivityIndicator,
  Alert,
  Dimensions,
  Image,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  TouchableOpacity,
  View
} from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { X } from 'lucide-react-native'

import { call } from '../api'
import { useNav } from '../nav'
import { useTheme } from '../theme'
import type { Space } from '../types'

import { radii as corner, type as textSize } from '../theme/tokens'
const GET_TIMEOUT_MS = 60000

export default function ImageViewer() {
  const nav = useNav()
  const theme = useTheme()
  const styles = useStyles()

  const params = useMemo(() => (nav.current.params ?? {}) as { spaceId?: string; hash?: string }, [nav.current.params])
  const spaceId = params.spaceId ?? ''
  const hash = params.hash ?? ''

  const [dataUrl, setDataUrl] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [writable, setWritable] = useState(false)

  const goBack = useCallback(() => {
    nav.pop()
  }, [nav])

  useEffect(() => {
    if (spaceId === '' || hash === '') {
      setError('Image reference is missing.')
      setLoading(false)
      return
    }
    let cancelled = false
    call<{ mime: string; data: string }>('attachment.get', { spaceId, hash }, { timeoutMs: GET_TIMEOUT_MS }).then(
      (a) => {
        if (cancelled) return
        if (a.mime.startsWith('image/')) {
          setDataUrl(`data:${a.mime};base64,${a.data}`)
          setError(null)
        } else {
          setDataUrl(null)
          setError('This attachment is not an image.')
        }
        setLoading(false)
      },
      () => {
        if (cancelled) return
        setDataUrl(null)
        setError('This image could not be loaded.')
        setLoading(false)
      }
    )
    return () => {
      cancelled = true
    }
  }, [spaceId, hash])

  // C11: "Remove from note" is only offered when the space is writable.
  useEffect(() => {
    if (spaceId === '') return
    let cancelled = false
    void (async () => {
      try {
        const list = await call<Space[]>('spaces.list', {})
        const space = list.find((s) => s.spaceId === spaceId)
        if (!cancelled) setWritable(space?.writable ?? false)
      } catch {
        if (!cancelled) setWritable(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [spaceId])

  const onLongPress = useCallback(() => {
    const buttons: { text: string; onPress?: () => void; style?: 'destructive' | 'cancel' }[] = []
    if (writable) {
      buttons.push({
        text: 'Remove from note',
        style: 'destructive',
        onPress: () => {
          // The core viewer is read-only; removing the reference from the note body
          // requires coordinating with the editor, so we report that limitation
          // instead of silently doing nothing.
          Alert.alert('Not supported yet', 'Remove the image reference from the note manually.')
        }
      })
    }
    buttons.push({ text: 'Close', style: 'cancel' })
    Alert.alert('Image', '', buttons)
  }, [writable])

  return (
    <SafeAreaView edges={['top', 'left', 'right']} style={[styles.container, { backgroundColor: theme.colors.bg }]}>
      <StatusBar hidden />
      <View style={styles.header}>
        <TouchableOpacity
          style={[styles.closeButton, { borderColor: theme.colors.border }]}
          onPress={goBack}
          accessibilityLabel="Close image viewer"
        >
          <X size={22} color={theme.colors.text} />
        </TouchableOpacity>
        {loading ? <ActivityIndicator size="small" color={theme.colors.primary} /> : null}
      </View>

      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.scrollContent}
        maximumZoomScale={4}
        minimumZoomScale={1}
        pinchGestureEnabled
      >
        {dataUrl ? (
          <TouchableOpacity activeOpacity={1} onLongPress={onLongPress}>
            <Image
              source={{ uri: dataUrl }}
              style={styles.image}
              resizeMode="contain"
              accessible
              accessibilityLabel="Attachment image"
            />
          </TouchableOpacity>
        ) : error ? (
          <View style={styles.center}>
            <Text style={[styles.error, { color: theme.colors.danger }]}>{error}</Text>
          </View>
        ) : (
          <View style={styles.center}>
            <ActivityIndicator size="large" color={theme.colors.primary} />
          </View>
        )}
      </ScrollView>
    </SafeAreaView>
  )
}

function useStyles() {
  const { width, height } = Dimensions.get('window')
  return useMemo(
    () =>
      StyleSheet.create({
        container: {
          flex: 1
        },
        header: {
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          paddingHorizontal: 12,
          paddingVertical: 8
        },
        closeButton: {
          width: 44,
          height: 44,
          borderRadius: corner.pill,
          borderWidth: 1,
          alignItems: 'center',
          justifyContent: 'center'
        },
        scroll: {
          flex: 1
        },
        scrollContent: {
          minWidth: width,
          minHeight: height - 120,
          alignItems: 'center',
          justifyContent: 'center'
        },
        image: {
          width: width - 32,
          height: height - 140,
          marginHorizontal: 16
        },
        center: {
          flex: 1,
          alignItems: 'center',
          justifyContent: 'center',
          padding: 24
        },
        error: {
          fontSize: textSize.body,
          textAlign: 'center'
        }
      }),
    [width, height]
  )
}
