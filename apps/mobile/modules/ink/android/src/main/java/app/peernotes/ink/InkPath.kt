package app.peernotes.ink

import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF

// Build the same geometry from live samples or a saved mark. The active pen
// and the finished page share pressure, colour, opacity and coordinates.
internal class InkPath(val color: Int, val weight: Int, val marker: Boolean) {
  val bounds = RectF()
  private val lines = arrayOfNulls<Path>(8)
  private var count = 0
  private var lastX = 0f
  private var lastY = 0f
  private var firstBand = 0

  fun add(qx: Int, qy: Int, pressure: Int) {
    val x = qx / 4f
    val y = qy / 4f
    val band = if (marker) 4 else (pressure * 7 / 100).coerceIn(0, 7)
    if (count == 0) {
      firstBand = band
      bounds.set(x, y, x, y)
    } else {
      // One path per pressure band keeps drawing bounded to eight calls.
      val path = lines[band] ?: Path().also { lines[band] = it }
      path.moveTo(lastX, lastY)
      path.lineTo(x, y)
      bounds.union(x, y)
    }
    lastX = x
    lastY = y
    count++
  }

  private fun width(band: Int) = weight * if (marker) 1f else (.5f + band / 7f)

  fun paint(canvas: Canvas, brush: Paint, palette: IntArray) {
    brush.color = palette[color]
    brush.alpha = if (marker) 90 else 255
    if (count == 1) {
      brush.strokeWidth = width(firstBand)
      canvas.drawPoint(lastX, lastY, brush)
      return
    }
    for (band in lines.indices) {
      val path = lines[band] ?: continue
      brush.strokeWidth = width(band)
      canvas.drawPath(path, brush)
    }
  }
}
