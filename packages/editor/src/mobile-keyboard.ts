import { mobileShortcut } from '@peernotes/shared/format-toolbar'
import { runFormatCommand } from './commands.ts'
import type { EditorHandle } from './editor.ts'

export function bindMobileEditorKeys(
  root: HTMLElement,
  editor: Pick<EditorHandle, 'view' | 'focus'>,
  openFind: () => void
): () => void {
  const onKeyDown = (event: KeyboardEvent) => {
    const { view } = editor
    if (event.defaultPrevented || event.isComposing || view.composing) return
    const title = root.querySelector<HTMLInputElement>('.pn-document-title input')
    const inTitle = title !== null && event.target === title
    const inBody = event.target === view.contentDOM && view.hasFocus
    const shortcut = mobileShortcut(event)
    if (shortcut === 'find') {
      event.preventDefault()
      openFind()
      return
    }
    if (view.state.readOnly || (!inTitle && !inBody)) return
    if (shortcut && inBody) {
      event.preventDefault()
      runFormatCommand(view, shortcut)
      return
    }
    if (event.ctrlKey || event.shiftKey || event.altKey || event.metaKey) return
    if (
      inTitle &&
      (event.key === 'ArrowDown' || event.key === 'Enter') &&
      title.selectionStart === title.value.length &&
      title.selectionEnd === title.value.length
    ) {
      event.preventDefault()
      view.dispatch({ selection: { anchor: 0 }, scrollIntoView: true })
      editor.focus()
    } else if (inBody && title && (event.key === 'ArrowUp' || event.key === 'Backspace')) {
      const { main, ranges } = view.state.selection
      if (ranges.length !== 1 || main.from !== 0 || main.to !== 0) return
      event.preventDefault()
      title.focus()
      title.setSelectionRange(title.value.length, title.value.length)
    }
  }
  // Run before CodeMirror's keymaps so each chord executes just one command.
  const capture = { capture: true }
  root.addEventListener('keydown', onKeyDown, capture)
  return () => root.removeEventListener('keydown', onKeyDown, capture)
}
