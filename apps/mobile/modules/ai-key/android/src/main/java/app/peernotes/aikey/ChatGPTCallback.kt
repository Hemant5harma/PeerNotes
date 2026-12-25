package app.peernotes.aikey

import java.io.Closeable
import java.io.InputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.URI
import java.net.URLDecoder

// A fresh listener belongs to one OAuth attempt. The caller owns its lifetime
// and must close it on cancellation, timeout and module destruction.
internal class ChatGPTCallback(private val state: String) : Closeable {
  private val listener = ServerSocket(0, 4, InetAddress.getByName("127.0.0.1"))
  private val host = "127.0.0.1:${listener.localPort}"
  val redirectUri = "http://$host/auth/callback"

  override fun close() = listener.close()

  fun await(): String? {
    val deadline = System.nanoTime() + 300_000_000_000L
    while (!listener.isClosed) {
      val remaining = (deadline - System.nanoTime()) / 1_000_000L
      if (remaining < 1) break
      listener.soTimeout = remaining.toInt()
      val result = listener.accept().use { socket ->
        val callback = runCatching { parse(socket) }.getOrNull()
        val status = if (callback == null) "400 Bad Request" else "200 OK"
        val message = if (callback == null) "Invalid request." else "Return to PeerNotes to finish signing in."
        runCatching {
          socket.getOutputStream().write((
            "HTTP/1.1 $status\r\nConnection: close\r\nCache-Control: no-store\r\n" +
            "Referrer-Policy: no-referrer\r\nContent-Security-Policy: default-src 'none'\r\n" +
            "Content-Type: text/plain; charset=utf-8\r\nContent-Length: ${message.length}\r\n\r\n$message"
          ).toByteArray())
        }
        callback
      }
      if (result != null && !listener.isClosed) return result
    }
    return null
  }

  private fun parse(socket: Socket): String? {
    if (!socket.inetAddress.isLoopbackAddress) return null
    socket.soTimeout = 2000
    val input = socket.getInputStream().buffered()
    val end = System.nanoTime() + 2_000_000_000L
    val request = line(input, end).split(' ')
    if (request.size != 3 || request[0] != "GET" || request[2] != "HTTP/1.1") return null
    val target = request[1]
    if (!target.startsWith("/auth/callback?") || '#' in target) return null
    var matched = false
    var size = 0
    while (true) {
      val header = line(input, end)
      if (header.isEmpty()) break
      size += header.length
      if (size > 16384 || ':' !in header) return null
      when (header.substringBefore(':').trim().lowercase()) {
        "origin" -> return null
        "host" -> {
          if (matched || header.substringAfter(':').trim() != host) return null
          matched = true
        }
      }
    }
    if (!matched) return null
    val query = URI(target).rawQuery.split('&')
    val states = query.filter { URLDecoder.decode(it.substringBefore('='), "UTF-8") == "state" }
    if (states.size != 1 || URLDecoder.decode(states.single().substringAfter('='), "UTF-8") != state) return null
    return "http://$host$target"
  }

  private fun line(input: InputStream, end: Long): String {
    val result = StringBuilder()
    while (result.length <= 8192 && System.nanoTime() < end) {
      val c = input.read()
      if (c == 13 && input.read() == 10) return result.toString()
      require(c in 32..126)
      result.append(c.toChar())
    }
    throw IllegalArgumentException()
  }
}
