import React, { useEffect, useState } from 'react'
import { InkBook, inkSvg } from '@peernotes/shared/ink'
import { call, onEvent } from '../api'
import { InkPreviews } from './inkPreviews'

function renderPages(body: string) {
  try {
    const pages = new InkBook(body).visible
    return pages.map((page) => ({
      id: page.id,
      saved: new Set(page.strokes.keys()),
      src: 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(inkSvg(page))
    }))
  } catch {
    return null
  }
}

export function InkReader({ body, spaceId, noteId }: { body: string; spaceId: string; noteId: string }) {
  const [pages, setPages] = useState(() => renderPages(body))
  const [failed, setFailed] = useState(false)
  const [previews] = useState(() => new InkPreviews())
  useEffect(() => {
    const target = { spaceId, noteId, inkPreview: true }
    let disposed = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let request = 0
    async function read() {
      const version = ++request
      try {
        const value = await call<{ body: string }>('notes.inkRead', target)
        if (disposed || version !== request) return
        setPages(renderPages(value.body))
        setFailed(false)
      } catch {
        if (!disposed) setFailed(true)
      }
    }
    const stop = onEvent((event, data) => {
      const d = data as { spaceId?: string; noteId?: string; writer?: string; line?: string } | undefined
      if (d?.spaceId !== spaceId) return
      if (event === 'ink.preview' && d.noteId === noteId && d.writer && d.line) {
        previews.receive(d.writer, d.line)
        return
      }
      if (event === 'note.reload' || (event === 'note.remoteUpdate' && d.noteId === noteId)) {
        timer ??= setTimeout(() => {
          timer = undefined
          void read()
        }, 100)
      }
    })
    const opened = call('notes.open', target)
    void opened.then(read, () => {
      if (!disposed) setFailed(true)
    })
    return () => {
      disposed = true
      stop()
      previews.clear()
      clearTimeout(timer)
      void opened.then(() => call('notes.close', target)).catch(() => {})
    }
  }, [spaceId, noteId, previews])
  return (
    <div style={{ overflow: 'auto', height: '100%', padding: '12px 20px', width: '100%' }}>
      <p role="status">
        {failed
          ? 'Couldn’t refresh the handwriting. Reopen this note to retry.'
          : !pages
            ? 'This version cannot display the handwriting.'
            : 'Handwritten note · Edit on Android'}
      </p>
      {pages?.map((page, i) => (
        <div
          key={page.id}
          style={{
            position: 'relative',
            width: '100%',
            maxWidth: 860,
            aspectRatio: '1024 / 1448',
            margin: '16px auto'
          }}
        >
          <img
            src={page.src}
            loading="lazy"
            alt={'Handwritten page ' + (i + 1)}
            onLoad={() => previews.loaded(page.id)}
            style={{ display: 'block', width: '100%', height: '100%' }}
          />
          <svg
            ref={(svg) => previews.mount(page.id, svg, page.saved)}
            aria-hidden="true"
            viewBox="0 0 1024 1448"
            fill="none"
            strokeLinecap="round"
            strokeLinejoin="round"
            style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none' }}
          />
        </div>
      ))}
      {pages?.length === 0 && <p>All pages were removed. Restore pages on Android.</p>}
    </div>
  )
}
