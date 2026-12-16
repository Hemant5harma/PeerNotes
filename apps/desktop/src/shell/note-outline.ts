import type { HeadingInfo } from '@peernotes/shared/note-info'
import type { NoteEditorHandle } from '../components/NoteEditor'

export function headingAtLine(headings: readonly Pick<HeadingInfo, 'line'>[], line: number): number | null {
  for (let index = headings.length - 1; index >= 0; index--) {
    if (headings[index].line <= line) return headings[index].line
  }
  return null
}

export function watchNoteInfo(
  editor: Pick<NoteEditorHandle, 'getText' | 'getOutlineLine' | 'subscribeInfo'>,
  onText: (text: string) => void,
  onPosition: (line: number) => void
): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  const unsubscribe = editor.subscribeInfo((event) => {
    if (event === 'position') {
      onPosition(editor.getOutlineLine())
      return
    }
    clearTimeout(timer)
    timer = setTimeout(() => onText(editor.getText()), 250)
  })
  onText(editor.getText())
  onPosition(editor.getOutlineLine())
  return () => {
    clearTimeout(timer)
    unsubscribe()
  }
}
