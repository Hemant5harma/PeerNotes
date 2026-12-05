import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  ActivityIndicator,
  Alert,
  Image,
  Platform,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
  type GestureResponderEvent
} from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { Copy, Download, Share2, X } from 'lucide-react-native'
import { call } from '../api'
import { userMessage } from '../labels'
import { useNav } from '../nav'
import { performImageAction, type ImageAction, type ImageAttachment } from '../noteActions'
import { useTheme } from '../theme'
import { space, type, weight } from '../theme/tokens'

const GET_TIMEOUT_MS = 60000
const MAX_ZOOM = 4
type Transform = { scale: number; x: number; y: number }
type Touch = { x: number; y: number; distance: number; count: number }
const unzoomed: Transform = { scale: 1, x: 0, y: 0 }

function touchPoint({ nativeEvent: { touches } }: GestureResponderEvent): Touch | null {
  const [first, second] = touches
  if (!first) return null
  if (!second) return { x: first.pageX, y: first.pageY, distance: 0, count: 1 }
  return {
    x: (first.pageX + second.pageX) / 2,
    y: (first.pageY + second.pageY) / 2,
    distance: Math.hypot(first.pageX - second.pageX, first.pageY - second.pageY),
    count: 2
  }
}

export default function ImageViewer() {
  const nav = useNav()
  const { colors } = useTheme()
  const [params] = useState(() => (nav.current.params ?? {}) as { spaceId?: string; hash?: string; caption?: string })
  const { spaceId = '', hash = '', caption } = params
  const [image, setImage] = useState<ImageAttachment | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [action, setAction] = useState<ImageAction | null>(null)
  const acting = useRef(false)
  const [viewport, setViewport] = useState({ width: 0, height: 0 })
  const [zoom, setZoom] = useState(unzoomed)
  const transform = useRef(unzoomed)
  const previousTouch = useRef<Touch | null>(null)

  useEffect(() => {
    if (!spaceId || !hash) {
      setError('Image reference is missing.')
      return
    }

    let cancelled = false
    void call<ImageAttachment>('attachment.get', { spaceId, hash }, { timeoutMs: GET_TIMEOUT_MS })
      .then((attachment) => {
        if (cancelled) return
        if (attachment.mime.startsWith('image/')) setImage(attachment)
        else setError('This attachment is not an image.')
      })
      .catch(() => {
        if (!cancelled) setError('This image could not be loaded.')
      })
    return () => {
      cancelled = true
    }
  }, [spaceId, hash])

  async function perform(next: ImageAction) {
    if (!image || acting.current) return
    acting.current = true
    setAction(next)
    try {
      if (await performImageAction(next, image, hash)) Alert.alert('Image saved')
    } catch (e) {
      Alert.alert('Couldn’t ' + next.toLowerCase() + ' the image', userMessage(e))
    } finally {
      acting.current = false
      setAction(null)
    }
  }

  function moveTouch(event: GestureResponderEvent) {
    const next = touchPoint(event)
    const previous = previousTouch.current
    previousTouch.current = next
    if (!next || !previous || next.count !== previous.count) return
    const current = transform.current
    const ratio = previous.distance > 0 ? next.distance / previous.distance : 1
    const scale = Math.min(MAX_ZOOM, Math.max(1, current.scale * ratio))
    const limitX = (viewport.width * (scale - 1)) / 2
    const limitY = (viewport.height * (scale - 1)) / 2
    const x = Math.max(-limitX, Math.min(limitX, current.x + next.x - previous.x))
    const y = Math.max(-limitY, Math.min(limitY, current.y + next.y - previous.y))
    if (scale === current.scale && x === current.x && y === current.y) return
    transform.current = { scale, x, y }
    setZoom(transform.current)
  }

  const android = Platform.OS === 'android'
  const loading = !image && !error
  const imageCaption = caption || image?.name
  const imageSource = useMemo(() => (image ? { uri: 'data:' + image.mime + ';base64,' + image.data } : null), [image])

  return (
    <SafeAreaView edges={['left', 'right']} style={[styles.container, { backgroundColor: colors.paper }]}>
      <StatusBar hidden />
      <View style={[styles.header, { borderColor: colors.border }]}>
        <TouchableOpacity
          style={styles.close}
          onPress={nav.pop}
          accessibilityRole="button"
          accessibilityLabel="Close image viewer"
        >
          <X size={20} color={colors.text} strokeWidth={1.75} />
        </TouchableOpacity>
        <Text accessibilityRole="header" style={[styles.title, { color: colors.text }]}>
          Image
        </Text>
        {loading ? <ActivityIndicator accessibilityLabel="Loading image" color={colors.accent} /> : null}
      </View>

      <View
        style={[styles.viewport, { backgroundColor: colors.paper2 }]}
        onTouchStart={
          android
            ? (event) => {
                previousTouch.current = touchPoint(event)
              }
            : undefined
        }
        onTouchMove={android ? moveTouch : undefined}
        onTouchEnd={
          android
            ? (event) => {
                previousTouch.current = touchPoint(event)
              }
            : undefined
        }
        onTouchCancel={
          android
            ? () => {
                previousTouch.current = null
              }
            : undefined
        }
        onLayout={({ nativeEvent: { layout } }) => setViewport({ width: layout.width, height: layout.height })}
      >
        {imageSource ? (
          <ScrollView
            style={styles.container}
            contentContainerStyle={styles.scrollContent}
            maximumZoomScale={MAX_ZOOM}
            minimumZoomScale={1}
            pinchGestureEnabled={!android}
            scrollEnabled={!android}
          >
            <View
              style={{ width: viewport.width, height: viewport.height }}
              accessible
              accessibilityRole="image"
              accessibilityLabel={imageCaption || 'Attachment image'}
            >
              <Image
                source={imageSource}
                style={[
                  styles.image,
                  android && { transform: [{ translateX: zoom.x }, { translateY: zoom.y }, { scale: zoom.scale }] }
                ]}
                resizeMode="contain"
              />
            </View>
          </ScrollView>
        ) : (
          <View style={styles.center}>
            {error ? (
              <Text accessibilityRole="alert" style={[styles.error, { color: colors.danger }]}>
                {error}
              </Text>
            ) : (
              <ActivityIndicator size="large" color={colors.accent} />
            )}
          </View>
        )}
      </View>

      {imageCaption ? (
        <Text style={[styles.caption, { color: colors.textMuted, backgroundColor: colors.paper2 }]}>
          {imageCaption}
        </Text>
      ) : null}
      <View style={[styles.footer, { borderColor: colors.border }]}>
        {(
          [
            ['Share', Share2],
            ['Save', Download],
            ['Copy', Copy]
          ] as const
        ).map(([label, Icon]) => (
          <TouchableOpacity
            key={label}
            style={styles.action}
            accessibilityRole="button"
            accessibilityLabel={label + ' image'}
            accessibilityState={{ disabled: !image || action !== null, busy: action === label }}
            disabled={!image || action !== null}
            onPress={() => void perform(label)}
          >
            {action === label ? (
              <ActivityIndicator color={colors.accent} />
            ) : (
              <Icon size={20} color={colors.textMuted} strokeWidth={1.75} />
            )}
            <Text style={[styles.captionText, { color: colors.textMuted }]}>{label}</Text>
          </TouchableOpacity>
        ))}
      </View>
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  header: {
    minHeight: 56,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.xs,
    paddingHorizontal: space.xs,
    borderBottomWidth: 1
  },
  close: { minWidth: 48, minHeight: 48, alignItems: 'center', justifyContent: 'center' },
  title: { flex: 1, fontSize: type.title, fontWeight: weight.semibold },
  viewport: { flex: 1, overflow: 'hidden' },
  scrollContent: { flexGrow: 1, alignItems: 'center', justifyContent: 'center' },
  image: { width: '100%', height: '100%' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: space.xl },
  error: { fontSize: type.body, textAlign: 'center' },
  caption: { fontSize: type.small, textAlign: 'center', paddingHorizontal: space.lg, paddingVertical: space.md },
  footer: { flexDirection: 'row', borderTopWidth: 1 },
  action: {
    flex: 1,
    minWidth: 48,
    minHeight: 56,
    alignItems: 'center',
    justifyContent: 'center',
    gap: space.tight,
    paddingVertical: space.xs
  },
  captionText: { fontSize: type.small, textAlign: 'center' }
})
