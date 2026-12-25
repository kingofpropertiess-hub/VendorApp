package com.kingofproperties.vendor

import android.content.Intent
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.WritableMap
import com.facebook.react.modules.core.DeviceEventManagerModule
import com.google.firebase.FirebaseApp
import com.google.firebase.messaging.FirebaseMessaging

class KopPushModule(private val reactCtx: ReactApplicationContext) :
  ReactContextBaseJavaModule(reactCtx) {

  init {
    activeContext = reactCtx
  }

  override fun getName(): String = "KopPush"

  @ReactMethod
  fun isConfigured(promise: Promise) {
    try {
      val ready = ensureFirebaseInitialized(reactCtx)
      promise.resolve(ready)
    } catch (_: Throwable) {
      promise.resolve(false)
    }
  }

  @ReactMethod
  fun getToken(promise: Promise) {
    try {
      if (!ensureFirebaseInitialized(reactCtx)) {
        promise.resolve(null)
        return
      }
      FirebaseMessaging.getInstance().token
        .addOnSuccessListener { token -> promise.resolve(token) }
        .addOnFailureListener { promise.resolve(null) }
    } catch (_: Throwable) {
      promise.resolve(null)
    }
  }

  @ReactMethod
  fun getInitialNotification(promise: Promise) {
    val payload = pendingInitialData
    pendingInitialData = null
    if (payload == null) {
      promise.resolve(null)
      return
    }
    promise.resolve(toWritableMap(payload))
  }

  @ReactMethod
  fun addListener(_eventName: String) {
    // Required for RN NativeEventEmitter compatibility.
  }

  @ReactMethod
  fun removeListeners(_count: Int) {
    // Required for RN NativeEventEmitter compatibility.
  }

  companion object {
    @Volatile
    private var activeContext: ReactApplicationContext? = null

    @Volatile
    private var pendingInitialData: Map<String, String>? = null

    private fun ensureFirebaseInitialized(context: ReactApplicationContext): Boolean {
      if (FirebaseApp.getApps(context).isNotEmpty()) return true
      return try {
        FirebaseApp.initializeApp(context) != null
      } catch (_: Throwable) {
        false
      }
    }

    private fun toWritableMap(map: Map<String, String>): WritableMap {
      val out = Arguments.createMap()
      for ((k, v) in map) {
        out.putString(k, v)
      }
      return out
    }

    fun handleIntent(intent: Intent?) {
      if (intent == null) return
      val extras = intent.extras ?: return
      val bookingId = extras.getString("kop_booking_id") ?: extras.getString("bookingId")
      val type = extras.getString("type")
      val screen = extras.getString("screen")
      if (bookingId.isNullOrBlank() && type.isNullOrBlank()) return

      val payload = mutableMapOf<String, String>()
      if (!bookingId.isNullOrBlank()) payload["bookingId"] = bookingId
      if (!type.isNullOrBlank()) payload["type"] = type
      if (!screen.isNullOrBlank()) payload["screen"] = screen

      // Consume once so orientation/config changes do not re-trigger navigation.
      intent.removeExtra("kop_booking_id")
      intent.removeExtra("bookingId")

      val ctx = activeContext
      if (ctx != null && ctx.hasActiveReactInstance()) {
        try {
          ctx
            .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
            .emit("kop_push_opened", toWritableMap(payload))
          return
        } catch (_: Throwable) {
          // Fall back to buffering if JS isn't ready yet.
        }
      }
      pendingInitialData = payload
    }

    fun emitTokenRefresh(token: String) {
      val ctx = activeContext ?: return
      if (!ctx.hasActiveReactInstance()) return
      try {
        ctx
          .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
          .emit("kop_push_token", token)
      } catch (_: Throwable) {
        // Ignore when JS is inactive.
      }
    }
  }
}
