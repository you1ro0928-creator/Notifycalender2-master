# Denpathon: Android AI → GAS → Calendar

This is a working copy made from the supplied Android ZIP. The original archive is unchanged.

## Data flow

1. `NotifyService` listens to Teams, LINE, and Discord notifications and keeps up to 30 recent items in app-private storage on the phone.
2. When the user opens the app and taps **通知をAIで整理してGASへ送信**, Gemini Nano on the phone extracts schedule JSON. Notification text is not sent to an AI cloud API.
3. The app sends only the structured `items` JSON and the GAS authentication token to the URL entered in the app.
4. `gas/Code.gs` validates the JSON and writes to the explicitly configured `CALENDAR_ID`. It does not call an AI service.

Gemini Nano can only run while this app is the top foreground app. The notification listener therefore does not call AI or GAS in the background. If an item is ambiguous, the app keeps that notification on the phone and does not send it.

## Android setup

1. Open this folder in Android Studio and allow Gradle to sync dependencies.
2. Install and open the app. Grant **通知アクセス** in Android Settings.
3. Enter the deployed GAS Web App URL ending in `/exec`, the matching GAS token, and a short profile such as student/year/department. Tap **接続設定・本人情報を保存**.
4. Tap **Gemini Nanoの状態確認・準備**. If the device reports that the feature is unavailable, this on-device AI option cannot run on that device.
5. Notifications from the configured apps are queued. Open the app and tap **通知をAIで整理してGASへ送信** to process them.

Do not commit a personal GAS URL or authentication token to GitHub. Each device should enter the URL and token in the app. The token is saved in that device's private app preferences.

## GAS setup

Use `gas/Code.gs` as the GAS web app code. In the GAS script properties, set:

- `GAS_TOKEN`: the shared token entered in the Android app.
- `CALENDAR_ID`: the destination calendar ID. Choose a calendar shared with the project team if events should not go to the GAS owner's personal calendar.

The GAS owner must have permission to add events to the selected calendar. The Android app does not choose or override the destination calendar.

## JSON sent to GAS

```json
{
  "token": "entered-on-device",
  "requestId": "unique-notification-id",
  "items": [
    {
      "type": "event",
      "title": "Example meeting",
      "date": "2026-12-10",
      "startTime": "15:00",
      "endTime": "16:00",
      "description": "Details",
      "location": "Room 1",
      "tag": "school",
      "color": "RED",
      "priority": "normal"
    }
  ]
}
```

The AI may return multiple items. `type` can be `event`, `task`, `ignore`, or `needs_confirmation`. Only `event` and `task` items create calendar data. `needs_confirmation` results are held back from GAS by the app.

## Current limits

- Notification source apps are currently limited to Teams, LINE, and Discord in `NotifyService.kt`.
- Gemini Nano availability depends on the phone, system services, and model download state.
- Recurring events are sent to confirmation instead of being created.
- The GAS endpoint uses a shared token; do not publish it. For a production multi-user service, a per-user sign-in and authorization design is needed.
