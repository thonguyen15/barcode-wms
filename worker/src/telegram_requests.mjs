import { getDb } from "./db.mjs";
import { escapeTelegramHtml as escTg, formatTokyoTime as fmtTimeLocal } from "./format_utils.mjs";
import { getTgActorName, nowISO, resolveAdminId } from "./items_common.mjs";
import { syncOrderToNotion } from "./notion_sync.mjs";
import { answerCallbackQuery, sendTelegramMessage, tgApi } from "./telegram.mjs";
import { syncTelegramButtons } from "./telegram_callbacks.mjs";
import { resyncWarehouseItemsByMvd } from "./tg_sync.mjs";

function runInBackground(ctx, promise) {
  const safe = Promise.resolve(promise).catch((err) => console.error("Background request task error:", err));
  if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(safe);
}

export async function handleRequestReturnTg(env, cb, itemId2, ctx = null, prefetchedItem = null) {
  const userId = String(cb.from.id);
  if (userId !== resolveAdminId(env)) {
    await answerCallbackQuery(env, cb.id, "❌ Chỉ admin mới có quyền yêu cầu Return!", true);
    return;
  }
  const db = getDb(env);
  const [itemData, pendingRs] = await Promise.all([
    prefetchedItem
      ? Promise.resolve(prefetchedItem)
      : db.execute({ sql: "SELECT * FROM items WHERE id = ? AND is_deleted = 0", args: [itemId2] }).then((r) => r.rows[0] || null),
    db.execute({ sql: "SELECT id FROM delete_requests WHERE item_id = ? AND status = 'PENDING'", args: [itemId2] }),
  ]);
  if (!itemData) {
    await answerCallbackQuery(env, cb.id, "❌ Không tìm thấy sản phẩm.", true);
    return;
  }
  if (pendingRs.rows[0]) {
    await answerCallbackQuery(env, cb.id, "⚠️ Đã có yêu cầu đang chờ duyệt!", true);
    return;
  }

  const t = nowISO();
  const requester = getTgActorName(cb.from);
  const batchRes = await db.batch([
    { sql: "UPDATE items SET status = 'REQUEST_RETURN', updated_at = ? WHERE id = ?", args: [t, itemId2] },
    {
      sql: "INSERT INTO status_logs(item_id, from_status, to_status, actor, created_at) VALUES(?,?,?,?,?)",
      args: [itemId2, itemData.status, "REQUEST_RETURN", requester, t],
    },
    { sql: "INSERT INTO delete_requests (item_id, requested_by, status, created_at) VALUES (?, ?, 'PENDING', ?)", args: [itemId2, requester, t] },
  ]);
  const newReqId = Number(batchRes[2]?.lastInsertRowid || 0) || (
    await db.execute({ sql: "SELECT id FROM delete_requests WHERE item_id = ? AND status = 'PENDING' ORDER BY id DESC LIMIT 1", args: [itemId2] })
  ).rows[0].id;

  const returnGroupId = env.RETURN_GROUP_CHAT_ID;
  const taskGroupId = env.TASK_GROUP_CHAT_ID || returnGroupId;
  const tagAaron = env.TELEGRAM_AARON ? `\n🔔 Tag: <a href="tg://user?id=${env.TELEGRAM_AARON}">@AARON</a>` : "";
  const retMsg =
    `📦 <b>YÊU CẦU RETURN & XÓA</b>\n\n` +
    `📦 ID: <code>${itemData.package_id}</code>\n` +
    `🏷️ Tên: <b>${escTg(itemData.name)}</b>\n` +
    `🔢 Serial: <code>${itemData.serial_clean || "-"}</code>\n` +
    `📍 Trạng thái: ${itemData.status} ➔ <b>REQUEST_RETURN</b>\n` +
    `👤 Yêu cầu bởi: <b>${escTg(requester)}</b>${tagAaron}\n` +
    `⏰ Thời gian: ${fmtTimeLocal(t)}`;

  const buttons = [
    { text: "✅ Done", callback_data: `return_done:${newReqId}` },
    { text: `📍 REQUEST_RETURN`, callback_data: "none" },
  ];
  if (itemData.tg_chat_id && itemData.tg_msg_id) {
    const cleanChatId = String(itemData.tg_chat_id).replace("-100", "");
    buttons.push({ text: "🔗 Xem tin gốc", url: `https://t.me/c/${cleanChatId}/${itemData.tg_msg_id}` });
  }

  const taskMsg =
    `📝 <b>TASK: KIỂM TRA HÀNG RETURN</b>\n\n` +
    `📦 ID: <code>${itemData.package_id}</code>\n` +
    `🏷 Tên: <b>${escTg(itemData.name)}</b>\n` +
    `🔢 Serial: <code>${itemData.serial_clean || "-"}</code>\n` +
    `👤 Người yêu cầu: ${escTg(requester)}` +
    (env.TELEGRAM_AARON ? `\n🔔 Tag: <a href="tg://user?id=${env.TELEGRAM_AARON}">@AARON</a>` : "");

  runInBackground(ctx, syncOrderToNotion(env, itemId2));
  const updatedItem = { ...itemData, status: "REQUEST_RETURN", updated_at: t };
  const [tgData, taskData] = await Promise.all([
    tgApi(env, "sendMessage", {
      chat_id: returnGroupId,
      text: retMsg,
      parse_mode: "HTML",
      reply_markup: { inline_keyboard: [buttons] },
    }).catch((err) => {
      console.error("Telegram request return failed:", err);
      return null;
    }),
    tgApi(env, "sendMessage", { chat_id: taskGroupId, text: taskMsg, parse_mode: "HTML" }).catch((err) => {
      console.error("Telegram task return failed:", err);
      return null;
    }),
    syncTelegramButtons(env, itemId2, { prefetchedItem: updatedItem }),
    answerCallbackQuery(env, cb.id, "✅ Đã gửi yêu cầu Return tới admin!", true),
  ]);
  const adminMsgId = tgData?.ok && tgData.result ? String(tgData.result.message_id) : null;
  const taskMsgId = taskData?.ok && taskData.result ? String(taskData.result.message_id) : null;
  runInBackground(
    ctx,
    db.execute({
      sql: "UPDATE delete_requests SET tg_chat_id = ?, tg_msg_id = ?, task_chat_id = ?, task_msg_id = ? WHERE id = ?",
      args: [returnGroupId, adminMsgId, taskGroupId, taskMsgId, newReqId],
    }),
  );
}

export async function handleRequestDeleteTg(env, cb, itemId2, ctx = null, prefetchedItem = null) {
  const db = getDb(env);
  const [itemData, pendingRs] = await Promise.all([
    prefetchedItem
      ? Promise.resolve(prefetchedItem)
      : db.execute({ sql: "SELECT * FROM items WHERE id = ? AND is_deleted = 0", args: [itemId2] }).then((r) => r.rows[0] || null),
    db.execute({ sql: "SELECT id FROM delete_requests WHERE item_id = ? AND status = 'PENDING'", args: [itemId2] }),
  ]);
  if (!itemData) {
    await answerCallbackQuery(env, cb.id, "❌ Không tìm thấy sản phẩm.", true);
    return;
  }
  if (pendingRs.rows[0]) {
    await answerCallbackQuery(env, cb.id, "⚠️ Đã có yêu cầu xóa đang chờ duyệt!", true);
    return;
  }

  const t = nowISO();
  const requester = getTgActorName(cb.from);
  const batchRes = await db.batch([
    {
      sql: "INSERT INTO status_logs(item_id, from_status, to_status, actor, created_at) VALUES(?,?,?,?,?)",
      args: [itemId2, itemData.status, "REQUEST_DELETE", requester, t],
    },
    { sql: "INSERT INTO delete_requests (item_id, requested_by, status, created_at) VALUES (?, ?, 'PENDING', ?)", args: [itemId2, requester, t] },
  ]);
  const newReqId = Number(batchRes[1]?.lastInsertRowid || 0) || (
    await db.execute({ sql: "SELECT id FROM delete_requests WHERE item_id = ? AND status = 'PENDING' ORDER BY id DESC LIMIT 1", args: [itemId2] })
  ).rows[0].id;

  const delMsg =
    `🗑️ <b>YÊU CẦU XÓA SẢN PHẨM</b>\n\n` +
    `📦 ID: <code>${itemData.package_id}</code>\n` +
    `🏷️ Tên: <b>${escTg(itemData.name)}</b>\n` +
    `🔢 Serial: <code>${itemData.serial_clean || "-"}</code>\n` +
    `📍 Trạng thái: ${itemData.status}\n` +
    `👤 Yêu cầu bởi: <b>${escTg(requester)}</b>\n` +
    `⏰ Thời gian: ${fmtTimeLocal(t)}`;

  const [tgData] = await Promise.all([
    tgApi(env, "sendMessage", {
      chat_id: env.DELETE_GROUP_CHAT_ID,
      text: delMsg,
      parse_mode: "HTML",
      reply_markup: {
        inline_keyboard: [
          [
            { text: "✅ Duyệt xóa", callback_data: `approve_delete:${newReqId}` },
            { text: "❌ Từ chối", callback_data: `reject_delete:${newReqId}` },
          ],
        ],
      },
    }).catch((err) => {
      console.error("Telegram delete request from TG button failed:", err);
      return null;
    }),
    answerCallbackQuery(env, cb.id, "✅ Đã gửi yêu cầu xóa tới admin!", true),
  ]);
  if (tgData?.ok && tgData.result) {
    runInBackground(
      ctx,
      db.execute({
        sql: "UPDATE delete_requests SET tg_chat_id = ?, tg_msg_id = ? WHERE id = ?",
        args: [String(tgData.result.chat.id), String(tgData.result.message_id), newReqId],
      }),
    );
  }
}

export async function handleReturnDone(env, cb, reqId, ctx = null) {
  const db = getDb(env);
  const { rows: reqRows } = await db.execute({ sql: "SELECT * FROM delete_requests WHERE id = ?", args: [reqId] });
  const request = reqRows[0];
  if (!request || request.status !== "PENDING") {
    await answerCallbackQuery(env, cb.id, "⚠️ Yêu cầu này đã được xử lý rồi.", true);
    return;
  }
  const { rows: itemRows } = await db.execute({ sql: "SELECT * FROM items WHERE id = ?", args: [request.item_id] });
  const item = itemRows[0];
  if (!item) {
    await answerCallbackQuery(env, cb.id, "❌ Không tìm thấy sản phẩm", true);
    return;
  }

  const t = nowISO();
  const actor = getTgActorName(cb.from);
  await db.batch([
    { sql: "UPDATE items SET status = 'RETURN', updated_at = ? WHERE id = ?", args: [t, item.id] },
    {
      sql: "INSERT INTO status_logs(item_id, from_status, to_status, actor, created_at) VALUES(?,?,?,?,?)",
      args: [item.id, item.status, "RETURN", actor, t],
    },
    { sql: "UPDATE delete_requests SET status = 'DONE', resolved_at = ? WHERE id = ?", args: [t, reqId] },
  ]);

  runInBackground(ctx, syncOrderToNotion(env, item.id));
  const safeBase = escTg(String(cb.message.text || "").replace("YÊU CẦU RETURN & XÓA", "✅ ĐÃ HOÀN TẤT RETURN"));
  const newText = `${safeBase}\n\n✅ Đã xử lý bởi: <b>${escTg(cb.from.first_name)}</b>`;
  const updatedItem = { ...item, status: "RETURN", updated_at: t };
  await Promise.all([
    request.task_chat_id && request.task_msg_id
      ? tgApi(env, "deleteMessage", { chat_id: request.task_chat_id, message_id: request.task_msg_id }).catch((e) =>
          console.error("Xóa task message thất bại:", e),
        )
      : Promise.resolve(),
    tgApi(env, "editMessageText", {
      chat_id: cb.message.chat.id,
      message_id: cb.message.message_id,
      text: newText,
      parse_mode: "HTML",
      reply_markup: { inline_keyboard: [[{ text: "📍 RETURN", callback_data: "none" }]] },
    }),
    syncTelegramButtons(env, item.id, { prefetchedItem: updatedItem }),
    answerCallbackQuery(env, cb.id, "✅ Đã xác nhận hoàn tất Return!"),
  ]);
}

export async function handleApproveDelete(env, cb, reqId, ctx = null) {
  const db = getDb(env);
  const { rows: reqRows } = await db.execute({
    sql: "SELECT dr.*, i.package_id, i.name, i.mvd, i.is_order, i.tg_chat_id as item_tg_chat, i.tg_msg_id as item_tg_msg FROM delete_requests dr JOIN items i ON dr.item_id = i.id WHERE dr.id = ?",
    args: [reqId],
  });
  const reqData = reqRows[0];
  if (!reqData || reqData.status !== "PENDING") {
    await answerCallbackQuery(env, cb.id, "⚠️ Yêu cầu này đã được xử lý rồi.", true);
    return;
  }

  const t = nowISO();
  const actor = getTgActorName(cb.from);
  await db.batch([
    {
      sql: "UPDATE items SET is_deleted=1, status='DELETED', deleted_at=?, deleted_by=?, updated_at=? WHERE id=?",
      args: [t, actor, t, reqData.item_id],
    },
    {
      sql: "INSERT INTO status_logs(item_id, from_status, to_status, actor, created_at) VALUES(?,?,?,?,?)",
      args: [reqData.item_id, "PENDING_DELETE", "DELETED", actor, t],
    },
    { sql: "UPDATE delete_requests SET status='APPROVED', resolved_at=? WHERE id=?", args: [t, reqId] },
  ]);
  runInBackground(ctx, syncOrderToNotion(env, reqData.item_id));
  if (Number(reqData.is_order || 0) === 1 && reqData.mvd) {
    runInBackground(ctx, resyncWarehouseItemsByMvd(env, reqData.mvd));
  }

  const notifyMsg =
    `🔔 <b>HỆ THỐNG: ĐÃ XÓA SẢN PHẨM</b>\n\n` +
    `📦 ID: <code>${reqData.package_id}</code>\n` +
    `🏷 Tên: <b>${escTg(reqData.name)}</b>\n` +
    `👤 Duyệt bởi: <b>${escTg(actor)}</b>\n` +
    `⏰ Thời gian: ${fmtTimeLocal(t)}`;
  await Promise.all([
    sendTelegramMessage(env, notifyMsg, env.NOTIFICATION_GROUP_CHAT_ID || env.TELEGRAM_CHAT_ID),
    reqData.item_tg_chat && reqData.item_tg_msg
      ? tgApi(env, "deleteMessage", { chat_id: reqData.item_tg_chat, message_id: Number(reqData.item_tg_msg) }).catch((err) =>
          console.error("Delete item TG msg failed:", err),
        )
      : Promise.resolve(),
    reqData.tg_chat_id && reqData.tg_msg_id
      ? tgApi(env, "deleteMessage", { chat_id: reqData.tg_chat_id, message_id: Number(reqData.tg_msg_id) }).catch((err) =>
          console.error("Delete request TG msg failed:", err),
        )
      : Promise.resolve(),
    answerCallbackQuery(env, cb.id, `✅ Đã duyệt xóa: ${reqData.package_id}`, true),
  ]);
}

export async function handleRejectDelete(env, cb, reqId, ctx = null) {
  const db = getDb(env);
  const { rows: reqRows } = await db.execute({ sql: "SELECT * FROM delete_requests WHERE id = ?", args: [reqId] });
  const reqData = reqRows[0];
  if (!reqData || reqData.status !== "PENDING") {
    await answerCallbackQuery(env, cb.id, "⚠️ Yêu cầu này đã được xử lý rồi.", true);
    return;
  }

  const t = nowISO();
  const actor = getTgActorName(cb.from);
  await db.batch([
    {
      sql: "INSERT INTO status_logs(item_id, from_status, to_status, actor, created_at) VALUES(?,?,?,?,?)",
      args: [reqData.item_id, "REQUEST_DELETE", "CREATED", actor, t],
    },
    { sql: "UPDATE delete_requests SET status='REJECTED', resolved_at=? WHERE id=?", args: [t, reqId] },
  ]);

  await Promise.all([
    reqData.tg_chat_id && reqData.tg_msg_id
      ? tgApi(env, "deleteMessage", { chat_id: reqData.tg_chat_id, message_id: Number(reqData.tg_msg_id) }).catch((err) =>
          console.error("Delete reject TG msg failed:", err),
        )
      : Promise.resolve(),
    answerCallbackQuery(env, cb.id, "❌ Đã từ chối yêu cầu xóa.", false),
  ]);
}

