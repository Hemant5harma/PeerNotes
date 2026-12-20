import type { LayoutChangeEvent, NativeScrollEvent, NativeSyntheticEvent } from 'react-native'
import { getListScroll, rememberListScroll } from './screenMemory'

export function listScroll(
  spaceId: string,
  folderId: string | null | undefined,
  scrollToOffset: (options: { offset: number; animated: boolean }) => void
) {
  const offset = getListScroll(spaceId, folderId)
  const target = offset
  let contentHeight = 0
  let viewportHeight = 0
  let restoring = target > 0
  let scrollingToTop = false

  const restore = () => {
    if (!restoring || viewportHeight === 0) return
    const available = contentHeight - viewportHeight
    if (available > 0) scrollToOffset({ offset: Math.min(target, available), animated: false })
  }

  return {
    contentOffset: { x: 0, y: offset },
    scrollEventThrottle: 16,
    onLayout: ({ nativeEvent }: LayoutChangeEvent) => {
      viewportHeight = nativeEvent.layout.height
      restore()
    },
    onContentSizeChange: (_width: number, height: number) => {
      contentHeight = height
      restore()
    },
    onScroll: ({ nativeEvent }: NativeSyntheticEvent<NativeScrollEvent>) => {
      const y = nativeEvent.contentOffset.y
      // Android may report zero or a partial offset while variable-height rows are still mounting.
      if (restoring && (contentHeight - viewportHeight + 1 < target || y + 1 < target)) return
      if (scrollingToTop && y > 1) return
      restoring = false
      scrollingToTop = false
      rememberListScroll(spaceId, folderId, y)
    },
    onScrollBeginDrag: () => {
      restoring = false
      scrollingToTop = false
    },
    scrollToTop: () => {
      restoring = false
      scrollingToTop = true
      rememberListScroll(spaceId, folderId, 0)
      scrollToOffset({ offset: 0, animated: true })
    }
  }
}
