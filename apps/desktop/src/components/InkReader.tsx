import React, { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { ChevronDown, ChevronLeft, ChevronRight, Contrast, Maximize, Minimize, PenLine } from 'lucide-react'
import { InkBook, inkLayer, originalInk, type Paper } from '@peernotes/shared/ink'
import { inkTheme } from '@peernotes/shared/ink-theme'
import { call, onEvent } from '../api'
import { InkPreviews } from './inkPreviews'
import { TranscribePage } from '../screens/ai/TranscribePage'
import './InkReader.css'

function observeTheme(update: () => void) {
  const observer = new MutationObserver(update)
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-mode', 'data-theme', 'style']
  })
  const system = window.matchMedia('(prefers-color-scheme: dark)')
  system.addEventListener('change', update)
  return () => {
    observer.disconnect()
    system.removeEventListener('change', update)
  }
}

function currentTheme() {
  const root = document.documentElement
  const style = getComputedStyle(root)
  // The production CSS optimiser shortens colours like pure black and white.
  const hex = (key: string) =>
    style
      .getPropertyValue(key)
      .trim()
      .replace(/^#([\da-f])([\da-f])([\da-f])$/i, '#$1$1$2$2$3$3')
  return [hex('--paper'), hex('--ink'), root.dataset.theme].join(' ')
}

function readPages(body: string) {
  try {
    return new InkBook(body).visible
  } catch {
    return null
  }
}

// Keep guides anchored to the 1024 x 1448 page, even in the margins on wide displays.
function Guides({ paper }: { paper: Paper }) {
  const id = useId()
  if (paper === 'plain') return null
  return (
    <svg className="ink-guides" viewBox="0 0 1024 1448" aria-hidden="true">
      <defs>
        <pattern id={id} patternUnits="userSpaceOnUse" width="48" height="48" x="8" y="-24">
          {paper === 'dotted' ? (
            <circle cx="24" cy="24" r="2" fill="currentColor" />
          ) : (
            <path d={paper === 'grid' ? 'M0 24H48M24 0V48' : 'M0 24H48'} stroke="currentColor" />
          )}
        </pattern>
      </defs>
      <rect x="-2048" width="5120" height="1448" fill={`url(#${id})`} />
    </svg>
  )
}

type ReaderProps = { body: string; spaceId: string; noteId: string }

function useInkPages({ body, spaceId, noteId }: ReaderProps) {
  const [pages, setPages] = useState(() => readPages(body))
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
        setPages(readPages(value.body))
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

  return { pages, failed, previews }
}

function usePresentation(scroll: React.RefObject<HTMLDivElement | null>) {
  const reader = useRef<HTMLDivElement>(null)
  const present = useRef<HTMLButtonElement>(null)
  const [presenting, setPresenting] = useState(false)
  const [fullscreenError, setFullscreenError] = useState(false)
  useEffect(() => {
    const root = reader.current!
    const viewport = scroll.current!
    function fullscreenChanged() {
      const active = document.fullscreenElement === root
      setPresenting(active)
      if (active) viewport.focus({ preventScroll: true })
      else if (root.contains(document.activeElement)) present.current?.focus({ preventScroll: true })
    }
    root.addEventListener('fullscreenchange', fullscreenChanged)
    return () => root.removeEventListener('fullscreenchange', fullscreenChanged)
  }, [scroll])

  useEffect(() => {
    if (!presenting) return
    const root = reader.current!
    let timer: ReturnType<typeof setTimeout>
    function showTools() {
      delete root.dataset.idle
      clearTimeout(timer)
      timer = setTimeout(() => {
        root.dataset.idle = 'true'
      }, 2000)
    }
    showTools()
    root.addEventListener('pointermove', showTools)
    root.addEventListener('pointerdown', showTools)
    root.addEventListener('keydown', showTools)
    return () => {
      clearTimeout(timer)
      delete root.dataset.idle
      root.removeEventListener('pointermove', showTools)
      root.removeEventListener('pointerdown', showTools)
      root.removeEventListener('keydown', showTools)
    }
  }, [presenting])

  async function togglePresentation() {
    setFullscreenError(false)
    try {
      if (document.fullscreenElement === reader.current) await document.exitFullscreen()
      else await reader.current!.requestFullscreen()
    } catch {
      setFullscreenError(true)
    }
  }

  return { reader, present, presenting, fullscreenError, togglePresentation }
}

function usePageNavigation(total: number, firstId?: string) {
  const scroll = useRef<HTMLDivElement>(null)
  const [position, setPosition] = useState(0)
  const pageIndex = Math.min(position, Math.max(0, total - 1))

  // Preserve the same part of the current sheet when entering or leaving fullscreen.
  useEffect(() => {
    const viewport = scroll.current!
    const first = viewport.firstElementChild
    if (!first || !total) return
    let height = first.getBoundingClientRect().height
    let offset = 0
    const track = () => {
      // Layout can clamp scrollTop before ResizeObserver fires on the last page.
      if (!height || height !== first.getBoundingClientRect().height) return
      offset = viewport.scrollTop / height
      setPosition(Math.floor(offset + Math.min(viewport.clientHeight / height, 1) / 2))
    }
    track()
    const observer = new ResizeObserver(() => {
      const next = first.getBoundingClientRect().height
      if (!next) return
      if (height && next !== height) viewport.scrollTop = offset * next
      height = next
      track()
    })
    observer.observe(first)
    observer.observe(viewport)
    viewport.addEventListener('scroll', track)
    return () => {
      observer.disconnect()
      viewport.removeEventListener('scroll', track)
    }
  }, [total, firstId])

  function goTo(index: number) {
    const viewport = scroll.current
    const sheet = viewport?.children[index]
    if (viewport && sheet) viewport.scrollTop = index * sheet.getBoundingClientRect().height
  }

  return { scroll, pageIndex, goTo }
}

export function InkReader(props: ReaderProps) {
  const { pages, failed, previews } = useInkPages(props)
  const [original, setOriginal] = useState(false)
  const theme = useSyncExternalStore(observeTheme, currentTheme)
  const palette = useMemo(() => {
    const [paper, ink, family] = theme.split(' ')
    return original ? originalInk : inkTheme(paper, ink, family === 'high-contrast')
  }, [theme, original])
  const sheets = useMemo(
    () =>
      pages?.map((page) => ({
        id: page.id,
        paper: page.paper,
        saved: new Set(page.strokes.keys()),
        src: 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(inkLayer(page, palette))
      })),
    [pages, palette]
  )
  const total = sheets?.length ?? 0
  const { scroll, pageIndex, goTo } = usePageNavigation(total, sheets?.[0]?.id)
  const { reader, present, presenting, fullscreenError, togglePresentation } = usePresentation(scroll)
  const style: React.CSSProperties = {
    backgroundColor: palette.paper,
    color: palette.guides,
    ...Object.fromEntries(palette.pens.map((c, i) => ['--pen-' + i, c])),
    ...Object.fromEntries(palette.markers.map((c, i) => ['--marker-' + i, c]))
  }
  const message = fullscreenError
    ? 'Couldn’t switch full screen. Try again.'
    : failed
      ? 'Couldn’t refresh the handwriting. Reopen this note to retry.'
      : !pages
        ? 'This version cannot display the handwriting.'
        : !total
          ? 'All pages were removed. Restore pages on Android.'
          : null
  const presentationLabel = presenting ? 'Exit presentation (Esc)' : 'Present in full screen'
  return (
    <div
      className="ink-reader"
      ref={reader}
      onKeyDown={(event) => {
        if (!presenting) return
        if (event.key === 'Escape') {
          event.preventDefault()
          void togglePresentation()
        } else if (
          !(event.target instanceof HTMLSelectElement) &&
          (event.key === 'ArrowLeft' || event.key === 'ArrowRight')
        ) {
          event.preventDefault()
          goTo(pageIndex + (event.key === 'ArrowLeft' ? -1 : 1))
        }
      }}
    >
      <div className="ink-tools">
        <span className="ink-info">
          <PenLine size={16} /> Handwritten note · Edit on Android
        </span>
        {total > 0 && (
          <div className="ink-counter">
            {total > 1 && (
              <button
                className="button-ghost toolbar-button"
                aria-label="Previous page"
                disabled={!pageIndex}
                onClick={() => goTo(pageIndex - 1)}
              >
                <ChevronLeft size={16} />
              </button>
            )}
            Page {pageIndex + 1} of {total}
            {total > 1 && (
              <button
                className="button-ghost toolbar-button"
                aria-label="Next page"
                disabled={pageIndex + 1 >= total}
                onClick={() => goTo(pageIndex + 1)}
              >
                <ChevronRight size={16} />
              </button>
            )}
          </div>
        )}
        {total > 0 && !presenting && !failed && (
          <TranscribePage
            key={props.spaceId + props.noteId + sheets?.[pageIndex]?.id}
            spaceId={props.spaceId}
            noteId={props.noteId}
            pageNumber={pageIndex + 1}
          />
        )}
        <label className="ink-appearance">
          <Contrast size={16} />
          <select
            aria-label="Handwriting paper"
            value={original ? 'white' : 'theme'}
            onChange={(e) => setOriginal(e.target.value === 'white')}
          >
            <option value="theme">Match theme</option>
            <option value="white">Original white</option>
          </select>
          <ChevronDown size={14} />
        </label>
        <button
          ref={present}
          className="button-ghost toolbar-button"
          aria-label={presentationLabel}
          title={presentationLabel}
          onClick={togglePresentation}
          disabled={!total && !presenting}
        >
          {presenting ? <Minimize size={16} /> : <Maximize size={16} />}
        </button>
      </div>
      {message && (
        <p className="ink-message" role="status">
          {message}
        </p>
      )}
      <div className="ink-scroll" ref={scroll} style={style} role="region" aria-label="Handwritten pages" tabIndex={0}>
        {sheets?.map((page, i) => (
          <div className="ink-sheet" key={page.id}>
            <div className="ink-page">
              <Guides paper={page.paper} />
              <img
                src={page.src}
                loading="lazy"
                alt={'Handwritten page ' + (i + 1)}
                onLoad={() => previews.loaded(page.id)}
              />
              <svg
                ref={(svg) => previews.mount(page.id, svg, page.saved)}
                aria-hidden="true"
                viewBox="0 0 1024 1448"
                fill="none"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}
