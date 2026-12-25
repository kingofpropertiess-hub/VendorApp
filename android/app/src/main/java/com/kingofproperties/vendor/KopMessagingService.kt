package com.kingofproperties.vendor

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.media.RingtoneManager
import android.os.Build
import androidx.core.app.NotificationCompat
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage

class KopMessagingService : FirebaseMessagingService() {

  override fun onNewToken(token: String) {
    super.onNewToken(token)
    KopPushModule.emitTokenRefresh(token)
  }

  override fun onMessageReceived(remoteMessage: RemoteMessage) {
    super.onMessageReceived(remoteMessage)
    val data = remoteMessage.data
    val title = data["title"] ?: remoteMessage.notification?.title ?: "New Booking Alert"
    val baseBody = data["body"] ?: remoteMessage.notification?.body ?: "You have a new booking on King of Properties."
    val bookingId = data["bookingId"] ?: ""
    val customerPhone = data["customerPhone"] ?: ""
    val propertyTitle = data["propertyTitle"] ?: ""
    val bookingDate = data["bookingDate"] ?: ""
    val slotLabel = data["slotLabel"] ?: ""

    val expandedParts = mutableListOf(baseBody)
    if (propertyTitle.isNotBlank() && !baseBody.contains(propertyTitle)) {
      expandedParts.add("Listing: $propertyTitle")
    }
    if (bookingDate.isNotBlank() && !baseBody.contains(bookingDate)) {
      expandedParts.add("When: ${listOf(bookingDate, slotLabel).filter { it.isNotBlank() }.joinToString(" · ")}")
    }
    if (customerPhone.isNotBlank() && !baseBody.contains(customerPhone)) {
      expandedParts.add("Guest phone: $customerPhone")
    }
    val bigText = expandedParts.joinToString("\n")

    showBookingNotification(
      title = title,
      body = baseBody,
      bigText = bigText,
      data = data,
      bookingId = bookingId
    )
  }

  private fun showBookingNotification(
    title: String,
    body: String,
    bigText: String,
    data: Map<String, String>,
    bookingId: String
  ) {
    val manager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager

    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      val channel = NotificationChannel(
        CHANNEL_ID,
        "Booking & Payment Alerts",
        NotificationManager.IMPORTANCE_HIGH
      ).apply {
        description = "Instant alerts when a customer books or pays for your listing."
        enableLights(true)
        lightColor = Color.parseColor("#E11D48")
        enableVibration(true)
      }
      manager.createNotificationChannel(channel)
    }

    val intent = Intent(this, MainActivity::class.java).apply {
      addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_NEW_TASK)
      putExtra("kop_booking_id", bookingId)
      putExtra("bookingId", bookingId)
      putExtra("type", data["type"] ?: "booking")
      putExtra("screen", data["screen"] ?: "BookingDetail")
    }

    val requestCode = if (bookingId.isNotBlank()) bookingId.hashCode() else (System.currentTimeMillis() % 100000).toInt()
    val pendingIntent = PendingIntent.getActivity(
      this,
      requestCode,
      intent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    )

    val soundUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION)
    val builder = NotificationCompat.Builder(this, CHANNEL_ID)
      .setSmallIcon(R.mipmap.ic_launcher)
      .setColor(Color.parseColor("#E11D48"))
      .setContentTitle(title)
      .setContentText(body)
      .setStyle(
        NotificationCompat.BigTextStyle()
          .bigText(bigText)
          .setSummaryText("Tap to view details & contact guest")
      )
      .setPriority(NotificationCompat.PRIORITY_HIGH)
      .setCategory(NotificationCompat.CATEGORY_MESSAGE)
      .setSound(soundUri)
      .setAutoCancel(true)
      .setContentIntent(pendingIntent)

    manager.notify(requestCode, builder.build())
  }

  companion object {
    const val CHANNEL_ID = "kop_vendor_bookings"
  }
}
