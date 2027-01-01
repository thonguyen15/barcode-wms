export function createTelegram(token, { fetchImpl = fetch } = {}) {
  async function apiCall(method, payload) {
    const url = `https://api.telegram.org/bot${token}/${method}`;
    const res = await fetchImpl(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout((payload.timeout || 0) * 1000 + 15000),
    });
    const text = await res.text();
    let body = null;
    try {
      body = JSON.parse(text);
    } catch {
      body = { ok: false, description: text.slice(0, 200) };
    }
    return { status: res.status, ...body };
  }

  async function getUpdates(offset, timeoutSec = 30) {
    return apiCall("getUpdates", {
      offset,
      timeout: timeoutSec,
      allowed_updates: ["message", "callback_query"],
    });
  }

  async function sendMessage(payload) {
    return apiCall("sendMessage", payload);
  }

  async function sendPhoto(payload) {
    if (payload?.photo && payload.photo.bytes instanceof Uint8Array) {
      const form = new FormData();
      form.append("chat_id", String(payload.chat_id));
      const blob = new Blob([payload.photo.bytes], { type: payload.photo.contentType || "image/jpeg" });
      form.append("photo", blob, payload.photo.filename || "item.jpg");
      if (payload.caption) form.append("caption", String(payload.caption));
      if (payload.parse_mode) form.append("parse_mode", String(payload.parse_mode));
      if (payload.reply_markup) form.append("reply_markup", JSON.stringify(payload.reply_markup));
      const res = await fetchImpl(`https://api.telegram.org/bot${token}/sendPhoto`, {
        method: "POST",
        body: form,
        signal: AbortSignal.timeout(15000),
      });
      const text = await res.text();
      let body = null;
      try {
        body = JSON.parse(text);
      } catch {
        body = { ok: false, description: text.slice(0, 200) };
      }
      return { status: res.status, ...body };
    }
    return apiCall("sendPhoto", payload);
  }

  async function answerCallbackQuery(payload) {
    return apiCall("answerCallbackQuery", payload);
  }

  async function editMessageCaption(payload) {
    return apiCall("editMessageCaption", payload);
  }

  async function editMessageText(payload) {
    return apiCall("editMessageText", payload);
  }

  return {
    getUpdates,
    sendMessage,
    sendPhoto,
    answerCallbackQuery,
    editMessageCaption,
    editMessageText,
  };
}

/** Prefetch a thumbnail image into memory for direct multipart upload to Telegram. */
export async function prefetchPhoto(url, { fetchImpl = fetch, timeoutMs = 300 } = {}) {
  const target = String(url || "").trim();
  if (!/^https?:\/\//i.test(target)) return null;
  try {
    const res = await fetchImpl(target, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return null;
    const contentType = String(res.headers?.get?.("content-type") || "image/jpeg").split(";")[0].trim();
    if (!contentType.startsWith("image/")) return null;
    const buf = await res.arrayBuffer();
    if (!buf || buf.byteLength === 0 || buf.byteLength > 2_000_000) return null;
    const ext = contentType === "image/png" ? "png" : contentType === "image/webp" ? "webp" : "jpg";
    return { bytes: new Uint8Array(buf), contentType, filename: `item.${ext}` };
  } catch {
    return null;
  }
}

/** Safely truncate a Telegram HTML caption without splitting entities or leaving unclosed tags. */
export function clipHtmlCaption(html, maxLen = 1024) {
  const src = String(html || "");
  if (src.length <= maxLen) return src;
  let cut = maxLen - 1;
  while (cut > 0) {
    let part = src.slice(0, cut).replace(/<[^>]*$/, "").replace(/&[A-Za-z0-9#]*$/, "");
    const stack = [];
    for (const m of part.matchAll(/<\/?([a-zA-Z0-9]+)(?:\s[^>]*)?>/g)) {
      const tag = m[1].toLowerCase();
      if (m[0].startsWith("</")) {
        const idx = stack.lastIndexOf(tag);
        if (idx !== -1) stack.splice(idx, 1);
      } else if (!m[0].endsWith("/>")) {
        stack.push(tag);
      }
    }
    const closing = stack.reverse().map((t) => `</${t}>`).join("");
    const candidate = `${part}…${closing}`;
    if (candidate.length <= maxLen) return candidate;
    cut -= Math.max(8, candidate.length - maxLen);
  }
  return src.slice(0, maxLen).replace(/[<>&]/g, "");
}

export async function sendAlertMessage(telegram, { text, keyboard, photoUrl, photoBuffer, plain = false, chatId }) {
  if (!telegram) return { ok: false, mode: "failed", description: "telegram client is not configured" };
  if (!chatId) return { ok: false, mode: "failed", description: "alert_chat_id is not set" };
  const parseMode = plain ? undefined : "HTML";
  const safeCaption = plain ? String(text || "").slice(0, 1024) : clipHtmlCaption(text, 1024);
  const base = {
    chat_id: chatId,
    text,
    parse_mode: parseMode,
    link_preview_options: { is_disabled: true },
  };
  const markup = keyboard ? { reply_markup: { inline_keyboard: keyboard } } : {};
  if (photoBuffer && photoBuffer.bytes instanceof Uint8Array) {
    const photo = await telegram.sendPhoto({
      chat_id: chatId,
      photo: photoBuffer,
      caption: safeCaption,
      parse_mode: parseMode,
      ...markup,
    });
    if (photo.ok) return { ok: true, mode: "photo", messageId: photo.result?.message_id ?? null };
  }
  if (photoUrl) {
    const photo = await telegram.sendPhoto({
      chat_id: chatId,
      photo: photoUrl,
      caption: safeCaption,
      parse_mode: parseMode,
      ...markup,
    });
    if (photo.ok) return { ok: true, mode: "photo", messageId: photo.result?.message_id ?? null };
  }
  const withKb = await telegram.sendMessage({ ...base, ...markup });
  if (withKb.ok) return { ok: true, mode: keyboard ? "keyboard" : "plain", messageId: withKb.result?.message_id ?? null };
  const fallbackPlain = await telegram.sendMessage(base);
  return fallbackPlain.ok
    ? { ok: true, mode: "plain", messageId: fallbackPlain.result?.message_id ?? null }
    : { ok: false, mode: "failed", description: fallbackPlain.description };
}

/** Update an already-sent alert message with an AI summary caption or text. */
export async function updateAlertMessage(telegram, { chatId, messageId, mode, text, keyboard }) {
  if (!telegram || !chatId || !messageId) return { ok: false };
  const markup = keyboard ? { reply_markup: { inline_keyboard: keyboard } } : {};
  if (mode === "photo" && typeof telegram.editMessageCaption === "function") {
    return telegram.editMessageCaption({
      chat_id: chatId,
      message_id: messageId,
      caption: clipHtmlCaption(text, 1024),
      parse_mode: "HTML",
      ...markup,
    });
  }
  if (typeof telegram.editMessageText === "function") {
    return telegram.editMessageText({
      chat_id: chatId,
      message_id: messageId,
      text,
      parse_mode: "HTML",
      link_preview_options: { is_disabled: true },
      ...markup,
    });
  }
  return { ok: false };
}
