package app.peernotes.aikey

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

class AiKeyModule : Module() {
  private val alias = "app.peernotes.ai"
  private val entry = "credential"
  private val preferences
    get() = requireNotNull(appContext.reactContext)
      .getSharedPreferences("peernotes_ai_key", Context.MODE_PRIVATE)

  private fun keyStore() = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

  private fun cipher() = Cipher.getInstance("AES/GCM/NoPadding")

  // Only status values or the decrypted credential cross back to JS.
  override fun definition() = ModuleDefinition {
    Name("PeerNotesAiKey")

    AsyncFunction("get") {
      try {
        val stored = preferences.getString(entry, null)
        if (stored == null) {
          ""
        } else {
          val (iv, payload) = stored.split(':', limit = 2).map { Base64.decode(it, Base64.NO_WRAP) }
          val key = keyStore().getKey(alias, null) as SecretKey
          val cipher = cipher()
          cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, iv))
          cipher.doFinal(payload).toString(Charsets.UTF_8)
        }
      } catch (_: Exception) {
        null
      }
    }

    AsyncFunction("set") { value: String ->
      try {
        val key = (keyStore().getKey(alias, null) as? SecretKey)
          ?: KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").run {
            init(KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
              .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
              .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
              .build())
            generateKey()
          }
        val cipher = cipher()
        cipher.init(Cipher.ENCRYPT_MODE, key)
        val iv = Base64.encodeToString(cipher.iv, Base64.NO_WRAP)
        val payload = Base64.encodeToString(cipher.doFinal(value.toByteArray(Charsets.UTF_8)), Base64.NO_WRAP)
        preferences.edit().putString(entry, "$iv:$payload").commit()
      } catch (_: Exception) {
        false
      }
    }

    AsyncFunction("delete") {
      val cleared = try {
        preferences.edit().remove(entry).commit()
      } catch (_: Exception) {
        false
      }
      val destroyed = try {
        keyStore().deleteEntry(alias)
        true
      } catch (_: Exception) {
        false
      }
      cleared || destroyed
    }
  }
}
