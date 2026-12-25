package app.peernotes.aikey

import java.net.Socket
import java.net.URI
import java.util.concurrent.FutureTask
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread

// JVM integration test. Compile this file and ChatGPTCallback.kt together
// with kotlinc, then run app.peernotes.aikey.ChatGPTCallbackTestKt.
fun main() {
  val state = "example-state"
  val callback = ChatGPTCallback(state)
  val uri = URI(callback.redirectUri)
  check(uri.host == "127.0.0.1" && uri.port > 0 && uri.path == "/auth/callback")
  val result = FutureTask<String?> { callback.await() }
  thread(isDaemon = true) { result.run() }
  fun send(target: String, host: String = uri.authority, headers: String = ""): String {
    Socket(uri.host, uri.port).use { socket ->
      socket.soTimeout = 3000
      socket.getOutputStream().write("GET $target HTTP/1.1\r\nHost: $host\r\n$headers\r\n".toByteArray())
      return socket.getInputStream().bufferedReader().readText()
    }
  }
  val path = "/auth/callback?state=$state&code=synthetic"
  check(send(path, host = "localhost").startsWith("HTTP/1.1 400"))
  check(send(path, headers = "Origin: https://unexpected.invalid\r\n").startsWith("HTTP/1.1 400"))
  check(send(path, headers = "Host: ${uri.authority}\r\n").startsWith("HTTP/1.1 400"))
  check(send("$path&%73tate=duplicate").startsWith("HTTP/1.1 400"))
  check(send("/auth/callback?state=other").startsWith("HTTP/1.1 400"))
  check(send("/other?state=$state").startsWith("HTTP/1.1 400"))
  check(!result.isDone)
  val response = send(path)
  check(response.startsWith("HTTP/1.1 200") && response.contains("Cache-Control: no-store"))
  check(!response.contains(state) && !response.contains("synthetic"))
  check(result.get(3, TimeUnit.SECONDS) == "http://${uri.authority}$path")
  callback.close()
  val cancelled = ChatGPTCallback(state)
  val task = FutureTask { runCatching { cancelled.await() }.getOrNull() }
  thread(isDaemon = true) { task.run() }
  cancelled.close()
  check(task.get(3, TimeUnit.SECONDS) == null)
  println("PASS Android ChatGPT callback, host, path, origin, state, cancellation and redaction")
}
