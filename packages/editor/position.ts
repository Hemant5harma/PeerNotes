export interface EditorPosition {
  line: number
  anchor: number
  head: number
}

export function parseEditorPosition(value: string): EditorPosition | undefined {
  try {
    const position = JSON.parse(value) as EditorPosition | null
    if (
      position &&
      Number.isSafeInteger(position.line) &&
      position.line >= 1 &&
      Number.isSafeInteger(position.anchor) &&
      position.anchor >= 0 &&
      Number.isSafeInteger(position.head) &&
      position.head >= 0
    ) {
      return position
    }
  } catch {
    // Ignore malformed positions from local storage or the WebView.
  }
}
