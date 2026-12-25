package app.peernotes.ink

import android.content.Context
import android.graphics.*
import android.net.Uri
import android.util.Base64
import android.view.MotionEvent
import android.view.PointerIcon
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.File
import java.util.UUID
import kotlin.math.*

private const val W = 1024f
private const val H = 1448f
private const val STEP = H + 24f
private const val MAX_SAMPLES = 3000
private fun JSONArray.ints() = IntArray(length()) { getInt(it) }

private class Mark(val id: String, val points: IntArray, val ink: InkPath) {
  val bounds = RectF(ink.bounds).apply { inset(-ink.weight / 2f, -ink.weight / 2f) }

  fun hit(x: Float, y: Float, tolerance: Float): Boolean {
    val r = tolerance + ink.weight / 2f
    if (x < bounds.left-r || x > bounds.right+r || y < bounds.top-r || y > bounds.bottom+r) return false
    var ax = points[0]/4f
    var ay = points[1]/4f
    for (i in 0 until points.size step 3) {
      val bx = points[i]/4f
      val by = points[i+1]/4f
      val dx = bx-ax
      val dy = by-ay
      val t = (((x-ax)*dx + (y-ay)*dy) / max(.01f,dx*dx+dy*dy)).coerceIn(0f,1f)
      if (hypot(x-ax-t*dx,y-ay-t*dy) <= r) return true
      ax = bx
      ay = by
    }
    return false
  }
}

private class Sheet(val id: String, val paper: String) {
  val marks = linkedMapOf<String,Mark>()
  var display: RenderNode? = null
  fun invalidate() {
    display?.discardDisplayList()
    display = null
  }
}

class InkView(context: Context, appContext: AppContext) : ExpoView(context,appContext) {
  private val onAction by EventDispatcher<Map<String,Any>>()
  private val onPreview by EventDispatcher<Map<String,Any>>()
  private var livePreview = false
  private var previewId: String? = null
  private var nextPreview = 0L
  private val onSelection by EventDispatcher<Map<String,Any>>()
  private val onPage by EventDispatcher<Map<String,Any>>()
  private val onFinger by EventDispatcher<Map<String,Any>>()
  private var sheets = listOf<Sheet>()
  private var selected = setOf<String>()
  private val brush = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    style = Paint.Style.STROKE
    strokeCap = Paint.Cap.ROUND
    strokeJoin = Paint.Join.ROUND
  }
  private val rule = Paint(Paint.ANTI_ALIAS_FLAG)
  private var palette = intArrayOf(Color.BLACK)
  private var light = palette
  private var dark = false
  private var tool = "pen"
  private var color = 0
  private var weight = 4
  private var enabledInk = false
  private var finger = false
  private var zoom = 1f
  private var left = 0f
  private var topOffset = 0f
  private var lastX = 0f
  private var lastY = 0f
  private var distance = 0f
  private var current = ""
  private var pendingJump = ""
  private var pointer = -1
  private var stylus = false
  private var active = ""
  private var drawingPage = ""
  private var capturedColor = 0
  private var capturedWeight = 4
  private var downTimeMs = 0L
  private val samples = mutableListOf<Int>()
  private val erased = linkedSetOf<String>()
  private val trace = Path()
  private var activeInk: InkPath? = null
  private val scale get() = max(.001f, width / W * zoom)
  private val gap get() = max(0f,(height/scale - H)/2f)
  private val density get() = resources.displayMetrics.density
  init { setWillNotDraw(false) }

  override fun onResolvePointerIcon(event: MotionEvent, pointerIndex: Int): PointerIcon? {
    if (enabledInk && tool == "pen" && event.getToolType(pointerIndex) == MotionEvent.TOOL_TYPE_STYLUS) {
      return PointerIcon.getSystemIcon(context, PointerIcon.TYPE_NULL)
    }
    return super.onResolvePointerIcon(event, pointerIndex)
  }

  fun configure(data: String) {
    val config = JSONObject(data)
    fun colors(name: String): IntArray {
      val items = config.getJSONArray(name)
      return IntArray(items.length()) { Color.parseColor(items.getString(it)) }
    }
    light = colors("colors")
    val night = config.getBoolean("dark")
    if (night != dark) sheets.forEach { it.invalidate() }
    dark = night
    palette = if (dark) colors("darkColors") else light
    tool = config.getString("tool")
    color = config.getInt("color")
    weight = config.getInt("width")
    finger = config.getBoolean("finger")
    enabledInk = config.getBoolean("writable")
    livePreview = config.optBoolean("livePreview", false) && enabledInk
    val ids = config.getJSONArray("selected")
    selected = List(ids.length()) { ids.getString(it) }.toSet()
    if (!enabledInk) cancelMark()
    invalidate()
  }

  private fun sheet(page: JSONObject): Sheet {
    val sheet = Sheet(page.getString("id"), page.getString("paper"))
    val marks = page.getJSONArray("strokes")
    for (i in 0 until marks.length()) {
      val s = marks.getJSONObject(i)
      val id = s.getString("id")
      val points = s.getJSONArray("points").ints()
      val ink = InkPath(s.getInt("color"), s.getInt("width"), s.getBoolean("marker"))
      for (i in points.indices step 3) ink.add(points[i], points[i+1], points[i+2])
      sheet.marks[id] = Mark(id, points, ink)
    }
    return sheet
  }

  fun replace(data: String) {
    val pages = JSONObject(data).getJSONArray("pages")
    val oldIndex = sheets.indexOfFirst { it.id == current }
    sheets = List(pages.length()) { index -> sheet(pages.getJSONObject(index)) }
    val index = sheets.indexOfFirst { it.id == current }
    if (oldIndex >= 0 && index >= 0) topOffset += (index-oldIndex)*STEP
    if (pendingJump.isNotEmpty()) jump(pendingJump)
    constrain()
  }

  fun jump(id: String) {
    val index = sheets.indexOfFirst { it.id == id }
    if (index < 0 || width == 0) { pendingJump = id; return }
    pendingJump = ""
    topOffset = index*STEP
    zoom = 1f
    left = 0f
    constrain()
  }

  override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
    super.onSizeChanged(w,h,oldw,oldh)
    if (pendingJump.isNotEmpty()) jump(pendingJump)
    constrain()
  }

  private fun constrain() {
    left = left.coerceIn(0f,max(0f,W-width/scale))
    topOffset = topOffset.coerceIn(0f,max(0f,sheets.size*STEP-24f-height/scale+2*gap))
    val index = ((topOffset + height/scale/2 - gap) / STEP).toInt()
    val id = sheets.getOrNull(index)?.id
    if (id != null && current != id) {
      current = id
      onPage(mapOf("page" to id))
    }
    postInvalidateOnAnimation()
  }

  private fun paper(c: Canvas, sheet: Sheet, night: Boolean, exporting: Boolean = false) {
    c.drawColor(if (night) Color.rgb(29,35,43) else Color.rgb(255,254,250))
    rule.color = if (night) Color.rgb(65,77,90) else Color.rgb(211,223,235)
    rule.strokeWidth = 1.4f
    if (sheet.paper == "grid") for (x in 32..1024 step 48) c.drawLine(x.toFloat(),0f,x.toFloat(),H,rule)
    if (sheet.paper != "plain") for (y in 48..1448 step 48) {
      if (sheet.paper == "dotted") {
        for (x in 32..1024 step 48) c.drawCircle(x.toFloat(),y.toFloat(),2.5f,rule)
      } else c.drawLine(0f,y.toFloat(),W,y.toFloat(),rule)
    }
    for (s in sheet.marks.values) {
      if (!exporting && s.id in erased) continue
      val moving = !exporting && active=="move" && sheet.id==drawingPage && samples.size >= 6 && s.id in selected
      if (moving) {
        c.save()
        c.translate((samples[samples.size-3]-samples[0])/4f,(samples[samples.size-2]-samples[1])/4f)
      }
      s.ink.paint(c,brush,if (exporting) light else palette)
      if (!exporting && s.id in selected) {
        brush.color = Color.rgb(22,163,152)
        brush.strokeWidth = 2f
        c.drawRect(s.bounds,brush)
      }
      if (moving) c.restore()
    }
  }

  // Reuse the recorded page while the pen is down. A new input sample
  // invalidates just the live trace, not thousands of finished paths.
  private fun drawSheet(c: Canvas, sheet: Sheet) {
    if (c.isHardwareAccelerated && selected.isEmpty() && erased.isEmpty()) {
      val node = sheet.display ?: RenderNode("Handwriting").also {
        it.setPosition(0,0,W.toInt(),H.toInt())
        sheet.display = it
      }
      if (!node.hasDisplayList()) {
        val content = node.beginRecording()
        try { paper(content,sheet,dark) } finally { node.endRecording() }
      }
      c.drawRenderNode(node)
    } else paper(c,sheet,dark)
    if (sheet.id == drawingPage && samples.isNotEmpty()) {
      activeInk?.paint(c, brush, palette)
      if (active == "lasso") {
        brush.color = Color.rgb(22,163,152)
        brush.strokeWidth = 2f
        if (samples.size==3) c.drawPoint(samples[0]/4f,samples[1]/4f,brush) else c.drawPath(trace,brush)
      }
    }
  }

  override fun onDraw(c: Canvas) {
    super.onDraw(c)
    if (sheets.isEmpty() || palette.size < 7) return
    c.save()
    // React Native can leave parent clipping disabled. Keep the paper out
    // of the system navigation inset even when zoomed or in split screen.
    c.clipRect(0, 0, width, height)
    c.scale(scale,scale)
    c.translate(-left,gap-topOffset)
    val first = max(0,((topOffset-gap)/STEP).toInt())
    val last = min(sheets.lastIndex,((topOffset-gap+height/scale)/STEP).toInt())
    sheets.forEachIndexed { i, sheet -> if (i < first - 1 || i > last + 1) sheet.invalidate() }
    for (index in first..last) {
      c.save()
      c.translate(0f,index*STEP)
      c.clipRect(0f,0f,W,H)
      drawSheet(c,sheets[index])
      c.restore()
    }
    c.restore()
  }

  // Render the saved snapshot approved in JS. Never include live input,
  // the screen, adjacent pages, or an intermediate file in the app cache.
  fun writingImage(snapshot: String): String {
    val bitmap = Bitmap.createBitmap(W.toInt(), H.toInt(), Bitmap.Config.ARGB_8888)
    try {
      paper(Canvas(bitmap), sheet(JSONObject(snapshot)), false, true)
      val output = ByteArrayOutputStream()
      check(bitmap.compress(Bitmap.CompressFormat.PNG, 100, output))
      check(output.size() <= 2560 * 1024)
      return "data:image/png;base64," + Base64.encodeToString(output.toByteArray(), Base64.NO_WRAP)
    } finally { bitmap.recycle() }
  }

  fun exportPage(id: String): String {
    val bitmap = Bitmap.createBitmap(1536,2172,Bitmap.Config.ARGB_8888)
    try {
      val c = Canvas(bitmap)
      c.scale(1.5f,1.5f)
      paper(c,sheets.first { it.id == id },false,true)
      val file = File.createTempFile("page-", ".png",context.cacheDir)
      file.outputStream().use { check(bitmap.compress(Bitmap.CompressFormat.PNG,100,it)) }
      return Uri.fromFile(file).toString()
    } finally { bitmap.recycle() }
  }
  // Bound the bridge cost independently of the length of a stroke. Overlap
  // samples so a skipped preview can be repaired by the next one.
  private fun previewMark(time: Long) {
    if (!livePreview || time < nextPreview || samples.isEmpty() || (active != "pen" && active != "marker")) return
    nextPreview = time + 40L
    val id = previewId ?: UUID.randomUUID().toString().also { previewId = it }
    val start = max(0, samples.size - 16 * 3)
    val frame = JSONObject().put("kind", "draw").put("id", id).put("page", drawingPage)
      .put("marker", active == "marker").put("color", capturedColor).put("width", capturedWeight)
      .put("offset", start / 3).put("points", JSONArray(samples.subList(start, samples.size)))
    onPreview(mapOf("json" to frame.toString()))
  }

  private fun cancelMark() {
    previewId?.let { id ->
      val frame = JSONObject().put("kind", "cancel").put("id", id).put("page", drawingPage)
      onPreview(mapOf("json" to frame.toString()))
      previewId = null
    }
    pointer = -1
    stylus = false
    drawingPage = ""
    active = ""
    samples.clear()
    activeInk = null
    trace.reset()
    erased.clear()
    invalidate()
  }

  private fun sample(px: Float, py: Float, pressure: Float) {
    val index = sheets.indexOfFirst { it.id == drawingPage }
    if (index < 0) return
    val x = (px/scale + left).coerceIn(0f,W)
    val y = (py/scale + topOffset-gap-index*STEP).coerceIn(0f,H)
    if (active == "erase") {
      for (mark in sheets[index].marks.values) {
        if (erased.size < 512 && mark.id !in erased && mark.hit(x,y,8*density/scale)) erased.add(mark.id)
      }
      return
    }
    val qx = (x*4).roundToInt()
    val qy = (y*4).roundToInt()
    if (samples.size >= 3 && samples[samples.size-3] == qx && samples[samples.size-2] == qy) return
    if (samples.size >= MAX_SAMPLES*3) {
      if (active != "pen" && active != "marker") return
      finishMark()
      samples.subList(0,samples.size-3).clear()
      activeInk = InkPath(capturedColor, capturedWeight, active == "marker").also {
        it.add(samples[0], samples[1], samples[2])
      }
    }
    if (active == "lasso") {
      if (samples.isEmpty()) trace.moveTo(x,y) else trace.lineTo(x,y)
    }
    val force = if (stylus && pressure.isFinite() && pressure > 0) (pressure*100).roundToInt().coerceIn(0,100) else 50
    activeInk?.add(qx, qy, force)
    samples.add(qx)
    samples.add(qy)
    samples.add(force)
  }

  private fun finishMark() {
    val sheet = sheets.firstOrNull { it.id == drawingPage } ?: return
    val id = previewId ?: UUID.randomUUID().toString()
    previewId = null
    val action = mutableMapOf<String, Any>("id" to id, "page" to sheet.id)
    when (active) {
      "erase" -> {
        if (erased.isEmpty()) return
        action["kind"] = "erase"
        action["ids"] = erased.toList()
      }
      "lasso" -> {
        val region = Region()
        trace.close()
        region.setPath(trace,Region(0,0,W.toInt(),H.toInt()))
        val hits = sheet.marks.values.filter { s ->
          (0 until s.points.size step 3).any { i -> region.contains(s.points[i]/4,s.points[i+1]/4) }
        }.take(512).map { it.id }
        onSelection(mapOf("ids" to hits,"page" to sheet.id))
        return
      }
      "move" -> {
        if (samples.size < 6) return
        action["kind"] = "move"
        action["ids"] = selected.toList()
        action["scale"] = 1
        action["dx"] = (samples[samples.size-3]-samples[0])/4f
        action["dy"] = (samples[samples.size-2]-samples[1])/4f
      }
      "pen", "marker" -> {
        if (samples.isEmpty()) return
        val points = samples.toList()
        val mark = Mark(id, samples.toIntArray(), requireNotNull(activeInk))
        sheet.marks[id] = mark
        sheet.invalidate()
        action["kind"] = "draw"
        action["points"] = points
        action["color"] = capturedColor
        action["width"] = capturedWeight
        action["marker"] = mark.ink.marker
      }
      else -> return
    }
    onAction(mapOf("json" to JSONObject(action).toString()))
  }

  // Anchor pinch zoom to the paper point beneath the fingers.
  private fun navigate(e: MotionEvent) {
    val two = e.pointerCount > 1
    val x = if (two) (e.x+e.getX(1))/2 else e.x
    val y = if (two) (e.y+e.getY(1))/2 else e.y
    val span = if (two) hypot(e.x-e.getX(1),e.y-e.getY(1)) else 0f
    if (e.actionMasked == MotionEvent.ACTION_MOVE && (span>0)==(distance>0)) {
      val anchorX = left + lastX/scale
      val anchorY = topOffset - gap + lastY/scale
      if (span>0) zoom = (zoom * span/distance).coerceIn(1f,5f)
      left = anchorX - x/scale
      topOffset = anchorY - y/scale + gap
      constrain()
    }
    distance = span
    lastX = x
    lastY = y
  }

  override fun onTouchEvent(e: MotionEvent): Boolean {
    if (sheets.isEmpty()) return false
    val action = e.actionMasked
    val i = e.actionIndex
    val type = e.getToolType(i)
    val pen = type==MotionEvent.TOOL_TYPE_STYLUS || type==MotionEvent.TOOL_TYPE_ERASER
    if (action == MotionEvent.ACTION_CANCEL) { cancelMark(); return true }
    if (action == MotionEvent.ACTION_DOWN || action == MotionEvent.ACTION_POINTER_DOWN) {
      if (pointer>=0 && stylus) return true
      cancelMark()
      if (enabledInk && (pen || (finger && e.pointerCount==1))) {
        val y = e.getY(i)/scale + topOffset-gap
        val sheet = sheets.getOrNull(floor(y/STEP).toInt())
        if (sheet != null && y%STEP <= H) {
          pointer = e.getPointerId(i)
          stylus = pen
          drawingPage = sheet.id
          active = when {
            type==MotionEvent.TOOL_TYPE_ERASER || e.buttonState and MotionEvent.BUTTON_STYLUS_PRIMARY != 0 -> "erase"
            tool=="lasso" && selected.isNotEmpty() && sheet.marks.keys.any { it in selected } -> "move"
            else -> tool
          }
          capturedWeight = weight
          capturedColor = color
          if (active == "pen" || active == "marker") activeInk = InkPath(color, weight, active == "marker")
          sample(e.getX(i),e.getY(i),e.getPressure(i))
          previewMark(e.eventTime)
        }
      } else {
        downTimeMs = if(e.pointerCount==1) e.eventTime else 0
        navigate(e)
      }
    } else if (pointer>=0) {
      val p = e.findPointerIndex(pointer)
      if (p<0) { cancelMark(); return true }
      if (action==MotionEvent.ACTION_MOVE) {
        for (h in 0 until e.historySize) sample(e.getHistoricalX(p,h),e.getHistoricalY(p,h),e.getHistoricalPressure(p,h))
        sample(e.getX(p),e.getY(p),e.getPressure(p))
        previewMark(e.eventTime)
      } else if ((action==MotionEvent.ACTION_UP || action==MotionEvent.ACTION_POINTER_UP) && p==i) {
        if (e.flags and MotionEvent.FLAG_CANCELED == 0) {
          sample(e.getX(p),e.getY(p),e.getPressure(p))
          finishMark()
        }
        cancelMark()
      }
    } else {
      if (action==MotionEvent.ACTION_MOVE && hypot(e.x-lastX,e.y-lastY)>density) downTimeMs = 0
      if (enabledInk && !finger && !pen && action==MotionEvent.ACTION_UP && e.eventTime-downTimeMs<240) onFinger(emptyMap())
      navigate(e)
    }
    postInvalidateOnAnimation()
    return true
  }
}
