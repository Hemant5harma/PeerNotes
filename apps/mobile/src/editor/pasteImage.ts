// "Paste image" host action: Android WebViews don't deliver
// image pastes to the page, so the ＋ panel offers an explicit paste that
// reads the clipboard here and feeds the bytes to the editor through the same
// `insertImage` bridge command the editor's own paste/drop path uses.

import * as Clipboard from 'expo-clipboard'

/** An image handed to the editor's `insertImage` bridge command — the same
 * shape as `ImageFile` in packages/editor/src/paste.ts. */
export interface ImageFile {
  name: string
  mime: string
  base64: string
  width: number
  height: number
}

/**
 * Reads an image from the clipboard, if any, and sends it to the editor as an
 * `insertImage` bridge command. Resolves to `true` when an image was sent,
 * `false` when the clipboard holds no image; failures reject.
 */
async function readClipboardImage(postToWeb: (type: string, payload: object) => void): Promise<boolean> {
  const img = await Clipboard.getImageAsync({ format: 'png' })
  if (img == null) return false
  // getImageAsync prepends a data-URL prefix; the editor wants raw base64.
  const base64 = img.data.replace(/^data:image\/png;base64,/, '')
  const file: ImageFile = {
    name: 'Pasted image',
    mime: 'image/png',
    base64,
    width: img.size.width,
    height: img.size.height
  }
  postToWeb('command', { name: 'insertImage', arg: JSON.stringify(file) })
  return true
}

/**
 * Reads an image from the clipboard, if any, and sends it to the editor as an
 * `insertImage` bridge command (the editor then scales and inserts it, and
 * asks the host to persist it via the `insertImage` bridge message).
 *
 * Does nothing when the clipboard holds no image; reports failures through
 * `onError`. No UI lives here — the caller decides how the error is shown.
 */
export async function pasteImageFromClipboard(
  postToWeb: (type: string, payload: object) => void,
  onError: (message: string) => void
): Promise<void> {
  try {
    await readClipboardImage(postToWeb)
  } catch {
    onError('Couldn\u2019t paste image.')
  }
}

/**
 * Boolean variant used by the ＋ panel: resolves to `true` when an image was
 * found and sent, `false` when the clipboard holds no image (the panel then
 * tells the user there is nothing to paste). Failures are reported through
 * the optional `onError` and also resolve to `false`.
 */
export async function insertImageFromClipboard(
  postToWeb: (type: string, payload: object) => void,
  onError?: (message: string) => void
): Promise<boolean> {
  try {
    return await readClipboardImage(postToWeb)
  } catch {
    onError?.('Couldn\u2019t paste image.')
    return false
  }
}
