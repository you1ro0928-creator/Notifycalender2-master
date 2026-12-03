package com.example.notifycalender

import android.app.Notification
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import org.json.JSONObject
import java.security.MessageDigest
import java.util.UUID

/** Keeps notification text on the phone. AI and network work happen only in the foreground app. */
class NotifyService : NotificationListenerService() {
    private val targets = mapOf(
        "com.microsoft.teams" to "Teams",
        "jp.naver.line.android" to "LINE",
        "com.discord" to "Discord"
    )

    override fun onNotificationPosted(sbn: StatusBarNotification) {
        val source = targets[sbn.packageName] ?: return
        if (sbn.notification.flags and Notification.FLAG_GROUP_SUMMARY != 0) return

        val extras = sbn.notification.extras
        val title = extras.getCharSequence(Notification.EXTRA_TITLE)?.toString()?.trim().orEmpty()
        val text = (extras.getCharSequence(Notification.EXTRA_BIG_TEXT)
            ?: extras.getCharSequence(Notification.EXTRA_TEXT))?.toString()?.trim().orEmpty()
        if (title.isBlank() && text.isBlank()) return

        val prefs = getSharedPreferences(Config.PREFS, MODE_PRIVATE)
        val fingerprint = sha256("${sbn.packageName}|$title|$text")
        PendingNotifications.add(prefs, JSONObject()
            .put("requestId", UUID.randomUUID().toString())
            .put("fingerprint", fingerprint)
            .put("source", source)
            .put("title", title.take(300))
            .put("text", text.take(5000))
            .put("receivedAt", sbn.postTime))
    }

    private fun sha256(value: String): String = MessageDigest.getInstance("SHA-256")
        .digest(value.toByteArray(Charsets.UTF_8))
        .joinToString("") { "%02x".format(it) }

}
