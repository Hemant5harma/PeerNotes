package app.peernotes.aikey

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.math.BigInteger
import java.security.KeyFactory
import java.security.KeyStore
import java.security.MessageDigest
import java.security.SecureRandom
import java.security.Signature
import java.security.spec.RSAPublicKeySpec
import java.util.concurrent.atomic.AtomicReference
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import kotlin.concurrent.thread

class AiKeyModule : Module() {
  private enum class Slot(val alias: String, val entry: String) {
    API("app.peernotes.ai", "credential"),
    CHATGPT("app.peernotes.chatgpt", "chatgpt")
  }

  private val preferences
    get() = requireNotNull(appContext.reactContext)
      .getSharedPreferences("peernotes_ai_key", Context.MODE_PRIVATE)
  private val pending = AtomicReference<ChatGPTCallback?>()
  private val flags = Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP

  private fun keyStore() = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

  private fun cipher() = Cipher.getInstance("AES/GCM/NoPadding")

  private fun read(slot: Slot): String? = try {
    val stored = preferences.getString(slot.entry, null)
    if (stored == null) {
      ""
    } else {
      val (iv, payload) = stored.split(':', limit = 2).map { Base64.decode(it, Base64.NO_WRAP) }
      val key = keyStore().getKey(slot.alias, null) as SecretKey
      val cipher = cipher()
      cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, iv))
      cipher.doFinal(payload).toString(Charsets.UTF_8)
    }
  } catch (_: Exception) {
    null
  }

  private fun write(slot: Slot, value: String): Boolean = try {
    val key = (keyStore().getKey(slot.alias, null) as? SecretKey)
      ?: KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").run {
        init(KeyGenParameterSpec.Builder(slot.alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
          .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
          .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
          .build())
        generateKey()
      }
    val cipher = cipher()
    cipher.init(Cipher.ENCRYPT_MODE, key)
    val iv = Base64.encodeToString(cipher.iv, Base64.NO_WRAP)
    val payload = Base64.encodeToString(cipher.doFinal(value.toByteArray(Charsets.UTF_8)), Base64.NO_WRAP)
    preferences.edit().putString(slot.entry, "$iv:$payload").commit()
  } catch (_: Exception) {
    false
  }

  private fun delete(slot: Slot): Boolean {
    val cleared = try {
      preferences.edit().remove(slot.entry).commit()
    } catch (_: Exception) {
      false
    }
    val destroyed = try {
      keyStore().deleteEntry(slot.alias)
      true
    } catch (_: Exception) {
      false
    }
    return cleared || destroyed
  }

  private fun close(callback: ChatGPTCallback) {
    pending.compareAndSet(callback, null)
    callback.close()
  }

  private fun authorize(redirectUri: String, url: String, promise: Promise) {
    val callback = pending.get()
    if (callback == null || redirectUri != callback.redirectUri) {
      promise.resolve(null)
      return
    }
    try {
      require(url.startsWith("https://auth.openai.com/api/accounts/authorize?"))
      val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url)).addCategory(Intent.CATEGORY_BROWSABLE)
      requireNotNull(appContext.currentActivity).startActivity(intent)
      // Keep the Expo queue free so a cancelled sign-in can close the socket.
      thread(name = "PeerNotes sign-in", isDaemon = true) {
        val result = runCatching { callback.await() }.getOrNull()
        close(callback)
        promise.resolve(result)
      }
    } catch (_: Exception) {
      close(callback)
      promise.resolve(null)
    }
  }

  override fun definition() = ModuleDefinition {
    Name("PeerNotesAiKey")
    AsyncFunction("get") { read(Slot.API) }
    AsyncFunction("set") { value: String -> write(Slot.API, value) }
    AsyncFunction("delete") { delete(Slot.API) }
    AsyncFunction("getChatGPT") { read(Slot.CHATGPT) }
    AsyncFunction("setChatGPT") { value: String -> write(Slot.CHATGPT, value) }
    AsyncFunction("deleteChatGPT") { delete(Slot.CHATGPT) }

    AsyncFunction("random") {
      Base64.encodeToString(ByteArray(32).apply { SecureRandom().nextBytes(this) }, flags)
    }
    AsyncFunction("sha256") { value: String ->
      Base64.encodeToString(MessageDigest.getInstance("SHA-256").digest(value.toByteArray()), flags)
    }
    AsyncFunction("verify") { data: String, signature: String, n: String, e: String ->
      runCatching {
        val spec = RSAPublicKeySpec(BigInteger(1, Base64.decode(n, flags)), BigInteger(1, Base64.decode(e, flags)))
        Signature.getInstance("SHA256withRSA").run {
          initVerify(KeyFactory.getInstance("RSA").generatePublic(spec))
          update(data.toByteArray(Charsets.US_ASCII))
          verify(Base64.decode(signature, flags))
        }
      }.getOrDefault(false)
    }
    AsyncFunction("listen") { state: String ->
      val listener = ChatGPTCallback(state)
      pending.getAndSet(listener)?.close()
      listener.redirectUri
    }
    AsyncFunction("authorize") { redirectUri: String, url: String, promise: Promise ->
      authorize(redirectUri, url, promise)
    }
    AsyncFunction("close") { redirectUri: String ->
      pending.get()?.takeIf { it.redirectUri == redirectUri }?.let { close(it) }
      Unit
    }
    OnDestroy { pending.getAndSet(null)?.close() }
  }
}
