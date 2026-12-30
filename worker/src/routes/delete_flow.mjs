import { Hono } from "hono";
import { requireAuth, requireAdmin } from "../auth.mjs";
import { batch, getDb } from "../db.mjs";
import { escapeTelegramHtml, formatTokyoTime } from "../format_utils.mjs";
import { nowISO } from "../item_utils.mjs";
import { listTrashItems, restoreDeletedItem } from "../item_restore.mjs";
import { syncOrderToNotion } from "../notion_sync.mjs";
import { sendTelegramMessage, sendTelegramMessageResult } from "../telegram.mjs";
import {
  deleteTelegramMessage,
  resyncWarehouseItemMvdMatch,
  resyncWarehouseItemsByMvd,
  sendTelegramButtonsMessage,
  syncMatchedWarehouseItemsByMvd,
  syncTelegramButtons,
} from "../tg_sync.mjs";
import { getItem, pendingRequest } from "./items.mjs";

export const deleteFlowRoutes = new Hono();

deleteFlowRoutes.post("/items/:id/request-delete", requireAuth, async (c) => {
  const id = c.req.param("id");
  const item = await getItem(c.env, id);
  if (!item || item.is_deleted === 1) return c.json({ error: "Không tìm thấy sản phẩm" }, 404);
  if (await pendingRequest(c.env, id)) {
    return c.json({ error: "Đã có yêu cầu xóa đang chờ duyệt cho sản phẩm này" }, 409);
  }

  const t = nowISO();
  const insert = {
    sql: "INSERT INTO delete_requests (item_id, requested_by, status, created_at) VALUES (?, ?, 'PENDING', ?)",
    args: [id, c.get("user"), t],
  };
  const select = {
    sql: "SELECT id FROM delete_requests WHERE item_id = ? AND status = 'PENDING' ORDER BY id DESC LIMIT 1",
    args: [id],
  };
  const [insertResult, selectResult] = await batch(c.env, [insert, select]);
  const reqId = insertResult.meta?.last_row_id ?? selectResult.rows[0].id;

  if (c.env.TELEGRAM_BOT_TOKEN && c.env.DELETE_GROUP_CHAT_ID) {
    const user = c.get("user");
    const msg =
      `🗑️ <b>YÊU CẦU XÓA SẢN PHẨM</b>\n\n` +
      `📦 ID: <code>${item.package_id}</code>\n` +
      `🏷️ Tên: <b>${escapeTelegramHtml(item.name)}</b>\n` +
      `🔢 Serial: <code>${item.serial_clean || "-"}</code>\n` +
      `📍 Trạng thái: ${item.status}\n` +
      `👤 Yêu cầu bởi: <b>${escapeTelegramHtml(user)}</b>\n` +
      `⏰ Thời gian: ${formatTokyoTime(t)}`;
    const result = await sendTelegramButtonsMessage(c.env, c.env.DELETE_GROUP_CHAT_ID, msg, [
      { text: "✅ Duyệt xóa", callback_data: `approve_delete:${reqId}` },
      { text: "❌ Từ chối", callback_data: `reject_delete:${reqId}` },
    ]);
    if (result) {
      c.executionCtx.waitUntil(
        batch(c.env, [
          {
            sql: "UPDATE delete_requests SET tg_chat_id = ?, tg_msg_id = ? WHERE id = ?",
            args: [String(result.chat.id), String(result.message_id), reqId],
          },
        ]),
      );
    }
  }
  return c.json({ ok: true });
});

deleteFlowRoutes.post("/items/:id/request-return", requireAuth, requireAdmin, async (c) => {
  const id = c.req.param("id");
  const item = await getItem(c.env, id);
  if (!item || item.is_deleted === 1) return c.json({ error: "Không tìm thấy sản phẩm" }, 404);
  if (await pendingRequest(c.env, id)) {
    return c.json({ error: "Đã có yêu cầu đang chờ duyệt cho sản phẩm này" }, 409);
  }

  const t = nowISO();
  const user = c.get("user");
  const updateStatus = {
    sql: "UPDATE items SET status = 'REQUEST_RETURN', updated_at = ? WHERE id = ?",
    args: [t, id],
  };
  const statusLog = {
    sql: "INSERT INTO status_logs(item_id, from_status, to_status, actor, created_at) VALUES(?,?,?,?,?)",
    args: [id, item.status, "REQUEST_RETURN", user, t],
  };
  const insert = {
    sql: "INSERT INTO delete_requests (item_id, requested_by, status, created_at) VALUES (?, ?, 'PENDING', ?)",
    args: [id, user, t],
  };
  const select = {
    sql: "SELECT id FROM delete_requests WHERE item_id = ? AND status = 'PENDING' ORDER BY id DESC LIMIT 1",
    args: [id],
  };
  const [, , insertResult, selectResult] = await batch(c.env, [updateStatus, statusLog, insert, select]);
  const reqId = insertResult.meta?.last_row_id ?? selectResult.rows[0].id;

  c.executionCtx.waitUntil(syncTelegramButtons(c.env, id));
  c.executionCtx.waitUntil(syncOrderToNotion(c.env, id));

  if (c.env.TELEGRAM_BOT_TOKEN && c.env.RETURN_GROUP_CHAT_ID) {
    const buttons = [
      { text: "✅ Done", callback_data: `return_done:${reqId}` },
      { text: "📍 REQUEST_RETURN", callback_data: "none" },
    ];
    if (item.tg_chat_id && item.tg_msg_id) {
      const cleanChatId = String(item.tg_chat_id).replace("-100", "");
      buttons.push({ text: "🔗 Xem tin gốc", url: `https://t.me/c/${cleanChatId}/${item.tg_msg_id}` });
    }

    const msg =
      `📦 <b>YÊU CẦU RETURN & XÓA</b>\n\n` +
      `📦 ID: <code>${item.package_id}</code>\n` +
      `🏷️ Tên: <b>${escapeTelegramHtml(item.name)}</b>\n` +
      `🔢 Serial: <code>${item.serial_clean || "-"}</code>\n` +
      `📍 Trạng thái: ${item.status} ➔ <b>REQUEST_RETURN</b>\n` +
      `👤 Yêu cầu bởi: <b>${escapeTelegramHtml(user)}</b>` +
      (c.env.TELEGRAM_AARON ? `\n🔔 Tag: <a href="tg://user?id=${c.env.TELEGRAM_AARON}">@AARON</a>` : "") +
      `\n` +
      `⏰ Thời gian: ${formatTokyoTime(t)}`;

    const result = await sendTelegramButtonsMessage(c.env, c.env.RETURN_GROUP_CHAT_ID, msg, buttons);
    const taskChatId = c.env.TASK_GROUP_CHAT_ID || c.env.RETURN_GROUP_CHAT_ID;
    const taskMsg =
      `📝 <b>TASK: KIỂM TRA HÀNG RETURN</b>\n\n` +
      `📦 ID: <code>${item.package_id}</code>\n` +
      `🏷️ Tên: <b>${escapeTelegramHtml(item.name)}</b>\n` +
      `🔢 Serial: <code>${item.serial_clean || "-"}</code>\n` +
      `👤 Người yêu cầu: ${escapeTelegramHtml(user)}` +
      (c.env.TELEGRAM_AARON ? `\n🔔 Tag: <a href="tg://user?id=${c.env.TELEGRAM_AARON}">@AARON</a>` : "");
    const taskResult = await sendTelegramMessageResult(c.env, taskMsg, taskChatId);
    if (result || taskResult) {
      c.executionCtx.waitUntil(
        batch(c.env, [
          {
            sql: "UPDATE delete_requests SET tg_chat_id = ?, tg_msg_id = ?, task_chat_id = ?, task_msg_id = ? WHERE id = ?",
            args: [
              result ? String(result.chat.id) : null,
              result ? String(result.message_id) : null,
              taskResult ? String(taskResult.chat.id) : null,
              taskResult ? String(taskResult.message_id) : null,
              reqId,
            ],
          },
        ]),
      );
    }
  }
  return c.json({ ok: true });
});

deleteFlowRoutes.get("/trash", requireAuth, requireAdmin, async (c) => {
  try {
    const db = getDb(c.env);
    const q = c.req.query("q") || "";
    const limit = Number(c.req.query("limit") || 200);
    const rows = await listTrashItems(db, { q, limit });
    return c.json({ rows });
  } catch (e) {
    console.error("List trash failed:", e);
    return c.json({ error: e.message || "Failed to list trash" }, 500);
  }
});

deleteFlowRoutes.post("/items/:id/restore", requireAuth, requireAdmin, async (c) => {
  const id = c.req.param("id");
  try {
    const db = getDb(c.env);
    const actor = c.get("user") || "admin";
    const result = await restoreDeletedItem(db, id, actor);
    if (!result.ok) return c.json({ error: result.error }, result.httpStatus || 400);

    const item = result.item;
    if (Number(item.is_order || 0) === 1) {
      c.executionCtx.waitUntil(syncOrderToNotion(c.env, item.id));
      if (item.mvd && result.restoredStatus === "ORDERED") {
        c.executionCtx.waitUntil(
          syncMatchedWarehouseItemsByMvd(c.env, item.mvd, item.link || "", {
            orderCategory: item.category || "",
            orderStatus: result.restoredStatus,
          }),
        );
      }
    } else if (item.mvd) {
      c.executionCtx.waitUntil(resyncWarehouseItemMvdMatch(c.env, item.id, actor));
    }
    if (item.tg_chat_id && item.tg_msg_id) {
      c.executionCtx.waitUntil(syncTelegramButtons(c.env, item.id));
    }
    return c.json({ ok: true, id: item.id, status: result.restoredStatus, is_order: Number(item.is_order || 0) });
  } catch (e) {
    console.error("Restore item failed:", e);
    return c.json({ error: e.message || "Restore failed" }, 500);
  }
});

deleteFlowRoutes.post("/items/:id/delete", requireAuth, requireAdmin, async (c) => {
  const id = c.req.param("id");
  const { rows } = await getDb(c.env).execute({
    sql: "SELECT id, package_id, name, status, mvd, is_order, tg_chat_id, tg_msg_id, post_task_msg_id FROM items WHERE id=?",
    args: [id],
  });
  const item = rows[0];
  if (!item) return c.json({ error: "Not found" }, 404);

  const t = nowISO();
  await getDb(c.env).batch([
    {
      sql: `UPDATE items SET is_deleted=1, status='DELETED', deleted_at=?, deleted_by=?, updated_at=? WHERE id=?`,
      args: [t, c.get("user"), t, id],
    },
    {
      sql: "INSERT INTO status_logs(item_id, from_status, to_status, actor, created_at) VALUES(?, ?, 'DELETED', ?, ?)",
      args: [id, item.status || "CREATED", c.get("user") || "admin", t],
    },
  ]);
  c.executionCtx.waitUntil(syncOrderToNotion(c.env, id));
  if (Number(item.is_order || 0) === 1 && item.mvd) {
    c.executionCtx.waitUntil(resyncWarehouseItemsByMvd(c.env, item.mvd));
  }

  const msg =
    `🔔 <b>HỆ THỐNG: ĐÃ XÓA SẢN PHẨM (TỪ WEB)</b>\n\n` +
    `📦 ID: <code>${item.package_id}</code>\n` +
    `🏷️ Tên: <b>${escapeTelegramHtml(item.name)}</b>\n` +
    `👤 Người xóa: <b>${escapeTelegramHtml(c.get("user"))}</b>\n` +
    `⏰ Thời gian: ${formatTokyoTime(t)}`;
  c.executionCtx.waitUntil(sendTelegramMessage(c.env, msg, c.env.NOTIFICATION_GROUP_CHAT_ID));

  if (c.env.TELEGRAM_BOT_TOKEN) {
    if (item.tg_chat_id && item.tg_msg_id) {
      c.executionCtx.waitUntil(deleteTelegramMessage(c.env, item.tg_chat_id, item.tg_msg_id));
    }
    if (item.post_task_msg_id) {
      const taskChatId = c.env.TASK_GROUP_CHAT_ID || c.env.RETURN_GROUP_CHAT_ID;
      if (taskChatId) c.executionCtx.waitUntil(deleteTelegramMessage(c.env, taskChatId, item.post_task_msg_id));
    }
  }
  return c.json({ ok: true });
});
