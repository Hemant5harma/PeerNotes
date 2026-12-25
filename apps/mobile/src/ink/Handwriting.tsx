import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AppState,
  FlatList,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
  type ViewProps
} from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { requireNativeModule, requireNativeView } from 'expo'
import { File, Paths } from 'expo-file-system'
import * as Print from 'expo-print'
import * as Sharing from 'expo-sharing'
import { SvgXml } from 'react-native-svg'
import {
  ArrowLeft,
  Check,
  ChevronDown,
  Copy,
  Ellipsis,
  Eraser,
  Expand,
  Hand,
  Highlighter,
  Layers,
  Lasso,
  Minus,
  PenTool,
  Plus,
  Redo2,
  Trash2,
  Undo2,
  X
} from 'lucide-react-native'
import {
  colors,
  darkColors,
  inkSvg,
  inkPrintHtml,
  papers,
  parseInkLine,
  type InkAction,
  type Page
} from '@peernotes/shared/ink'
import { call, onEvent } from '../api'
import { PageTranscription } from '../ai/PageTranscription'
import { createEditorRecovery, editorRecoveryKey } from '../editor/recovery'
import { registerFlush } from '../lifecycle'
import { useBeforePop, useBackHandler } from '../nav'
import { useTheme } from '../theme'
import { radii, type as size, weight } from '../theme/tokens'
import { userMessage } from '../labels'
import { InkSession, canvasSnapshot } from './session'

type Event<T> = { nativeEvent: T }
type CanvasHandle = {
  exportPage: (id: string) => Promise<string>
  writingImage: (snapshot: string) => Promise<string>
}
type CanvasProps = ViewProps & {
  pages: string
  tools: string
  jump: string
  onPage: (e: Event<{ page: string }>) => void
  onSelection: (e: Event<{ page: string; ids: string[] }>) => void
  onAction: (e: Event<{ json: string }>) => void
  onPreview: (e: Event<{ json: string }>) => void
  onFinger: () => void
}
const Canvas = requireNativeView<CanvasProps>('PeerNotesInk') as unknown as React.ComponentType<
  CanvasProps & { ref: React.Ref<CanvasHandle> }
>
const ink = requireNativeModule<{
  newId(): string
  fingerMode(): boolean
  setFingerMode(value: boolean): void
  rightRail(): boolean
  setRightRail(value: boolean): void
}>('PeerNotesInk')
const lastPage = new Map<string, string>()
type Props = {
  spaceId: string
  noteId: string
  body: string
  inkCursor?: string
  title: string
  writable: boolean
  status: string
  error: string | null
  onTitle: (s: string) => void
  onBack: () => void
  retry: () => void
  history: () => void
}
type Tool = 'pen' | 'marker' | 'erase' | 'lasso'
type Panel = 'pages' | 'more' | 'pen' | 'paper' | null

function Button({
  icon: Icon,
  label,
  onPress,
  active,
  disabled
}: {
  icon: typeof PenTool
  label: string
  onPress: () => void
  active?: boolean
  disabled?: boolean
}) {
  const { colors: c } = useTheme()
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: active, disabled }}
      onPress={onPress}
      disabled={disabled}
      style={({ pressed }) => [
        s.button,
        { opacity: disabled ? 0.35 : 1, backgroundColor: pressed || active ? c.selected : 'transparent' }
      ]}
    >
      <Icon color={active ? c.accent : c.text} size={21} strokeWidth={1.8} />
    </Pressable>
  )
}
const Thumbnail = React.memo(function Thumbnail({ page }: { page: Page; revision: number }) {
  const { scheme } = useTheme()
  const xml = inkSvg(page, scheme === 'dark')
  return <SvgXml width={104} height={147} xml={xml} />
})

export default function Handwriting(props: Props) {
  const { spaceId, noteId, body, writable } = props
  const { colors: c, scheme } = useTheme()
  const wide = useWindowDimensions().width >= 840
  const canvas = useRef<CanvasHandle>(null)
  const [tool, setTool] = useState<Tool>('pen')
  const [pen, setPen] = useState({ color: 0, width: 4 })
  const [marker, setMarker] = useState({ color: 6, width: 24 })
  const settings = tool === 'marker' ? marker : pen
  const setSettings = tool === 'marker' ? setMarker : setPen
  const [finger, updateFinger] = useState(() => ink.fingerMode())
  const [livePreview, setLivePreview] = useState(false)
  const sendingPreview = useRef(false)
  function setFinger(enabled: boolean) {
    ink.setFingerMode(enabled)
    updateFinger(enabled)
  }
  const [hint, setHint] = useState(false)
  const [panel, setPanel] = useState<Panel>(null)
  const [transcribe, setTranscribe] = useState<{ id: string; number: number } | null>(null)
  const [rail, setRail] = useState(true)
  const [right, updateRight] = useState(() => ink.rightRail())
  function setRight(enabled: boolean) {
    ink.setRightRail(enabled)
    updateRight(enabled)
  }
  const [focus, setFocus] = useState(false)
  const [jump, setJump] = useState(() => lastPage.get(spaceId + noteId) ?? '')
  const [pageId, setPageId] = useState(jump || 'first')
  const [selection, select] = useState<{ page: string; ids: string[] }>({ page: 'first', ids: [] })
  const [message, setMessage] = useState('')
  const [revision, bump] = useState(0)
  const [generation, redraw] = useState(0)
  const [previewRevision, preview] = useState(0)
  const [state] = useState(() => {
    const key = editorRecoveryKey(spaceId, noteId)
    const files = createEditorRecovery([
      new File(Paths.document, 'ink-' + key + '-0.json'),
      new File(Paths.document, 'ink-' + key + '-1.json')
    ])
    const target = { spaceId, noteId }
    let cursor = props.inkCursor
    let received = body
    try {
      const session: InkSession = new InkSession(body, files.read().updates, {
        append: (line) => call('notes.inkAppend', { ...target, line }),
        read: async () => {
          const response = await call<{ body: string; append?: boolean; cursor?: string }>('notes.inkRead', {
            ...target,
            cursor
          })
          received = response.append ? received + response.body : response.body
          cursor = response.cursor
          return received
        },
        checkpoint: (updates) => files.write({ title: null, updates }),
        change: (full) => {
          if (full) redraw((n) => n + 1)
          bump((n) => n + 1)
        }
      })
      return { session }
    } catch (e) {
      return { error: userMessage(e) }
    }
  })
  const session = state.session
  const snapshot = useMemo(
    () => (session ? canvasSnapshot(session.book, pageId, generation) : ''),
    [generation, session, pageId]
  )
  const flush = useCallback(
    async () =>
      !session ||
      !session.pending.length ||
      (!writable || session.locked ? session.keepLocal() : await session.flush()),
    [session, writable]
  )
  useBeforePop(flush)
  useEffect(
    () =>
      registerFlush(async () => {
        await flush()
      }),
    [flush]
  )
  useEffect(() => {
    if (!session) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const refresh = () => {
      timer ??= setTimeout(() => {
        timer = undefined
        void session.refresh()
      }, 60)
    }
    const stop = onEvent((event, data) => {
      const d = data as { spaceId?: string; noteId?: string; noteIds?: string[] } | undefined
      if (d?.spaceId !== spaceId) return
      if (
        (event === 'note.remoteUpdate' && d.noteId === noteId) ||
        (event === 'note.reload' && (!d.noteIds || d.noteIds.includes(noteId)))
      )
        refresh()
    })
    const active = AppState.addEventListener('change', (v) => {
      if (v === 'active') refresh()
    })
    void session.refresh()
    return () => {
      stop()
      active.remove()
      clearTimeout(timer)
    }
  }, [session, spaceId, noteId])
  useEffect(() => {
    if (writable && session) void session.flush()
  }, [session, writable])
  useEffect(() => {
    if (!wide && panel !== 'pages') return
    const timer = setTimeout(() => preview(revision), 350)
    return () => clearTimeout(timer)
  }, [revision, wide, panel])
  useBackHandler(
    useCallback(() => {
      if (panel) {
        setPanel(null)
        return true
      }
      if (focus) {
        setFocus(false)
        return true
      }
      return false
    }, [focus, panel]),
    'overlay'
  )
  if (!session)
    return (
      <SafeAreaView style={[s.full, { backgroundColor: c.paper }]}>
        <Button icon={ArrowLeft} label="Back" onPress={props.onBack} />
        <Text style={{ color: c.danger }}>{state.error}</Text>
      </SafeAreaView>
    )
  const pages = session.book.visible
  const page = session.book.get(pageId)?.removed === false ? session.book.get(pageId) : pages[0]
  const editable = writable && !session.locked
  const swatches = scheme === 'dark' ? darkColors : colors
  const selected = selection.ids.length > 0
  const hasRail = wide && rail && !focus
  function action(a: InkAction, native = false) {
    if (editable && session) session.apply(a, native)
  }
  function go(id: string) {
    setPageId(id)
    setJump(id + ':' + ink.newId())
    setPanel(null)
    select({ page: id, ids: [] })
  }
  function changeTool(value: Tool) {
    if (tool === value && (tool === 'pen' || tool === 'marker')) setPanel('pen')
    setTool(value)
    select({ page: pageId, ids: [] })
  }
  function history(redo: boolean) {
    if (!session || !editable) return
    const target = (redo ? session.redo : session.undo).pop()
    if (!target) return
    ;(redo ? session.undo : session.redo).push(target)
    action({ kind: 'toggle', id: ink.newId(), page: pageId, target, enabled: redo })
    select({ page: pageId, ids: [] })
  }
  function addPage(duplicate = false) {
    if (!editable || !session) return
    const id = ink.newId()
    const actions: InkAction[] = [{ kind: 'page', page: id, id, paper: page?.paper ?? 'plain' }]
    if (duplicate && page)
      for (const stroke of page.strokes.values()) actions.push({ ...stroke, kind: 'draw', id: ink.newId(), page: id })
    session.applyMany(actions)
    go(id)
  }
  function transform(scale: number) {
    action({ kind: 'move', id: ink.newId(), page: selection.page, ids: selection.ids, dx: 0, dy: 0, scale })
  }
  async function share(pdf: boolean) {
    setPanel(null)
    try {
      if (!page || !(await flush())) return
      const uri = pdf
        ? (
            await Print.printToFileAsync({
              html: inkPrintHtml(pages),
              width: 595,
              height: 842
            })
          ).uri
        : await canvas.current?.exportPage(page.id)
      if (uri) {
        try {
          await Sharing.shareAsync(uri, { mimeType: pdf ? 'application/pdf' : 'image/png' })
        } finally {
          const temp = new File(uri)
          if (temp.exists) temp.delete()
        }
      }
    } catch (e) {
      setMessage(userMessage(e))
    }
  }
  function row(label: string, press: () => void, active = false) {
    return (
      <Pressable
        key={label}
        accessibilityRole="button"
        accessibilityState={{ selected: active }}
        style={[s.row, s.option, { backgroundColor: active ? c.selected : 'transparent' }]}
        onPress={press}
      >
        <Text style={[s.label, { color: active ? c.accent : c.text }]}>{label}</Text>
        {active && <Check size={19} color={c.accent} />}
      </Pressable>
    )
  }
  function colorPick(index: number) {
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={['Graphite', 'Blue', 'Red', 'Teal', 'Purple', 'Orange', 'Yellow'][index]}
        key={index}
        accessibilityState={{ selected: settings.color === index }}
        style={s.button}
        onPress={() => {
          if (tool !== 'marker') setTool('pen')
          setSettings({ ...settings, color: index })
        }}
      >
        <View style={[s.swatch, { borderColor: settings.color === index ? c.accent : 'transparent' }]}>
          <View style={[s.dot, { backgroundColor: swatches[index] }]} />
        </View>
      </Pressable>
    )
  }
  const navigator = (
    <View style={[s.full, { backgroundColor: c.paper2 }]}>
      <FlatList
        data={pages}
        extraData={[pageId, previewRevision]}
        keyExtractor={(p) => p.id}
        initialNumToRender={5}
        windowSize={3}
        renderItem={({ item, index }) => (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={'Page ' + (index + 1)}
            accessibilityState={{ selected: page?.id === item.id }}
            onPress={() => go(item.id)}
            style={[s.thumb, { borderColor: page?.id === item.id ? c.accent : c.border }]}
          >
            <Thumbnail page={item} revision={previewRevision} />
            <Text style={{ color: c.textMuted }}>{index + 1}</Text>
          </Pressable>
        )}
        ListFooterComponent={
          <>
            {session.book.all
              .filter((p) => p.removed)
              .map(
                (p, i) =>
                  writable &&
                  row('Restore page ' + (i + 1), () => {
                    action({ kind: 'restore', page: p.id, id: ink.newId() })
                    go(p.id)
                  })
              )}
          </>
        }
      />
      {editable && row('+ Add page', () => addPage())}
    </View>
  )
  const error = props.error ?? (session.error ? userMessage(session.error) : '')
  const status = session.pending.length ? 'Saving…' : props.status
  const title =
    panel === 'pages'
      ? 'Pages'
      : panel === 'more'
        ? 'Note options'
        : panel === 'paper'
          ? 'Paper'
          : tool === 'marker'
            ? 'Highlighter'
            : 'Pen'
  return (
    <SafeAreaView style={[s.full, { backgroundColor: c.paper }]}>
      {!focus && (
        <View style={[s.row, s.line, { borderColor: c.border }]}>
          <Button icon={ArrowLeft} label="Back" onPress={props.onBack} />
          <View style={s.full}>
            <TextInput
              accessibilityLabel="Note title"
              editable={editable}
              style={[s.title, { color: c.text }]}
              value={props.title}
              placeholder="Untitled"
              placeholderTextColor={c.textMuted}
              onChangeText={props.onTitle}
              maxLength={200}
              selectTextOnFocus={props.title === 'Untitled'}
            />
            <Text style={[s.status, { color: c.textMuted }]} numberOfLines={1}>
              {writable ? status : 'View only'}
              {editable && livePreview ? ' · Live preview on' : ''}
            </Text>
          </View>
          <Button
            icon={Layers}
            label="Pages"
            active={hasRail}
            onPress={() => (wide ? setRail(!rail) : setPanel('pages'))}
          />
          <Button icon={Ellipsis} label="Note options" onPress={() => setPanel('more')} />
        </View>
      )}
      {!!error && (
        <Pressable
          accessibilityRole="button"
          onPress={() => {
            props.retry()
            void session.refresh().then(() => session.flush())
          }}
        >
          <Text accessibilityRole="alert" style={[s.option, { color: c.danger }]}>
            {error} · Retry
          </Text>
        </Pressable>
      )}
      {!!message && row(message, () => setMessage(''))}
      {hint && editable && !finger && (
        <View style={s.row}>
          <View style={s.full}>
            {row('Write with finger', () => {
              setFinger(true)
              setHint(false)
            })}
          </View>
          <Button icon={X} label="Dismiss" onPress={() => setHint(false)} />
        </View>
      )}
      {!focus && editable && (
        <View style={[s.line, { borderColor: c.border }]}>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.row}>
            <Button icon={Undo2} label="Undo" disabled={!session.undo.length} onPress={() => history(false)} />
            <Button icon={Redo2} label="Redo" disabled={!session.redo.length} onPress={() => history(true)} />
            <Button icon={PenTool} label="Pen" active={tool === 'pen'} onPress={() => changeTool('pen')} />
            <Button
              icon={Highlighter}
              label="Highlighter"
              active={tool === 'marker'}
              onPress={() => changeTool('marker')}
            />
            <Button icon={Eraser} label="Stroke eraser" active={tool === 'erase'} onPress={() => changeTool('erase')} />
            <Button
              icon={Lasso}
              label="Lasso selection"
              active={tool === 'lasso'}
              onPress={() => changeTool('lasso')}
            />
            {!wide && colorPick(settings.color)}
            {wide && [0, 1, 2, 3, 6].map(colorPick)}
            <Button
              icon={ChevronDown}
              label="Color and thickness"
              onPress={() => {
                if (tool !== 'marker') setTool('pen')
                setPanel('pen')
              }}
            />
            {wide && (
              <>
                <Button icon={Hand} label="Write with finger" active={finger} onPress={() => setFinger(!finger)} />
                <Button icon={Expand} label="Focus" onPress={() => setFocus(true)} />
              </>
            )}
          </ScrollView>
        </View>
      )}
      {selected && editable && (
        <View style={s.row}>
          <Text style={[s.full, { color: c.textMuted, paddingLeft: 8 }]}>Drag to move</Text>
          <Button icon={Minus} label="Shrink selection" onPress={() => transform(0.85)} />
          <Button icon={Plus} label="Enlarge selection" onPress={() => transform(1.15)} />
          <Button
            icon={Copy}
            label="Copy selection"
            onPress={() => {
              const actions: InkAction[] = []
              for (const id of selection.ids) {
                const stroke = session.book.get(selection.page)?.strokes.get(id)
                if (stroke)
                  actions.push({
                    ...stroke,
                    kind: 'draw',
                    id: ink.newId(),
                    points: stroke.points.map((v, i) => (i % 3 === 2 ? v : Math.min(v + 64, i % 3 === 0 ? 4096 : 5792)))
                  })
              }
              session.applyMany(actions)
              select({ page: pageId, ids: [] })
            }}
          />
          <Button
            icon={Trash2}
            label="Erase selection"
            onPress={() => {
              action({ kind: 'erase', id: ink.newId(), page: selection.page, ids: selection.ids })
              select({ page: pageId, ids: [] })
            }}
          />
          <Button icon={X} label="Clear selection" onPress={() => select({ page: pageId, ids: [] })} />
        </View>
      )}
      <View style={[s.full, { flexDirection: right ? 'row-reverse' : 'row', backgroundColor: c.bg }]}>
        {hasRail && <View style={{ width: 164 }}>{navigator}</View>}
        <View style={s.full}>
          <Canvas
            ref={canvas}
            style={s.full}
            accessibilityLabel="Handwriting canvas"
            pages={snapshot}
            jump={jump}
            tools={JSON.stringify({
              tool,
              ...settings,
              colors,
              darkColors,
              selected: selection.ids,
              dark: scheme === 'dark',
              finger,
              livePreview,
              writable: editable
            })}
            onPreview={({ nativeEvent }) => {
              if (!livePreview || !editable || sendingPreview.current) return
              sendingPreview.current = true
              void call('notes.inkPreview', { spaceId, noteId, line: nativeEvent.json }, { timeoutMs: 500 })
                .catch(() => {}) // Optional preview. The completed action has its own save and retry path.
                .finally(() => {
                  sendingPreview.current = false
                })
            }}
            onFinger={() => setHint(true)}
            onPage={({ nativeEvent }) => {
              const key = spaceId + noteId
              lastPage.delete(key)
              lastPage.set(key, nativeEvent.page)
              if (lastPage.size > 100) lastPage.delete(lastPage.keys().next().value!)
              setPageId(nativeEvent.page)
            }}
            onSelection={({ nativeEvent }) => select(nativeEvent)}
            onAction={({ nativeEvent }) => {
              const a = parseInkLine(nativeEvent.json)
              if (a) action(a, a.kind === 'draw')
              else setMessage('Couldn’t save this stroke. Please try again.')
            }}
          />
          {!pages.length && (
            <View style={[StyleSheet.absoluteFill, s.center]}>
              {row('Open removed pages', () => setPanel('pages'))}
            </View>
          )}
          {focus ? (
            <View style={[s.counter, { backgroundColor: c.paper }]}>{row('Show tools', () => setFocus(false))}</View>
          ) : (
            <View style={[s.counter, s.row, { backgroundColor: c.paper, borderColor: c.border }]}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Open page navigator"
                onPress={() => setPanel('pages')}
                style={s.button}
              >
                <Text style={{ color: c.textMuted, paddingHorizontal: 8 }}>
                  {page ? pages.indexOf(page) + 1 : 0} / {pages.length}
                </Text>
              </Pressable>
              {editable && <Button icon={Plus} label="Add page" onPress={() => addPage()} />}
            </View>
          )}
        </View>
      </View>
      <Modal visible={panel !== null} transparent animationType="fade" onRequestClose={() => setPanel(null)}>
        <View style={[s.sheetArea, { backgroundColor: c.scrim }]}>
          <Pressable style={StyleSheet.absoluteFill} accessibilityLabel="Close" onPress={() => setPanel(null)} />
          <SafeAreaView
            edges={['bottom']}
            style={[s.sheet, { backgroundColor: c.paper }, panel === 'pages' && { height: '80%' }]}
          >
            <View style={[s.row, s.line, { borderColor: c.border }]}>
              <Text style={[s.full, s.title, { color: c.text, paddingLeft: 16 }]}>{title}</Text>
              <Button icon={X} label="Close menu" onPress={() => setPanel(null)} />
            </View>
            {panel === 'pages' ? (
              navigator
            ) : (
              <ScrollView>
                {panel === 'more' && (
                  <>
                    {editable && page && row('Paper · ' + page.paper, () => setPanel('paper'))}
                    {editable && (
                      <>
                        {row('Live handwriting preview', () => setLivePreview(!livePreview), livePreview)}
                        <Text style={{ color: c.textMuted, paddingHorizontal: 16, paddingBottom: 12 }}>
                          Until you close this note, people viewing it on desktop can see each stroke as you write, even
                          if you cancel it.
                        </Text>
                      </>
                    )}
                    {editable &&
                      row(
                        'Write with finger',
                        () => {
                          setFinger(!finger)
                          setPanel(null)
                        },
                        finger
                      )}
                    {row('Focus', () => {
                      setFocus(true)
                      setPanel(null)
                    })}
                    {wide &&
                      row(
                        'Pages on the right',
                        () => {
                          setRight(!right)
                          setPanel(null)
                        },
                        right
                      )}
                    {editable && page && row('Duplicate page', () => addPage(true))}
                    {editable &&
                      page &&
                      pages.indexOf(page) > 0 &&
                      row('Move page up', () => {
                        action({
                          kind: 'order',
                          page: page.id,
                          id: ink.newId(),
                          before: pages[pages.indexOf(page) - 1].id
                        })
                        go(page.id)
                      })}
                    {editable &&
                      page &&
                      pages.indexOf(page) < pages.length - 1 &&
                      row('Move page down', () => {
                        action({
                          kind: 'order',
                          page: page.id,
                          id: ink.newId(),
                          before: pages[pages.indexOf(page) + 2]?.id ?? ''
                        })
                        go(page.id)
                      })}
                    {row('History', () => {
                      setPanel(null)
                      props.history()
                    })}
                    {page &&
                      row('Transcribe page', () => {
                        setPanel(null)
                        setTranscribe({ id: page.id, number: pages.indexOf(page) + 1 })
                      })}
                    {page && row('Share current page as PNG', () => void share(false))}
                    {page && row('Share all pages as PDF', () => void share(true))}
                    {editable &&
                      page &&
                      pages.length > 1 &&
                      row('Remove page', () => {
                        action({ kind: 'remove', page: page.id, id: ink.newId() })
                        go(pages[pages.indexOf(page) - 1]?.id ?? pages[1].id)
                      })}
                  </>
                )}
                {panel === 'paper' &&
                  page &&
                  papers.map((paper) =>
                    row(
                      paper[0].toUpperCase() + paper.slice(1),
                      () => {
                        action({ kind: 'paper', id: ink.newId(), page: page.id, paper })
                        setPanel(null)
                      },
                      page.paper === paper
                    )
                  )}
                {panel === 'pen' && (
                  <>
                    <View style={[s.row, { flexWrap: 'wrap' }]}>{swatches.map((_, i) => colorPick(i))}</View>
                    {(tool === 'marker' ? [12, 24, 36] : [2, 4, 8]).map((width, i) => (
                      <Pressable
                        key={width}
                        accessibilityRole="button"
                        accessibilityLabel={['Thin', 'Medium', 'Thick'][i]}
                        onPress={() => setSettings({ ...settings, width })}
                        style={[s.option, s.row, { backgroundColor: settings.width === width ? c.selected : c.paper }]}
                      >
                        <Text style={[s.label, { color: c.text }]}>{['Thin', 'Medium', 'Thick'][i]}</Text>
                        <View
                          style={{
                            height: width / 2,
                            width: 120,
                            backgroundColor: swatches[settings.color],
                            borderRadius: radii.pill
                          }}
                        />
                      </Pressable>
                    ))}
                  </>
                )}
              </ScrollView>
            )}
          </SafeAreaView>
        </View>
      </Modal>
      {transcribe && (
        <PageTranscription
          spaceId={spaceId}
          noteId={noteId}
          page={transcribe}
          session={session}
          renderImage={(data) => canvas.current?.writingImage(data)}
          onClose={() => setTranscribe(null)}
        />
      )}
    </SafeAreaView>
  )
}

const s = StyleSheet.create({
  full: { flex: 1 },
  center: { alignItems: 'center', justifyContent: 'center' },
  row: { flexDirection: 'row', alignItems: 'center' },
  line: { borderBottomWidth: StyleSheet.hairlineWidth, paddingVertical: 4 },
  button: { minHeight: 48, minWidth: 48, alignItems: 'center', justifyContent: 'center', borderRadius: radii.card },
  title: { fontSize: size.body, fontWeight: weight.semibold, padding: 0 },
  status: { fontSize: size.small },
  label: { fontSize: size.body, flexShrink: 1 },
  counter: {
    position: 'absolute',
    bottom: 12,
    right: 12,
    borderRadius: radii.pill,
    borderWidth: StyleSheet.hairlineWidth
  },
  sheetArea: { flex: 1, alignItems: 'center', justifyContent: 'flex-end' },
  sheet: {
    maxHeight: '88%',
    width: '100%',
    maxWidth: 480,
    borderTopLeftRadius: radii.card,
    borderTopRightRadius: radii.card,
    overflow: 'hidden'
  },
  option: { minHeight: 52, justifyContent: 'space-between', paddingHorizontal: 16, paddingVertical: 12 },
  thumb: {
    alignSelf: 'center',
    alignItems: 'center',
    gap: 4,
    padding: 4,
    marginTop: 12,
    borderRadius: radii.card,
    borderWidth: 2
  },
  swatch: { padding: 2, borderRadius: radii.pill, borderWidth: 2 },
  dot: { height: 22, width: 22, borderRadius: radii.pill }
})
