import {
  PAGE_WIDTH,
  MAX_HEIGHT,
  CANVAS_SCALE,
  STROKE_CHECKPOINT_INTERVAL,
  blankDrawing,
  canAddPoints,
  boundsIntersect,
  changedStrokes,
  checkpointDue,
  drawingHistory,
  eraseAt,
  growPage,
  paperPoint,
  parseDrawing,
  penErases,
  pointerAction,
  strokeBounds,
  strokeSegment,
  type Bounds,
  strokeWidth,
  type Stroke
} from './model'
import { addDrawingChunk, FALLBACK_SCALE } from './png'

const get = <T extends HTMLElement>(id: string) => document.getElementById(id) as T
const button = (id: string) => get<HTMLButtonElement>(id)
const viewport = get('viewport')
const paper = get('paper')
const status = get('status')
const speed = get('speed')
const menu = get<HTMLDetailsElement>('menu')
const canvas = ['highlights', 'ink', 'active'].map((id) => get<HTMLCanvasElement>(id))
// Not `desynchronized`: Chromium then copies a layer after later drawing on it, so a finished
// stroke could be copied after it was cleared and vanish.
const [highlights, ink, active] = canvas.map((layer) => layer.getContext('2d')!)
const activeLayer = canvas[2]!
const scratch = document.createElement('canvas')
const boundsCache = new WeakMap<Stroke, Bounds>()
const palettes = [
  [
    'rgb(30, 35, 43)',
    'rgb(20, 71, 168)',
    'rgb(166, 32, 50)',
    'rgb(8, 104, 63)',
    'rgb(111, 51, 157)',
    'rgb(151, 64, 9)'
  ],
  [
    'rgb(239, 240, 246)',
    'rgb(156, 195, 255)',
    'rgb(255, 153, 165)',
    'rgb(130, 225, 174)',
    'rgb(219, 175, 255)',
    'rgb(255, 183, 128)'
  ]
]
const paperColors = ['rgb(255, 254, 249)', 'rgb(29, 32, 40)']
let drawing = blankDrawing(false)
let history = drawingHistory(drawing.strokes)
let zoom = 1
let tool: Stroke['tool'] | 'eraser' = 'pen'
let fingerDrawing = false
let seenPen = false
let penDown = false
let lastPenUp = -Infinity
let ready = false
let dirty = false
let snapshotPending = false
let saving = false
let canceling = false
let cancelFocus: HTMLElement | null = null
let checkpointError = false
let saveError = false
let limit = ''
let count = 0
let live: Stroke | null = null
let rendered = 0
let tailBounds: Bounds | null = null
const eraseDirty: Stroke[] = []
let nextStrokeCheckpoint: number | null = null
let erased: Stroke[] | null = null
let writer: number | null = null
const fingers = new Map<number, { x: number; y: number }>()
let gesture = false
let suggested = false
let frame = 0
let measuring = false
let firstEvent = 0
let lastEvent = 0
let pointer = ''
let samples = 0
let frames = 0
let delay = 0

function post(message: object) {
  ;(
    window as unknown as { ReactNativeWebView: { postMessage: (message: string) => void } }
  ).ReactNativeWebView.postMessage(JSON.stringify(message))
}

function updateControls() {
  button('done').disabled = !ready || saving || canceling || !dirty || !hasInk()
  button('done').textContent = saving ? 'Saving…' : saveError ? 'Retry' : 'Done'
  for (const id of ['cancel', 'pen', 'highlighter', 'eraser', 'finger', 'measure', 'clear']) {
    button(id).disabled = !ready || saving || canceling
  }
  button('undo').disabled = saving || canceling || !history.canUndo
  button('redo').disabled = saving || canceling || !history.canRedo
  const message =
    limit ||
    (saveError ? 'Couldn’t save the drawing. Try again.' : '') ||
    (checkpointError ? 'Couldn’t keep a copy on this device.' : '') ||
    (suggested && !seenPen && !fingerDrawing ? 'No pen detected. Try Draw with finger in More.' : '')
  status.hidden = !message
  if (status.textContent !== message) status.textContent = message
}

function changed() {
  dirty = true
  snapshotPending = true
}

function hasInk() {
  return (erased ?? history.strokes).length > 0 || Boolean(live?.points.length)
}

function checkpoint(force = false) {
  const now = performance.now()
  if (
    (!force && (saving || canceling)) ||
    !checkpointDue(snapshotPending && dirty && ready, nextStrokeCheckpoint, now, force)
  )
    return
  snapshotPending = false
  if (nextStrokeCheckpoint !== null) nextStrokeCheckpoint = now + STROKE_CHECKPOINT_INTERVAL
  const strokes = erased ?? history.strokes
  post({ type: 'draft', drawing: JSON.stringify({ ...drawing, strokes: live ? [...strokes, live] : strokes }) })
}

function paint(
  ctx: CanvasRenderingContext2D,
  stroke: Stroke,
  from = 0,
  to = stroke.points.length + Number(stroke.points.length > 1)
) {
  if (from >= to) return
  const color = palettes[Number(drawing.dark)]![stroke.color]!
  ctx.strokeStyle = color
  ctx.fillStyle = color
  ctx.lineCap = 'round'
  for (let i = from; i < to; i++) {
    const { x, y, cx, cy, endX, endY, pressure } = strokeSegment(stroke.points, i)
    const width = strokeWidth(stroke, pressure)
    ctx.beginPath()
    if (x === cx && y === cy && x === endX && y === endY) {
      ctx.arc(x, y, width / 2, 0, Math.PI * 2)
      ctx.fill()
    } else {
      ctx.lineWidth = width
      ctx.moveTo(x, y)
      ctx.quadraticCurveTo(cx, cy, endX, endY)
      ctx.stroke()
    }
  }
}

function boundsOf(stroke: Stroke) {
  const cached = boundsCache.get(stroke)
  if (cached) return cached
  const bounds = strokeBounds(stroke, MAX_HEIGHT)
  boundsCache.set(stroke, bounds)
  return bounds
}

function pixelBounds([x, y, w, h]: Bounds): Bounds {
  return [x * CANVAS_SCALE, y * CANVAS_SCALE, w * CANVAS_SCALE, h * CANVAS_SCALE]
}

function releaseScratch() {
  scratch.width = scratch.height = 0
}

function restoreTail() {
  if (!tailBounds) return
  active!.clearRect(...tailBounds)
  const [, , width, height] = pixelBounds(tailBounds)
  active!.drawImage(scratch, 0, 0, width, height, ...tailBounds)
  tailBounds = null
}

function paintLive(stroke: Stroke, finished = false) {
  const length = stroke.points.length
  if (length !== rendered || (length > 1 && !tailBounds)) {
    restoreTail()
    paint(active!, stroke, rendered, length)
    rendered = length
    if (length > 1) {
      if (!finished) {
        // Only the last half of the curve can change when another point arrives.
        tailBounds = strokeBounds({ ...stroke, points: stroke.points.slice(-2) }, drawing.height)
        const [x, y, width, height] = pixelBounds(tailBounds)
        if (scratch.width < width) scratch.width = width
        if (scratch.height < height) scratch.height = height
        const ctx = scratch.getContext('2d')!
        ctx.clearRect(0, 0, width, height)
        ctx.drawImage(activeLayer, x, y, width, height, 0, 0, width, height)
      }
      paint(active!, stroke, length)
    }
  }
  if (finished) {
    tailBounds = null
    releaseScratch()
  }
}

function commitActive(stroke: Stroke) {
  const bounds = boundsOf(stroke)
  const layer = stroke.tool === 'pen' ? ink! : highlights!
  layer.globalAlpha = stroke.tool === 'pen' ? 1 : 0.35
  layer.drawImage(activeLayer, ...pixelBounds(bounds), ...bounds)
  layer.globalAlpha = 1
  active!.clearRect(...bounds)
}

function paintFinished(stroke: Stroke) {
  if (stroke.tool === 'pen') paint(ink!, stroke)
  else {
    paint(active!, stroke)
    commitActive(stroke)
  }
}

function clip(ctx: CanvasRenderingContext2D, areas: Bounds[]) {
  ctx.save()
  ctx.beginPath()
  for (const area of areas) ctx.rect(...area)
  ctx.clip()
}

function repaintArea(strokes: Stroke[], changed: Stroke[]) {
  if (!changed.length) return
  for (const kind of ['pen', 'highlighter'] as const) {
    const areas = changed.filter((stroke) => stroke.tool === kind).map(boundsOf)
    if (!areas.length) continue
    const layer = kind === 'pen' ? ink! : highlights!
    clip(layer, areas)
    layer.clearRect(0, 0, PAGE_WIDTH, drawing.height)
    if (kind === 'highlighter') clip(active!, areas)
    for (const stroke of strokes) {
      if (stroke.tool === kind && areas.some((area) => boundsIntersect(area, boundsOf(stroke)))) paintFinished(stroke)
    }
    if (kind === 'highlighter') active!.restore()
    layer.restore()
  }
}

function flushErase() {
  if (erased) repaintArea(erased, eraseDirty)
  eraseDirty.length = 0
}

function layout() {
  const width = viewport.clientWidth * zoom
  paper.style.width = width + 'px'
  paper.style.height = (width * drawing.height) / PAGE_WIDTH + 'px'
}

function resize(copy = false) {
  restoreTail()
  let previous: CanvasRenderingContext2D | null = null
  if (copy) {
    scratch.width = activeLayer.width
    scratch.height = activeLayer.height
    previous = scratch.getContext('2d')!
    previous.globalCompositeOperation = 'copy'
  }
  for (const layer of canvas) {
    previous?.drawImage(layer, 0, 0)
    layer.width = PAGE_WIDTH * CANVAS_SCALE
    layer.height = drawing.height * CANVAS_SCALE
    const ctx = layer.getContext('2d')!
    if (previous) ctx.drawImage(scratch, 0, 0)
    ctx.scale(CANVAS_SCALE, CANVAS_SCALE)
  }
  releaseScratch()
  paper.style.background = paperColors[Number(drawing.dark)]!
  layout()
}

function repaintAll() {
  tailBounds = null
  rendered = 0
  resize()
  for (const stroke of erased ?? history.strokes) paintFinished(stroke)
  if (live) requestFrame()
}
// Android can drop canvas memory while the app is in the background.
for (const layer of canvas) layer.addEventListener('contextrestored', repaintAll)

function drawFrame(time: number) {
  frame = 0
  flushErase()
  if (live) paintLive(live)
  if (measuring && firstEvent) {
    frames++
    delay += Math.max(0, performance.now() - lastEvent)
    if (time - firstEvent >= 400) {
      speed.textContent =
        pointer +
        ' · ' +
        Math.round((samples * 1000) / (time - firstEvent)) +
        ' events/s · ' +
        (delay / frames).toFixed(1) +
        ' ms to frame'
      firstEvent = samples = frames = delay = 0
    }
  }
}

function requestFrame() {
  if (!frame) frame = requestAnimationFrame(drawFrame)
}

function finish() {
  if (live) {
    paintLive(live, true)
    commitActive(live)
    count += live.points.length
    history.commit([...history.strokes, live])
    live = null
  }
  flushErase()
  if (erased && history.commit(erased)) {
    count = erased.reduce((total, stroke) => total + stroke.points.length, 0)
  }
  erased = null
  rendered = 0
  updateControls()
}

function addPoint(event: PointerEvent, rect: DOMRect) {
  const scale = PAGE_WIDTH / rect.width
  const x = (event.clientX - rect.left) * scale
  const y = (event.clientY - rect.top) * scale
  const useEraser = tool === 'eraser' || (event.pointerType === 'pen' && penErases(event.button, event.buttons))
  if ((useEraser && live) || (!useEraser && erased)) finish()
  if (useEraser) {
    erased ??= history.strokes
    const next = eraseAt(erased, paperPoint(x, y, 0, drawing.height), boundsOf)
    if (next !== erased) {
      eraseDirty.push(...changedStrokes(erased, next))
      erased = next
      changed()
      updateControls()
      requestFrame()
    }
    return
  }
  if (!canAddPoints(history.strokes, live?.points.length ?? 0, count)) {
    limit = 'This drawing is full. Save it and start another.'
    updateControls()
    return
  }
  const height = growPage(drawing.height, y)
  if (height > drawing.height) {
    drawing.height = height
    resize(true)
    requestFrame()
  }
  if (y >= MAX_HEIGHT - 100) {
    limit = 'You’ve reached the bottom of this drawing.'
    updateControls()
  }
  if (y > drawing.height || y < 0 || x < 0 || x > PAGE_WIDTH) return
  if (!live) {
    const selected = tool === 'highlighter' ? 'highlighter' : 'pen'
    live = {
      tool: selected,
      color: get<HTMLSelectElement>('color').selectedIndex,
      width: get<HTMLSelectElement>('width').selectedIndex,
      points: []
    }
    activeLayer.style.zIndex = selected === 'highlighter' ? '1' : '2'
    canvas[1]!.style.zIndex = '1'
    if (selected === 'highlighter') paper.insertBefore(activeLayer, canvas[1]!)
    else paper.append(activeLayer)
    activeLayer.style.opacity = selected === 'highlighter' ? '0.35' : '1'
  }
  const point = paperPoint(x, y, event.pointerType === 'pen' ? event.pressure || 0.2 : 0.5, drawing.height)
  const tail = live.points.at(-1)
  if (tail && tail[0] === point[0] && tail[1] === point[1] && (tail[2] === point[2] || event.type === 'pointerup'))
    return
  live.points.push(point)
  changed()
  if (live.points.length === 1) updateControls()
  requestFrame()
}

type Touch = { x: number; y: number }
function touchPosition(event: PointerEvent): Touch {
  return { x: event.clientX, y: event.clientY }
}
function midpoint(a: Touch, b: Touch): Touch {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
}

viewport.addEventListener('pointerdown', (event) => {
  if (!ready || saving || canceling) return
  const action = pointerAction(
    event.pointerType,
    penDown,
    performance.now() - lastPenUp,
    fingerDrawing,
    fingers.size + 1
  )
  if (action === 'ignore') return
  viewport.setPointerCapture(event.pointerId)
  if (event.pointerType === 'pen') {
    if (writer !== null) finish()
    fingers.clear()
    gesture = false
    penDown = seenPen = true
    writer = event.pointerId
    nextStrokeCheckpoint = performance.now() + STROKE_CHECKPOINT_INTERVAL
    updateControls()
    addPoint(event, paper.getBoundingClientRect())
    return
  }
  fingers.set(event.pointerId, touchPosition(event))
  if (action === 'zoom') {
    // A pinch in finger mode cancels the tentative first-finger stroke.
    if (live || erased) {
      if (live) {
        active!.clearRect(...strokeBounds(live, drawing.height))
        tailBounds = null
        releaseScratch()
        live = null
        rendered = 0
      }
      if (erased) repaintArea(history.strokes, changedStrokes(erased, history.strokes))
      erased = null
      eraseDirty.length = 0
      snapshotPending = true
      updateControls()
    }
    writer = nextStrokeCheckpoint = null
    gesture = true
  } else if (action === 'draw' && !gesture) {
    writer = event.pointerId
    nextStrokeCheckpoint = performance.now() + STROKE_CHECKPOINT_INTERVAL
    addPoint(event, paper.getBoundingClientRect())
  }
})

viewport.addEventListener('pointermove', (event) => {
  if (!ready || saving || canceling) return
  if (event.pointerType === 'pen' && !seenPen) {
    seenPen = true
    updateControls()
  }
  if (event.pointerId === writer) {
    const coalesced = event.getCoalescedEvents?.()
    const events = coalesced?.length ? coalesced : [event]
    const rect = paper.getBoundingClientRect()
    for (const sample of events) addPoint(sample, rect)
    if (measuring) {
      pointer = event.pointerType
      firstEvent ||= events[0]!.timeStamp
      lastEvent = events.at(-1)!.timeStamp
      samples += events.length
      requestFrame()
    }
  } else if (fingers.has(event.pointerId)) {
    const before = Array.from(fingers.values())
    fingers.set(event.pointerId, touchPosition(event))
    const after = Array.from(fingers.values())
    if (after.length < 2) {
      if (!fingerDrawing || gesture) {
        viewport.scrollTop += before[0]!.y - after[0]!.y
        viewport.scrollLeft += before[0]!.x - after[0]!.x
      }
      return
    }
    const [a, b] = before as [Touch, Touch]
    const [c, d] = after as [Touch, Touch]
    const oldCenter = midpoint(a, b)
    const center = midpoint(c, d)
    const oldDistance = Math.hypot(a.x - b.x, a.y - b.y)
    const oldZoom = zoom
    zoom = Math.max(1, Math.min(4, (zoom * Math.hypot(c.x - d.x, c.y - d.y)) / Math.max(1, oldDistance)))
    const rect = viewport.getBoundingClientRect()
    const x = ((viewport.scrollLeft + oldCenter.x - rect.left) * zoom) / oldZoom
    const y = ((viewport.scrollTop + oldCenter.y - rect.top) * zoom) / oldZoom
    layout()
    viewport.scrollLeft = x - center.x + rect.left
    viewport.scrollTop = y - center.y + rect.top
  }
})

function endPointer(event: PointerEvent) {
  if (event.pointerId === writer) {
    // Android can deliver the last part of a fast stroke only on release.
    if (event.type === 'pointerup' && live && !saving && !canceling) addPoint(event, paper.getBoundingClientRect())
    writer = nextStrokeCheckpoint = null
    if (event.pointerType === 'pen') {
      penDown = false
      lastPenUp = performance.now()
    }
    finish()
  }
  fingers.delete(event.pointerId)
  if (!fingers.size) gesture = false
}

for (const name of ['pointerup', 'pointercancel', 'lostpointercapture'] as const)
  viewport.addEventListener(name, endPointer)
viewport.addEventListener('contextmenu', (event) => event.preventDefault())
viewport.addEventListener('wheel', (event) => {
  viewport.scrollTop += event.deltaY
  viewport.scrollLeft += event.deltaX
})
viewport.addEventListener('keydown', (event) => {
  const steps: Record<string, number> = {
    ArrowUp: -48,
    ArrowDown: 48,
    PageUp: -viewport.clientHeight,
    PageDown: viewport.clientHeight
  }
  const delta = steps[event.key]
  if (delta !== undefined) {
    event.preventDefault()
    viewport.scrollTop += delta
  }
})
window.addEventListener('resize', layout)
document.addEventListener('visibilitychange', () => {
  if (document.hidden) checkpoint(true)
})
setInterval(() => checkpoint(), 250)

function processHistory(action: () => boolean) {
  finish()
  const before = history.strokes
  if (!action()) return
  count = history.strokes.reduce((total, stroke) => total + stroke.points.length, 0)
  limit = ''
  changed()
  repaintArea(history.strokes, changedStrokes(before, history.strokes))
  updateControls()
}

for (const choice of ['pen', 'highlighter', 'eraser'] as const)
  button(choice).onclick = () => {
    tool = choice
    for (const id of ['pen', 'highlighter', 'eraser']) button(id).setAttribute('aria-pressed', String(id === choice))
  }
button('finger').onclick = () => {
  fingerDrawing = !fingerDrawing
  button('finger').setAttribute('aria-pressed', String(fingerDrawing))
  closeMenu()
  updateControls()
}
button('measure').onclick = () => {
  measuring = !measuring
  firstEvent = samples = frames = delay = 0
  button('measure').setAttribute('aria-pressed', String(measuring))
  speed.hidden = !measuring
  speed.textContent = 'Waiting for movement…'
  closeMenu()
}
function closeMenu() {
  menu.open = false
  menu.querySelector('summary')?.focus()
}
button('undo').onclick = () => processHistory(history.undo)
button('redo').onclick = () => processHistory(history.redo)
const clearPrompt = get<HTMLDialogElement>('clearPrompt')
button('clear').onclick = () => {
  closeMenu()
  clearPrompt.returnValue = ''
  clearPrompt.showModal()
}
clearPrompt.onclose = () => {
  if (clearPrompt.returnValue === 'clear' && history.strokes.length) processHistory(() => history.commit([]))
}

function requestCancel() {
  if (saving || canceling) return
  if (clearPrompt.open) {
    clearPrompt.close()
    return
  }
  cancelFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
  canceling = true
  finish()
  checkpoint(true)
  updateControls()
  post({ type: 'cancel', dirty })
}
button('cancel').onclick = requestCancel

button('done').onclick = async () => {
  if (button('done').disabled || !hasInk()) return
  saving = true
  saveError = false
  finish()
  checkpoint(true)
  updateControls()
  try {
    let image = await printDrawing(CANVAS_SCALE)
    image ??= await printDrawing(FALLBACK_SCALE)
    if (!image) throw new Error('Drawing image is too large')
    const { bytes, width, height } = image
    let binary = ''
    for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192))
    post({ type: 'save', data: btoa(binary), width, height })
  } catch {
    saving = false
    saveError = true
    updateControls()
  }
}

async function printDrawing(scale: number) {
  const printed = document.createElement('canvas')
  const width = PAGE_WIDTH * scale
  const height = Math.round(drawing.height * scale)
  if (canvas.some((layer) => layer.getContext('2d')!.isContextLost())) throw new Error('Drawing is not on the page')
  printed.width = width
  printed.height = height
  try {
    const ctx = printed.getContext('2d', { alpha: false })!
    ctx.fillStyle = paperColors[Number(drawing.dark)]!
    ctx.fillRect(0, 0, width, height)
    ctx.drawImage(canvas[0]!, 0, 0, width, height)
    ctx.drawImage(canvas[1]!, 0, 0, width, height)
    const png = await new Promise<Blob>((resolve, reject) => {
      printed.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('No drawing image'))), 'image/png')
    })
    const bytes = addDrawingChunk(new Uint8Array(await png.arrayBuffer()), { ...drawing, strokes: history.strokes })
    return bytes ? { bytes, width, height } : null
  } finally {
    printed.width = printed.height = 0
  }
}

Object.assign(window, {
  pnDrawingInit(text: string, dark: boolean, recovered: boolean, colors: Record<string, string>) {
    document.documentElement.style.colorScheme = dark ? 'dark' : 'light'
    for (const [role, color] of Object.entries(colors)) document.documentElement.style.setProperty('--' + role, color)
    drawing = parseDrawing(text) ?? blankDrawing(dark)
    history = drawingHistory(drawing.strokes)
    count = history.strokes.reduce((total, stroke) => total + stroke.points.length, 0)
    dirty = recovered
    ready = true
    repaintAll()
    updateControls()
    setTimeout(() => {
      suggested = true
      updateControls()
    }, 4500)
  },
  pnDrawingCheckpoint() {
    checkpoint(true)
    post({ type: 'checkpointed' })
  },
  pnDrawingCheckpointFailed() {
    snapshotPending = checkpointError = true
    updateControls()
  },
  pnDrawingCheckpointSaved() {
    checkpointError = false
    updateControls()
  },
  pnDrawingCancel: requestCancel,
  pnDrawingKeepEditing() {
    canceling = false
    updateControls()
    cancelFocus?.focus()
    cancelFocus = null
  },
  pnDrawingSaveFailed() {
    saving = false
    saveError = true
    updateControls()
    button('done').focus()
  }
})
updateControls()
post({ type: 'ready' })
