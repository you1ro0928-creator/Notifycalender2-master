/**
 * Denpathon GAS: receive already-parsed events from the Android app and add them
 * to Google Calendar. This file does not call any LLM or external AI API.
 *
 * Required Script Properties:
 *   GAS_TOKEN  Shared authentication token. For migration, TOKEN or API_KEY is
 *              used only when GAS_TOKEN is not set.
 * Required Script Properties:
 *   CALENDAR_ID  Explicit target calendar ID. This prevents accidental writes to
 *                the GAS owner's personal default calendar.
 *
 * Request JSON example:
 * {
 *   "token": "same value as GAS_TOKEN",
 *   "requestId": "unique-notification-id",
 *   "dryRun": true,
 *   "items": [{
 *     "title": "会議",
 *     "date": "2026-12-10",
 *     "startTime": "15:00",
 *     "endTime": "16:00",
 *     "description": "予定の説明",
 *     "location": "学校",
 *     "tag": "学校",
 *     "color": "RED",
 *     "priority": "normal"
 *   }]
 * }
 *
 * Authentication migration:
 * - Request field "token" is preferred; old "apiKey" is also accepted.
 * - Script Property GAS_TOKEN is preferred; old TOKEN/API_KEY are fallbacks.
 * - Keep only one active secret after migration.
 */

const API_VERSION = "denpathon-gas-no-llm-v1";
const TIME_ZONE = "Asia/Tokyo";
const MAX_ITEMS_PER_REQUEST = 8;
const MAX_TITLE_LENGTH = 200;
const MAX_TEXT_LENGTH = 8000;

const CALENDAR_COLORS = {
  PALE_BLUE: CalendarApp.EventColor.PALE_BLUE,
  PALE_GREEN: CalendarApp.EventColor.PALE_GREEN,
  MAUVE: CalendarApp.EventColor.MAUVE,
  PALE_RED: CalendarApp.EventColor.PALE_RED,
  YELLOW: CalendarApp.EventColor.YELLOW,
  ORANGE: CalendarApp.EventColor.ORANGE,
  CYAN: CalendarApp.EventColor.CYAN,
  GRAY: CalendarApp.EventColor.GRAY,
  BLUE: CalendarApp.EventColor.BLUE,
  GREEN: CalendarApp.EventColor.GREEN,
  RED: CalendarApp.EventColor.RED
};

// Open the deployed /exec URL in a browser to confirm which GAS version is running.
function doGet() {
  return apiResponse_({ status: "ready", userMessage: "Denpathon GAS is ready." });
}

function doPost(e) {
  const lock = LockService.getScriptLock();
  let locked = false;

  try {
    const bodyText = e && e.postData && e.postData.contents;
    if (!bodyText) {
      return apiResponse_({ status: "error", userMessage: "リクエスト本文がありません。" });
    }

    let request;
    try {
      request = JSON.parse(bodyText);
    } catch (parseError) {
      return apiResponse_({ status: "error", userMessage: "JSONの形式が正しくありません。" });
    }
    if (!request || typeof request !== "object" || Array.isArray(request)) {
      return apiResponse_({ status: "error", userMessage: "JSONの一番外側はオブジェクトにしてください。" });
    }

    const properties = PropertiesService.getScriptProperties();
    const configuredToken = getConfiguredToken_(properties);
    const suppliedToken = getSuppliedToken_(request);
    if (!configuredToken) {
      return apiResponse_({ status: "error", userMessage: "GAS_TOKEN（または移行中のTOKEN/API_KEY）が設定されていません。" });
    }
    if (!suppliedToken || suppliedToken !== configuredToken) {
      return apiResponse_({ status: "error", userMessage: "認証に失敗しました。JSONのtokenとGASの認証値を確認してください。" });
    }

    const requestId = typeof request.requestId === "string" ? request.requestId.trim() : "";
    if (!requestId) {
      return apiResponse_({ status: "error", userMessage: "requestIdがありません。通知ごとに一意なIDを指定してください。" });
    }

    const items = Array.isArray(request.items) ? request.items : (request.title ? [request] : []);
    if (items.length === 0 || items.length > MAX_ITEMS_PER_REQUEST) {
      return apiResponse_({ status: "error", userMessage: "itemsには1〜8件の予定情報を指定してください。" });
    }

    const dryRun = request.dryRun === true;
    if (request.dryRun !== undefined && typeof request.dryRun !== "boolean") {
      return apiResponse_({ status: "error", userMessage: "dryRunはtrueまたはfalseで指定してください。" });
    }

    lock.waitLock(20000);
    locked = true;

    const batchKey = batchPropertyKey_(requestId);
    if (!dryRun && properties.getProperty(batchKey) === "done") {
      return apiResponse_({
        status: "duplicate",
        userMessage: "このrequestIdはすでに処理されています。",
        requestId: requestId
      });
    }

    const calendar = getCalendar_(properties);
    const results = items.map(function(item, index) {
      try {
        return processItem_(item, index, requestId, calendar, properties, dryRun);
      } catch (itemError) {
        console.error("Denpathon item failed: " + safeErrorMessage_(itemError));
        return {
          status: "error",
          title: item && item.title ? String(item.title).slice(0, MAX_TITLE_LENGTH) : "予定名なし",
          userMessage: "この項目の処理に失敗しました。GASの実行ログを確認してください。"
        };
      }
    });

    const hasError = results.some(function(result) { return result.status === "error"; });
    const hasAction = results.some(function(result) {
      return result.status !== "ignored" && result.status !== "needs_confirmation";
    });
    const overallStatus = hasError ? "error" : (hasAction ? "processed" : "needs_confirmation");
    if (!dryRun && !hasError) properties.setProperty(batchKey, "done");

    return apiResponse_({
      status: overallStatus,
      dryRun: dryRun,
      requestId: requestId,
      userMessage: summarizeResults_(results, dryRun),
      results: results
    });
  } catch (error) {
    console.error("Denpathon request failed: " + safeErrorMessage_(error));
    return apiResponse_({
      status: "error",
      userMessage: "処理中にエラーが発生しました。GASの実行ログを確認してください。"
    });
  } finally {
    if (locked && lock.hasLock()) lock.releaseLock();
  }
}

function processItem_(item, index, requestId, calendar, properties, dryRun) {
  if (!item || typeof item !== "object" || Array.isArray(item)) {
    return { status: "needs_confirmation", reason: "予定情報の形式を確認してください。" };
  }

  const title = typeof item.title === "string" ? item.title.trim() : "";
  if (!title || title.length > MAX_TITLE_LENGTH) {
    return { status: "needs_confirmation", title: title || "予定名なし", reason: "予定名が空か、長すぎます。" };
  }

  const action = String(item.action || item.type || item.itemType || "event").toLowerCase();
  if (action === "ignore") return { status: "ignored", title: title };
  if (action === "needs_confirmation" || action === "confirmation") {
    return { status: "needs_confirmation", title: title, reason: item.reason || "アプリ側で確認が必要と判定されました。" };
  }

  const isTask = action === "task" || action === "create_task";
  if (!isTask && action !== "event" && action !== "create_event") {
    return { status: "needs_confirmation", title: title, reason: "typeはeventまたはtaskを指定してください。" };
  }

  const date = isTask ? String(item.dueDate || item.date || "") : String(item.date || "");
  if (!isRealDate_(date)) {
    return { status: "needs_confirmation", title: title, reason: isTask ? "締切日をYYYY-MM-DDで指定してください。" : "日付をYYYY-MM-DDで指定してください。" };
  }

  let start = null;
  let end = null;
  if (!isTask) {
    if (!isValidTime_(item.startTime) || !isValidTime_(item.endTime)) {
      return { status: "needs_confirmation", title: title, reason: "開始時刻と終了時刻をHH:mmで指定してください。" };
    }
    start = makeDateTime_(date, item.startTime);
    end = makeDateTime_(date, item.endTime);
    if (end.getTime() <= start.getTime()) {
      return { status: "needs_confirmation", title: title, reason: "終了時刻は開始時刻より後にしてください。" };
    }
  }

  const tag = getTag_(item);
  const colorName = resolveColorName_(item.color, tag);
  const priority = ["high", "normal", "low"].indexOf(String(item.priority || "normal").toLowerCase()) >= 0
    ? String(item.priority || "normal").toLowerCase()
    : "normal";

  const signature = itemSignature_(item, isTask, date);
  const itemKey = requestPropertyKey_(requestId + "|" + index + "|" + signature);
  const oldId = properties.getProperty(itemKey);
  if (oldId) {
    const existing = isTask ? findTaskById_(oldId) : calendar.getEventById(oldId);
    if (existing) {
      return { status: "duplicate", itemType: isTask ? "task" : "event", title: title, id: oldId };
    }
  }

  if (!isTask) {
    const conflicts = findConflicts_(calendar, start, end);
    if (conflicts.length > 0) {
      return { status: "conflict", itemType: "event", title: title, conflictingEvents: conflicts };
    }
  }

  if (dryRun) {
    return {
      status: isTask ? "would_create_task" : "would_register",
      itemType: isTask ? "task" : "event",
      title: title,
      date: date,
      startTime: isTask ? "" : item.startTime,
      endTime: isTask ? "" : item.endTime,
      tag: tag,
      color: colorName,
      priority: priority
    };
  }

  const description = makeDescription_(item, tag, priority, requestId);
  if (isTask) {
    const task = createTask_(title, date, description);
    properties.setProperty(itemKey, task.id);
    return { status: "task_registered", itemType: "task", title: title, dueDate: date, tag: tag, priority: priority, id: task.id };
  }

  const event = calendar.createEvent(title, start, end, {
    description: description,
    location: safeString_(item.location, 500)
  });
  event.setColor(CALENDAR_COLORS[colorName]);
  properties.setProperty(itemKey, event.getId());
  return {
    status: "registered",
    itemType: "event",
    title: title,
    date: date,
    startTime: item.startTime,
    endTime: item.endTime,
    tag: tag,
    color: colorName,
    priority: priority,
    id: event.getId()
  };
}

function getConfiguredToken_(properties) {
  return properties.getProperty("GAS_TOKEN") ||
    properties.getProperty("TOKEN") ||
    properties.getProperty("API_KEY") ||
    "";
}

function getSuppliedToken_(request) {
  const values = [request.token, request.apiKey, request.TOKEN];
  for (let i = 0; i < values.length; i++) {
    if (typeof values[i] === "string" && values[i].trim() !== "") return values[i].trim();
  }
  return "";
}

function getTag_(item) {
  const value = item.tag !== undefined ? item.tag : (item.category !== undefined ? item.category : item.genre);
  if (Array.isArray(value)) return value.map(String).join(", ").slice(0, 200);
  return typeof value === "string" ? value.trim().slice(0, 200) : "その他";
}

function resolveColorName_(requestedColor, tag) {
  const color = typeof requestedColor === "string" ? requestedColor.trim().toUpperCase() : "";
  if (Object.prototype.hasOwnProperty.call(CALENDAR_COLORS, color)) return color;

  const text = String(tag || "").toLowerCase();
  if (containsAny_(text, ["学校", "授業", "試験", "課題", "school", "class"])) return "RED";
  if (containsAny_(text, ["仕事", "業務", "会議", "打合せ", "ミーティング", "work", "meeting"])) return "ORANGE";
  if (containsAny_(text, ["部活", "クラブ", "サークル", "club"])) return "GREEN";
  if (containsAny_(text, ["趣味", "ゲーム", "game", "hobby"])) return "BLUE";
  if (containsAny_(text, ["友人", "家族", "交流", "social"])) return "MAUVE";
  if (containsAny_(text, ["旅行", "交通", "移動", "travel", "trip"])) return "CYAN";
  return "GRAY";
}

function containsAny_(text, words) {
  return words.some(function(word) { return text.indexOf(word.toLowerCase()) >= 0; });
}

function itemSignature_(item, isTask, date) {
  return [isTask ? "task" : "event", item.title, date, item.startTime, item.endTime]
    .map(function(value) { return String(value || "").trim().toLowerCase(); })
    .join("|");
}

function makeDescription_(item, tag, priority, requestId) {
  const parts = [];
  const description = safeString_(item.description, MAX_TEXT_LENGTH);
  if (description) parts.push(description);
  if (tag) parts.push("タグ: " + tag);
  if (priority !== "normal") parts.push("重要度: " + (priority === "high" ? "高" : "低"));
  parts.push("[Denpathon requestId: " + requestId + "]");
  return parts.join("\n\n");
}

function createTask_(title, dueDate, notes) {
  if (typeof Tasks === "undefined" || !Tasks.Tasks) {
    throw new Error("Google Tasks APIの高度なサービスが有効ではありません。");
  }
  const dueParts = dueDate.split("-").map(Number);
  const dueUtc = new Date(Date.UTC(dueParts[0], dueParts[1] - 1, dueParts[2])).toISOString();
  return Tasks.Tasks.insert({ title: title, notes: notes, due: dueUtc }, "@default");
}

function findTaskById_(taskId) {
  try {
    const task = Tasks.Tasks.get("@default", taskId);
    return task && !task.deleted ? task : null;
  } catch (error) {
    return null;
  }
}

function findConflicts_(calendar, newStart, newEnd) {
  return calendar.getEvents(newStart, newEnd).filter(function(event) {
    return event.getStartTime().getTime() < newEnd.getTime() &&
      event.getEndTime().getTime() > newStart.getTime();
  }).map(function(event) {
    return {
      title: event.getTitle(),
      startTime: Utilities.formatDate(event.getStartTime(), TIME_ZONE, "HH:mm"),
      endTime: Utilities.formatDate(event.getEndTime(), TIME_ZONE, "HH:mm")
    };
  });
}

function getCalendar_(properties) {
  const calendarId = properties.getProperty("CALENDAR_ID");
  if (!calendarId) throw new Error("CALENDAR_IDが未設定です。登録先カレンダーを指定してください。");
  const calendar = CalendarApp.getCalendarById(calendarId);
  if (!calendar) throw new Error("指定されたカレンダーが見つかりません。");
  return calendar;
}

function makeDateTime_(dateText, timeText) {
  const date = dateText.split("-").map(Number);
  const time = timeText.split(":").map(Number);
  return new Date(date[0], date[1] - 1, date[2], time[0], time[1], 0, 0);
}

function isValidTime_(value) {
  if (typeof value !== "string" || !/^\d{2}:\d{2}$/.test(value)) return false;
  const parts = value.split(":").map(Number);
  return parts[0] >= 0 && parts[0] <= 23 && parts[1] >= 0 && parts[1] <= 59;
}

function isRealDate_(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parts = value.split("-").map(Number);
  const date = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
  return date.getUTCFullYear() === parts[0] && date.getUTCMonth() === parts[1] - 1 && date.getUTCDate() === parts[2];
}

function requestPropertyKey_(value) {
  const digest = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, value, Utilities.Charset.UTF_8);
  return "DENPATHON_ITEM_" + Utilities.base64EncodeWebSafe(digest).replace(/=+$/, "");
}

function batchPropertyKey_(requestId) {
  return "DENPATHON_BATCH_" + requestPropertyKey_(requestId).replace(/^DENPATHON_ITEM_/, "");
}

function summarizeResults_(results, dryRun) {
  const lines = results.map(function(result) {
    if (result.status === "registered") return "予定を登録しました: " + result.title + "（" + result.color + "）";
    if (result.status === "task_registered") return "ToDoを追加しました: " + result.title;
    if (result.status === "would_register") return "予定テスト: " + result.title + "（" + result.color + "）";
    if (result.status === "would_create_task") return "ToDoテスト: " + result.title;
    if (result.status === "duplicate") return "重複をスキップしました: " + result.title;
    if (result.status === "conflict") return "時間が重なるため登録しませんでした: " + result.title;
    if (result.status === "ignored") return "対象外としてスキップしました: " + result.title;
    if (result.status === "needs_confirmation") return "確認が必要です: " + (result.title || "予定") + "（" + result.reason + "）";
    return "登録に失敗しました: " + (result.title || "予定");
  });
  return (dryRun ? "試運転です（カレンダーは変更していません）。\n" : "") + lines.join("\n");
}

function safeString_(value, maxLength) {
  return typeof value === "string" ? value.trim().slice(0, maxLength) : "";
}

function safeErrorMessage_(error) {
  return error && error.message ? String(error.message).slice(0, 300) : "unknown error";
}

function apiResponse_(value) {
  const body = Object.assign({ apiVersion: API_VERSION }, value || {});
  if (body.status) {
    if (typeof body.success !== "boolean") body.success = body.status !== "error";
    if (body.userMessage && !body.message) body.message = body.userMessage;
    if (body.status === "error" && !body.error) body.error = body.userMessage || "処理に失敗しました。";
  }
  return ContentService.createTextOutput(JSON.stringify(body)).setMimeType(ContentService.MimeType.JSON);
}
