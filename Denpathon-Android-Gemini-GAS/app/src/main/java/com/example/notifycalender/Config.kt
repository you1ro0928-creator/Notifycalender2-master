package com.example.notifycalender

import android.content.SharedPreferences
import org.json.JSONArray
import org.json.JSONObject

/** App preference keys. Secrets and deployment URLs are entered on the device, never baked into the APK. */
object Config {
    const val PREFS = "denpathon_settings"
    const val GAS_URL = "gas_url"
    const val GAS_TOKEN = "gas_token"
    const val PROFILE = "user_profile"
    const val PENDING = "pending_notifications"
    const val MAX_PENDING = 30
}

/** Serializes access because the notification listener and the open app share this queue. */
object PendingNotifications {
    private val lock = Any()

    fun read(prefs: SharedPreferences): JSONArray = synchronized(lock) {
        try {
            JSONArray(prefs.getString(Config.PENDING, "[]"))
        } catch (_: Exception) {
            JSONArray()
        }
    }

    fun add(prefs: SharedPreferences, notification: JSONObject) = synchronized(lock) {
        val pending = read(prefs)
        val fingerprint = notification.optString("fingerprint")
        for (i in 0 until pending.length()) {
            if (pending.optJSONObject(i)?.optString("fingerprint") == fingerprint) return@synchronized
        }
        pending.put(notification)
        while (pending.length() > Config.MAX_PENDING) pending.remove(0)
        prefs.edit().putString(Config.PENDING, pending.toString()).apply()
    }

    fun remove(prefs: SharedPreferences, requestId: String) = synchronized(lock) {
        val old = read(prefs)
        val next = JSONArray()
        for (i in 0 until old.length()) {
            val item = old.optJSONObject(i) ?: continue
            if (item.optString("requestId") != requestId) next.put(item)
        }
        prefs.edit().putString(Config.PENDING, next.toString()).apply()
    }
}
