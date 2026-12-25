package app.peernotes.ink

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.util.UUID
import android.content.Context

class InkModule : Module() {
  private val preferences
    get() = requireNotNull(appContext.reactContext).getSharedPreferences("peernotes_ink",Context.MODE_PRIVATE)

  override fun definition() = ModuleDefinition {
    Name("PeerNotesInk")
    Function("newId") { UUID.randomUUID().toString() }
    Function("fingerMode") { preferences.getBoolean("finger",false) }
    Function("setFingerMode") { value: Boolean -> preferences.edit().putBoolean("finger",value).apply() }
    Function("rightRail") { preferences.getBoolean("right",false) }
    Function("setRightRail") { value: Boolean -> preferences.edit().putBoolean("right",value).apply() }
    View(InkView::class) {
      Events("onAction", "onPreview", "onSelection", "onPage", "onFinger")
      Prop("tools") { view: InkView, data: String -> view.configure(data) }
      Prop("pages") { view: InkView, data: String -> view.replace(data) }
      Prop("jump") { view: InkView, data: String -> view.jump(data.substringBefore(':')) }
      AsyncFunction("exportPage") { view: InkView, page: String -> view.exportPage(page) }
      AsyncFunction("writingImage") { view: InkView, snapshot: String -> view.writingImage(snapshot) }
    }
  }
}
