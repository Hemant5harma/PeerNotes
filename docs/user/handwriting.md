# Handwritten notes on Android

In a writable space, tap the arrow beside **New note** and choose **Handwritten note**. A blank page opens with the pen selected. Tap the title to rename it. Go to **Settings → Editor → Default new note** to start with Text, Handwritten or Ask on this device. Long-pressing the main button also opens the chooser.

Text notes still have [Insert → Drawing](pen-drawing.md). That feature uses its own beta setting and saves a picture. The handwriting editor works independently.

<img src="../assets/android/choose-note-type.png" width="230" alt="The arrow beside New note opens a choice of text, handwriting or a checklist" />
<img src="../assets/android/handwriting-plain.png" width="230" alt="A sketch on a plain page after reopening the note" />
<img src="../assets/android/handwriting-paper.png" width="230" alt="Paper options with Plain selected above Ruled, Dotted and Grid" />

## Writing

- Write with a stylus. Scroll with a finger and pinch with two fingers to zoom. On a device without a pen, tap the page and choose **Write with finger**, or use **Note options**. In finger mode, move the paper with two fingers.
- Tap the selected pen or highlighter again to change the color or thickness. The eraser removes whole strokes. Hold the primary stylus button while writing to erase on supported pens.
- Draw a loop with the lasso to select marks. Drag to move them, or use the selection bar to resize, copy or delete them. Undo and Redo apply to your own actions during this editing session.
- In **Note options → Paper**, choose **Plain**, **Ruled**, **Dotted** or **Grid**. Plain paper has no lines or dots. Changing paper keeps the writing in place. New pages inherit the current paper.
- Tap **+** to add a page. Tap the counter to see thumbnails and jump between pages. On large tablets use **Pages** to show or hide the side panel. The notebook menu also lets you move, duplicate or remove pages. Look below the thumbnails to restore a removed page.
- Choose **Focus** to hide the toolbar. **Show tools** brings it back. Use **Share current page as PNG** or **Share all pages as PDF** to send a copy through Android.

<img src="../assets/android/handwriting-tablet.png" width="700" alt="A tablet showing the page list, a plain first page and blue writing on a ruled second page" />

## Saving and sync

Completed strokes save automatically. **Saved here** means PeerNotes recorded your edits on this device. Other devices receive them when a connection is available. Keep the app open until pending edits finish saving. If a save fails, use **Retry**. Unfinished pen movement is not a confirmed save.

### Live handwriting preview (experimental)

With 0.3.0-beta.3 or later on both devices, open the same handwritten note on desktop and Android. On Android, turn on **Note options → Live handwriting preview**. The pen and highlighter appear on the desktop page as you move. For a recording, capture the desktop window and keep the page you are writing on in view.

Anyone viewing the note on a compatible, connected desktop can briefly see marks you cancel. The option starts off and resets when you close the note. Previews can skip points or disappear on a slow connection. Completed strokes still sync normally, including to older devices.

### Viewing and presenting on desktop

Handwritten notes open with **Match theme**. The paper and guides follow your desktop theme, and the pen colors adjust for contrast as you write. Choose **Original white** above the note to see the original paper and ink colors. This choice lasts while that view is open. It leaves saved strokes, exports and other devices unchanged.

To record a lesson, open the same note on both devices and enable **Live handwriting preview** on Android. On desktop, click **Present in full screen** at the right end of the handwriting toolbar. The controls hide after two seconds. Move the pointer to bring them back. Scroll to follow the writing, or use the left and right arrow keys to change pages. Press **Esc** to return to the desktop view.

An editor in the same space can write on another Android device. Separate strokes merge when devices reconnect. An eraser removes the marks it touched, including marks made by another person. Removed pages retain their contents for recovery. Open **History** to inspect saved versions.

Updated desktop apps display handwriting read-only. Update linked devices before use. Older versions and external Markdown tools may display a header and pen records. Editing these records as ordinary text can damage the notebook. A readable Git backup includes these records. Search for a note by its title. PeerNotes does not index words written in ink.

## Read a handwritten page with AI

On desktop and Android, select [ChatGPT in AI writing](ai-writing.md#use-a-chatgpt-plan) and use **Transcribe page** to send a single page image after confirmation. Use a model that accepts images, then compare the returned text with the original. Your handwriting stays unchanged.

For an external assistant, [enable saved page access](mcp.md#share-saved-handwriting) for that desktop MCP connection and grant a read-only folder. The assistant can request one saved page at a time and may send it to its provider. Live pen movements stay out of the image. Private notes stay hidden.
