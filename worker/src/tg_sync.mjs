import { escapeTelegramHtml } from "./format_utils.mjs";
import { getDb } from "./db.mjs";
import { buildGetListingButton, loadTitleShortenRules } from "./listing_template.mjs";
import {
  extractTrackingCode,
  findMatchedOrderByMvd,
  isCategoryCompatible,
  isMvdMatch,
  normalizeProductLink,
} from "./order_utils.mjs";
import { tgFetch } from "./telegram.mjs";

const STATUS_DOT = {
  SHIPPED: "🟢",
  RETURN: "⚫",
  RETURNED: "⚫",
  CREATED: "🟡",
  WAIT: "⏳",
  CHECKED: "✅",
  SOLD: "🔵",
  REQUEST_RETURN: "🟠",
};

/** Build a Telegram inline copy_text button for 1-tap serial copy, or null when empty. */
export function buildCopySerialButton(serial) {
  const sn = String(serial || "").trim();
  if (!sn || sn.length > 256) return null;
  return { text: `🔢 ${sn}`, copy_text: { text: sn } };
}

/** Format Telegram item caption with tap-to-copy JSON (no blue MVD phone link) and separate tap-to-copy serial. */
export function formatItemTelegramCaption(captionData, detailUrl = "", linkLabel = "Xem chi tiết trên Web") {
  const serial = String(captionData?.serial || "").trim();
  const suffixParts = [];
  if (serial) suffixParts.push(`🔢 <code>${escapeTelegramHtml(serial)}</code>`);
  if (detailUrl) suffixParts.push(`🔗 <a href="${escapeTelegramHtml(detailUrl)}">${escapeTelegramHtml(linkLabel)}</a>`);
  const suffix = suffixParts.length ? `\n\n${suffixParts.join("\n")}` : "";

  const data = {
    mvd: String(captionData?.mvd || ""),
    name: String(captionData?.name || ""),
    serial,
    condition: String(captionData?.condition || ""),
    battery: String(captionData?.battery || ""),
    coverage: String(captionData?.coverage || ""),
    note: String(captionData?.note || ""),
  };
  const render = () => `<code>${escapeTelegramHtml(JSON.stringify(data))}</code>${suffix}`;
  const trimFields = ["note", "condition", "coverage", "name"];
  let caption = render();
  for (const field of trimFields) {
    for (let i = 0; i < 40 && caption.length > 1024 && data[field].length > 0; i++) {
      const over = caption.length - 1024;
      const nextLen = Math.max(0, data[field].length - over - 8);
      data[field] = nextLen > 3 ? `${data[field].slice(0, nextLen - 3)}...` : "";
      caption = render();
    }
    if (caption.length <= 1024) break;
  }
  return caption;
}

/** Re-render the Telegram photo caption and inline buttons of an item; never throws. */
export async function syncTelegramButtons(env, itemId, { prefetchedItem = null, titleRules = null } = {}) {
  if (!env?.TELEGRAM_BOT_TOKEN) return false;
  try {
    const db = getDb(env);
    let item = prefetchedItem;
    if (!item) {
      const { rows } = await db.execute({
        sql: "SELECT * FROM items WHERE id = ?",
        args: [itemId],
      });
      item = rows[0];
    }
    if (!item || !item.tg_chat_id || !item.tg_msg_id) return false;

    const mvdCode = extractTrackingCode(item.mvd || "");
    const captionData = {
      mvd: mvdCode,
      name: item.name || "",
      serial: item.serial_clean || "",
      condition: item.condition || "",
      battery: item.battery || "",
      coverage: item.coverage || "",
      note: item.note || "",
    };
    let prodLink = normalizeProductLink(item.link || "");
    const [matchedOrder, resolvedRules] = await Promise.all([
      !prodLink && item.mvd ? findMatchedOrderByMvd(db, item.mvd, { category: item.category }) : Promise.resolve(null),
      titleRules ? Promise.resolve(titleRules) : loadTitleShortenRules(env),
    ]);
    if (matchedOrder?.link) prodLink = matchedOrder.link;
    const detailUrl =
      prodLink && /^https?:\/\//i.test(prodLink)
        ? prodLink
        : env.APP_URL
          ? `${env.APP_URL}/item.html?id=${item.id}`
          : "";
    const caption = formatItemTelegramCaption(captionData, detailUrl, "Xem chi tiết trên Web");

    const serialCopyBtn = buildCopySerialButton(item.serial_clean);
    const replyMarkup = {
      inline_keyboard: [
        [
          { text: `${STATUS_DOT[item.status] || "⬜"} ${item.status}`, callback_data: "none" },
          { text: "↩️", callback_data: `request_return_tg:${item.id}` },
          buildGetListingButton(item, resolvedRules),
        ],
        [
          { text: item.is_posted ? "🟢 Posted" : "🔴 Post", callback_data: `posted:${item.id}` },
          { text: "🗑️", callback_data: `request_delete_tg:${item.id}` },
          { text: item.status === "CHECKED" ? "🟢 Log" : "🔴 Log", callback_data: `meru:${item.id}` },
        ],
        ...(serialCopyBtn ? [[serialCopyBtn]] : []),
      ],
    };

    const res = await tgFetch(env, `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/editMessageCaption`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: item.tg_chat_id,
        message_id: Number(item.tg_msg_id),
        caption,
        parse_mode: "HTML",
        reply_markup: replyMarkup,
      }),
    });
    if (res?.ok) return { ok: true };
    const errData = await res?.json?.().catch(() => ({}));
    const desc = String(errData?.description || "");
    if (desc.toLowerCase().includes("message is not modified")) return { ok: true, unchanged: true };
    if (res?.status === 429) {
      return { ok: false, retryAfter: Math.max(1, Number(errData?.parameters?.retry_after || 5)) };
    }
    return { ok: false, error: desc || `HTTP ${res?.status || 0}` };
  } catch (err) {
    console.error("syncTelegramButtons error:", err);
    return { ok: false, error: err.message };
  }
}

/** Send a document built from an in-memory string; throws on Telegram rejection. */
export async function sendTelegramDocument(env, filename, content, caption, targetChatId = null) {
  const chatId = targetChatId || env.TELEGRAM_CHAT_ID;
  if (!env.TELEGRAM_BOT_TOKEN || !chatId) return;
  const form = new FormData();
  form.append("chat_id", chatId);
  form.append("caption", caption);
  form.append("document", new Blob([content], { type: "text/csv" }), filename);
  const res = await tgFetch(env, `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendDocument`, {
    method: "POST",
    body: form,
  });
  if (!res.ok) {
    const errBody = await res.text();
    throw new Error(`Telegram rejected (Status ${res.status}): ${errBody}`);
  }
}

/** Send an inline-button message and return the Telegram API result, or null on failure. */
export async function sendTelegramButtonsMessage(env, chatId, text, buttons) {
  try {
    const res = await tgFetch(env, `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text, parse_mode: "HTML", reply_markup: { inline_keyboard: [buttons] } }),
    });
    const data = await res.json();
    return data.ok && data.result ? data.result : null;
  } catch (err) {
    console.error("Request notify error:", err);
    return null;
  }
}

/** Delete a Telegram message; never throws. */
export async function deleteTelegramMessage(env, chatId, messageId) {
  try {
    await tgFetch(env, `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/deleteMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, message_id: Number(messageId) }),
    });
  } catch (err) {
    console.error("Delete TG message error:", err.message);
  }
}

/** Update compatible unmerged warehouse items matching a newly logged OPEN MVD to WAIT and refresh Telegram cards. */
export async function syncMatchedWarehouseItemsByMvd(
  env,
  mvd,
  orderLink = "",
  { orderCategory = "", orderStatus = "ORDERED" } = {},
) {
  const cleanMvd = String(mvd || "").trim();
  if (!cleanMvd) return 0;
  if (orderStatus && orderStatus !== "ORDERED") {
    return resyncWarehouseItemsByMvd(env, cleanMvd);
  }
  try {
    const db = getDb(env);
    const { rows } = await db.execute(
      "SELECT id, mvd, status, link, category, tg_chat_id, tg_msg_id FROM items WHERE is_order = 0 AND is_deleted = 0 AND status IN ('CREATED', 'WAIT', 'CHECKED') AND mvd IS NOT NULL AND TRIM(mvd) != '' ORDER BY id DESC LIMIT 300",
    );
    const matched = rows.filter(
      (r) => isMvdMatch(r.mvd, cleanMvd) && isCategoryCompatible(r.category, orderCategory),
    );
    if (!matched.length) return 0;
    const normLink = normalizeProductLink(orderLink || "");
    let updated = 0;
    for (const item of matched) {
      const nextStatus = item.status === "CREATED" ? "WAIT" : item.status;
      const nextLink = normLink || String(item.link || "").trim();
      const changed = nextStatus !== item.status || (nextLink && nextLink !== String(item.link || "").trim());
      if (!changed) continue;
      await db.execute({
        sql: "UPDATE items SET status = ?, link = CASE WHEN ? != '' THEN ? ELSE link END WHERE id = ?",
        args: [nextStatus, nextLink, nextLink, item.id],
      });
      if (item.tg_chat_id && item.tg_msg_id) {
        await syncTelegramButtons(env, item.id);
      }
      updated += 1;
    }
    return updated;
  } catch (err) {
    console.error("syncMatchedWarehouseItemsByMvd error:", err);
    return 0;
  }
}

/** Re-evaluate MVD order match for one unmerged warehouse item, updating link and WAIT/CREATED status. */
export async function resyncWarehouseItemMvdMatch(env, itemId, actor = "system") {
  try {
    const db = getDb(env);
    const { rows } = await db.execute({
      sql: "SELECT id, mvd, status, link, category, is_order FROM items WHERE id = ? AND is_deleted = 0",
      args: [itemId],
    });
    const item = rows[0];
    if (!item || Number(item.is_order || 0) !== 0) return false;
    const matched = await findMatchedOrderByMvd(db, item.mvd || "", { category: item.category });
    const curStatus = String(item.status || "CREATED").toUpperCase();
    const curLink = String(item.link || "").trim();
    const nextLink = matched.matched ? String(matched.link || "").trim() : "";
    const nextStatus = matched.matched
      ? curStatus === "CREATED"
        ? "WAIT"
        : curStatus
      : curStatus === "WAIT"
        ? "CREATED"
        : curStatus;
    if (nextStatus === curStatus && nextLink === curLink) return false;
    const t = new Date().toISOString();
    const stmts = [
      {
        sql: "UPDATE items SET status = ?, link = ?, updated_at = ? WHERE id = ?",
        args: [nextStatus, nextLink, t, item.id],
      },
    ];
    if (nextStatus !== curStatus) {
      stmts.push({
        sql: "INSERT INTO status_logs(item_id, from_status, to_status, actor, created_at) VALUES(?,?,?,?,?)",
        args: [item.id, curStatus, nextStatus, actor, t],
      });
    }
    await db.batch(stmts);
    return true;
  } catch (err) {
    console.error("resyncWarehouseItemMvdMatch error:", err);
    return false;
  }
}

/** Re-evaluate unmerged warehouse items matching a removed or replaced order MVD and refresh their Telegram cards. */
export async function resyncWarehouseItemsByMvd(env, mvd) {
  const cleanMvd = String(mvd || "").trim();
  if (!cleanMvd) return 0;
  try {
    const db = getDb(env);
    const { rows } = await db.execute(
      "SELECT id, mvd, tg_chat_id, tg_msg_id FROM items WHERE is_order = 0 AND is_deleted = 0 AND status IN ('CREATED', 'WAIT', 'CHECKED') AND mvd IS NOT NULL AND TRIM(mvd) != '' ORDER BY id DESC LIMIT 300",
    );
    const matched = rows.filter((r) => isMvdMatch(r.mvd, cleanMvd));
    let updated = 0;
    for (const item of matched) {
      const changed = await resyncWarehouseItemMvdMatch(env, item.id, "order_mvd_sync");
      if (!changed) continue;
      if (item.tg_chat_id && item.tg_msg_id) {
        await syncTelegramButtons(env, item.id);
      }
      updated += 1;
    }
    return updated;
  } catch (err) {
    console.error("resyncWarehouseItemsByMvd error:", err);
    return 0;
  }
}

/** Refresh Telegram captions and GET buttons in rate-limit-safe batches without skipping 429 items. */
export async function syncAllTelegramCardsBatch(env, { offset = 0, limit = 5, scope = "all" } = {}) {
  const db = getDb(env);
  const activeFilter =
    scope === "active" ? " AND status IN ('CREATED', 'WAIT', 'CHECKED', 'ORDERED', 'REQUEST_RETURN')" : "";
  const { rows } = await db.execute(
    `SELECT * FROM items WHERE is_deleted = 0${activeFilter} AND tg_chat_id IS NOT NULL AND TRIM(tg_chat_id) != '' AND tg_msg_id IS NOT NULL AND TRIM(tg_msg_id) != '' ORDER BY id DESC`,
  );
  const batchRows = rows.slice(offset, offset + limit);
  const titleRules = await loadTitleShortenRules(env, { force: offset === 0 });
  let updated = 0;
  let consumed = 0;
  let retryAfter = 0;
  for (let i = 0; i < batchRows.length; i++) {
    const item = batchRows[i];
    const res = await syncTelegramButtons(env, item.id, { prefetchedItem: item, titleRules });
    if (res?.retryAfter) {
      retryAfter = res.retryAfter;
      break;
    }
    consumed += 1;
    if (res?.ok) updated += 1;
    if (i + 1 < batchRows.length) {
      await new Promise((r) => setTimeout(r, 1100));
    }
  }
  const nextOffset = offset + consumed;
  return {
    total: rows.length,
    processed: nextOffset,
    updated,
    retry_after: retryAfter,
    next_offset: nextOffset,
    has_more: nextOffset < rows.length,
  };
}
