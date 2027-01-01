import { getDb } from "./db.mjs";
import { escapeTelegramHtml as escTg } from "./format_utils.mjs";
import { getTgActorName, nowISO, resolveAdminId } from "./items_common.mjs";
import { formatMercariListingText, loadTitleShortenRules } from "./listing_template.mjs";
import { toggleCheckAndAutoMerge } from "./order_merge.mjs";
import { syncOrderToNotion } from "./notion_sync.mjs";
import { answerCallbackQuery, sendTelegramMessage, sendTelegramMessageResult, tgApi } from "./telegram.mjs";
import {
  handleApproveDelete,
  handleRejectDelete,
  handleRequestDeleteTg,
  handleRequestReturnTg,
  handleReturnDone,
} from "./telegram_requests.mjs";
import { resyncWarehouseItemsByMvd, syncMatchedWarehouseItemsByMvd, syncTelegramButtons } from "./tg_sync.mjs";

export { syncTelegramButtons };

const ITEM_CALLBACK_ACTIONS = new Set([
  "copy_item",
  "get_listing",
  "meru",
  "posted",
  "edit_json_tg",
  "request_return_tg",
  "request_delete_tg",
]);

function runInBackground(ctx, promise) {
  const safe = Promise.resolve(promise).catch((err) => console.error("Background callback task error:", err));
  if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(safe);
}

async function resolveActiveItem(env, itemId) {
  const numId = Number(itemId);
  if (!Number.isFinite(numId)) return { itemId: String(itemId), item: null };
  const db = getDb(env);
  const { rows } = await db.execute({ sql: "SELECT * FROM items WHERE id = ?", args: [numId] });
  if (rows[0] && Number(rows[0].is_deleted) === 0) return { itemId: String(rows[0].id), item: rows[0] };
  const { rows: merged } = await db.execute({
    sql: "SELECT * FROM items WHERE merged_from_id = ? AND is_deleted = 0 LIMIT 1",
    args: [numId],
  });
  return merged[0] ? { itemId: String(merged[0].id), item: merged[0] } : { itemId: String(itemId), item: null };
}

/** Check whether a callback user may run an action under the per-role permission rules. */
function isActionAllowed(env, action, userId) {
  const bongId = String(env.TELEGRAM_BONG || "").trim();
  const aaronId = String(env.TELEGRAM_AARON || "").trim();
  const adminId = resolveAdminId(env);
  const authorizedUserIds = String(env.AUTHORIZED_TELEGRAM_USER_IDS || "")
    .split(",")
    .map((id) => id.trim());
  if (userId === adminId) return true;
  if (bongId && userId === bongId) return action === "posted" || action === "get_listing";
  if (aaronId && userId === aaronId) return action === "request_delete_tg" || action === "return_done";
  if (authorizedUserIds.includes(userId)) return action !== "return_done";
  return false;
}

/** Heal tg_chat_id/tg_msg_id when the clicked photo card differs, skipping text reminder messages. */
async function healPhotoCardReferences(env, cb, item, ctx, { wait = false } = {}) {
  if (!item || !cb?.message?.chat?.id || !cb?.message?.message_id) return item;
  if (!Array.isArray(cb.message.photo) || cb.message.photo.length === 0) return item;
  const currentChatId = String(cb.message.chat.id);
  const currentMsgId = String(cb.message.message_id);
  if (item.post_task_msg_id && String(item.post_task_msg_id) === currentMsgId) return item;
  if (item.tg_chat_id === currentChatId && String(item.tg_msg_id || "") === currentMsgId) return item;
  console.log(
    `[SELF-HEALING] Updating TG references for item ${item.id}: chat_id ${item.tg_chat_id} -> ${currentChatId}, msg_id ${item.tg_msg_id} -> ${currentMsgId}`,
  );
  const updatePromise = getDb(env).execute({
    sql: "UPDATE items SET tg_chat_id = ?, tg_msg_id = ? WHERE id = ?",
    args: [currentChatId, currentMsgId, item.id],
  });
  if (wait) {
    await updatePromise;
  } else {
    runInBackground(ctx, updatePromise);
  }
  return { ...item, tg_chat_id: currentChatId, tg_msg_id: currentMsgId };
}

async function handleCopyItem(env, cb, item) {
  if (!item) {
    await answerCallbackQuery(env, cb.id, "❌ Không tìm thấy sản phẩm", true);
    return;
  }
  const textToCopy =
    `Name: ${item.name || "-"}\n` +
    `Serial: ${item.serial_clean || "-"}\n` +
    `Coverage: ${item.coverage || "-"}\n` +
    `Battery: ${item.battery || "-"}\n` +
    `Condition: ${item.condition || "-"}\n` +
    `Note: ${item.note || "-"}`;
  await Promise.all([
    sendTelegramMessage(env, `📋 <b>Thông tin sản phẩm (Chạm để copy):</b>\n\n<code>${escTg(textToCopy)}</code>`, cb.message.chat.id),
    answerCallbackQuery(env, cb.id, "✅ Đã gửi thông tin copy!"),
  ]);
}

async function handleGetListing(env, cb, item) {
  if (!item) {
    await answerCallbackQuery(env, cb.id, "❌ Không tìm thấy sản phẩm", true);
    return;
  }
  const titleRules = await loadTitleShortenRules(env);
  const listingText = formatMercariListingText(item, titleRules);
  await Promise.all([
    sendTelegramMessage(env, `<code>${escTg(listingText)}</code>`, cb.message.chat.id),
    answerCallbackQuery(env, cb.id, "✅ Đã tạo nội dung đăng bán!"),
  ]);
}

async function handleMeru(env, cb, itemId, ctx) {
  const actor = getTgActorName(cb.from);
  const result = await toggleCheckAndAutoMerge(env, itemId, actor);
  if (!result.ok) {
    await answerCallbackQuery(env, cb.id, `ℹ️ ${result.error || "Không thể cập nhật"}`, result.httpStatus !== 400);
    return;
  }
  runInBackground(ctx, syncOrderToNotion(env, result.notionItemId || result.targetItemId));
  if (result.merged && result.mergedMvd) {
    runInBackground(ctx, resyncWarehouseItemsByMvd(env, result.mergedMvd));
  } else if (result.unmerged && result.unmergedMvd) {
    runInBackground(
      ctx,
      syncMatchedWarehouseItemsByMvd(env, result.unmergedMvd, result.unmergedLink || "", {
        orderCategory: result.unmergedCategory || "",
        orderStatus: "ORDERED",
      }),
    );
  }
  await Promise.all([
    syncTelegramButtons(env, result.targetItemId),
    answerCallbackQuery(env, cb.id, result.message, Boolean(result.alert)),
  ]);
}

async function handlePosted(env, cb, item, ctx) {
  if (!item) {
    await answerCallbackQuery(env, cb.id, "❌ Không tìm thấy sản phẩm", true);
    return;
  }
  if (item.is_posted) {
    await answerCallbackQuery(env, cb.id, "ℹ️ Sản phẩm này đã được đăng bán rồi.", false);
    return;
  }
  const updated_at = nowISO();
  const actor = getTgActorName(cb.from);
  const db = getDb(env);
  const statements = [
    { sql: "UPDATE items SET is_posted = 1, updated_at = ? WHERE id = ?", args: [updated_at, item.id] },
    {
      sql: "INSERT INTO edit_logs(item_id, actor, changes_json, created_at) VALUES(?,?,?,?)",
      args: [item.id, actor, JSON.stringify({ is_posted: 1 }), updated_at],
    },
  ];
  const hasReminder = Boolean(item.post_task_msg_id && item.post_task_chat_id);
  if (hasReminder) {
    statements.push({ sql: "UPDATE items SET post_task_msg_id = NULL, post_task_chat_id = NULL WHERE id = ?", args: [item.id] });
  }
  await db.batch(statements);
  if (hasReminder) {
    runInBackground(
      ctx,
      tgApi(env, "deleteMessage", { chat_id: item.post_task_chat_id, message_id: item.post_task_msg_id }),
    );
  }
  runInBackground(ctx, syncOrderToNotion(env, item.id));
  const updatedItem = { ...item, is_posted: 1, updated_at, post_task_msg_id: null, post_task_chat_id: null };
  await Promise.all([
    syncTelegramButtons(env, item.id, { prefetchedItem: updatedItem }),
    answerCallbackQuery(env, cb.id, "✅ Đã đăng bán thành công!", false),
  ]);
}

async function handleEditJsonTg(env, cb, item) {
  if (!item) {
    await answerCallbackQuery(env, cb.id, "❌ Không tìm thấy sản phẩm", true);
    return;
  }
  const captionData = {
    mvd: item.mvd || "",
    name: item.name || "",
    serial: item.serial_clean || "",
    condition: item.condition || "",
    battery: item.battery || "",
    coverage: item.coverage || "",
    note: item.note || "",
  };
  const textMsg =
    `✏️ <b>Sửa JSON sản phẩm (ID: ${item.id})</b>\n` +
    `Hãy copy đoạn JSON bên dưới, chỉnh sửa các giá trị và thực hiện <b>Reply (Phản hồi)</b> trực tiếp lại tin nhắn này:\n\n` +
    `<code>${escTg(JSON.stringify(captionData))}</code>`;
  await Promise.all([
    sendTelegramMessage(env, textMsg, cb.message.chat.id),
    answerCallbackQuery(env, cb.id, "✅ Đã gửi mẫu JSON. Hãy reply để sửa!"),
  ]);
}

/** Send a temporary message and delete it once the background task window allows. */
export function ephemeralMessage(env, chatId, text, ctx, deleteAfterMs) {
  const task = (async () => {
    const sent = await sendTelegramMessageResult(env, text, chatId);
    if (!sent) return;
    await new Promise((resolve) => setTimeout(resolve, deleteAfterMs));
    await tgApi(env, "deleteMessage", { chat_id: chatId, message_id: sent.message_id }).catch(() => {});
  })();
  ctx.waitUntil(task);
}
async function handleTaskCallback(env, cb, action, taskId) {
  const id = Number(taskId);
  if (!Number.isFinite(id) || id <= 0) {
    await answerCallbackQuery(env, cb.id, "❌ Không tìm thấy nhắc việc", true);
    return;
  }
  const db = getDb(env);
  if (action === "task_done" || action === "task_cancel") {
    const nextStatus = action === "task_done" ? "DONE" : "CANCELLED";
    const label = action === "task_done" ? "✅ Đã hoàn tất nhắc việc!" : "❌ Đã huỷ nhắc việc!";
    await db.execute({ sql: "UPDATE tasks SET status = ? WHERE id = ?", args: [nextStatus, id] });
    await Promise.all([
      cb.message?.chat?.id && cb.message?.message_id
        ? tgApi(env, "editMessageText", {
            chat_id: cb.message.chat.id,
            message_id: cb.message.message_id,
            text: `${escTg(cb.message.text || "")}\n\n<b>${label}</b>`,
            parse_mode: "HTML",
            reply_markup: { inline_keyboard: [] },
          }).catch(() => {})
        : Promise.resolve(),
      answerCallbackQuery(env, cb.id, label),
    ]);
    return;
  }
  const mins = action === "task_snooze60" ? 60 : 15;
  const nextDue = new Date(Date.now() + mins * 60000).toISOString();
  await db.execute({ sql: "UPDATE tasks SET status = 'PENDING', due_at = ? WHERE id = ?", args: [nextDue, id] });
  await answerCallbackQuery(env, cb.id, `⏰ Đã hoãn thêm ${mins} phút!`);
}

/** Dispatch one Telegram callback_query to its action handler. */
export async function handleCallbackQuery(env, cb, ctx = null) {
  const [action, rawItemId] = String(cb.data || "").split(":");
  try {
    const userId = String(cb.from.id);
    if (!isActionAllowed(env, action, userId)) {
      await answerCallbackQuery(env, cb.id, "❌ Bạn không có quyền thực hiện thao tác này!", true);
      return;
    }

    let itemId = rawItemId;
    let prefetchedItem = null;
    if (ITEM_CALLBACK_ACTIONS.has(action) && rawItemId && !isNaN(Number(rawItemId))) {
      const resolved = await resolveActiveItem(env, rawItemId);
      itemId = resolved.itemId;
      prefetchedItem = await healPhotoCardReferences(env, cb, resolved.item, ctx, { wait: action === "meru" });
    }

    if (action === "copy_item") return await handleCopyItem(env, cb, prefetchedItem);
    if (action === "get_listing") return await handleGetListing(env, cb, prefetchedItem);
    if (action === "meru") return await handleMeru(env, cb, itemId, ctx);
    if (action === "posted") return await handlePosted(env, cb, prefetchedItem, ctx);
    if (action === "edit_json_tg") return await handleEditJsonTg(env, cb, prefetchedItem);
    if (action === "request_return_tg") return await handleRequestReturnTg(env, cb, itemId, ctx, prefetchedItem);
    if (action === "request_delete_tg") return await handleRequestDeleteTg(env, cb, itemId, ctx, prefetchedItem);
    if (action === "return_done") return await handleReturnDone(env, cb, itemId, ctx);
    if (action === "approve_delete") return await handleApproveDelete(env, cb, itemId, ctx);
    if (action === "reject_delete") return await handleRejectDelete(env, cb, itemId, ctx);
    if (action === "task_done" || action === "task_cancel" || action === "task_snooze15" || action === "task_snooze60") {
      return await handleTaskCallback(env, cb, action, rawItemId);
    }

    await answerCallbackQuery(env, cb.id);
  } catch (err) {
    console.error("Telegram callback error:", err);
    await answerCallbackQuery(
      env,
      cb.id,
      `❌ Lỗi xử lý: ${String(err?.message || "Vui lòng thử lại").slice(0, 140)}`,
      true,
    ).catch(() => {});
  }
}

