import { Hono } from "hono";
import { getDb } from "../db.mjs";
import { extractItemIdFromInput } from "../watcher_test_filter_core.mjs";

const WAIT_STEP_MS = 400;
const MAX_WAIT_MS = 10000;

export const watcherTestFilterRoutes = new Hono();

watcherTestFilterRoutes.post("/watcher/test-filter", async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const itemId = extractItemIdFromInput(body.url || body.itemId || "");
  if (!itemId) return c.json({ error: "Link hoặc mã sản phẩm Mercari không hợp lệ (cần m...)" }, 400);

  const db = getDb(c.env);
  const reqId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const reqKey = `test_filter_req:${reqId}`;
  const resKey = `test_filter_res:${reqId}`;
  const watchId = Number(body.watchId || 0);

  await db.execute({
    sql: `INSERT INTO mercari_status (key, value_json, updated_at) VALUES (?, ?, ?)
          ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
    args: [reqKey, JSON.stringify({ itemId, watchId }), new Date().toISOString()],
  });

  const deadline = Date.now() + MAX_WAIT_MS;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, WAIT_STEP_MS));
    const { rows } = await db.execute({
      sql: "SELECT value_json FROM mercari_status WHERE key = ?",
      args: [resKey],
    });
    if (!rows.length) continue;
    await db.execute({ sql: "DELETE FROM mercari_status WHERE key = ?", args: [resKey] }).catch(() => {});
    const parsed = JSON.parse(String(rows[0].value_json));
    if (parsed.ok === false) return c.json({ error: parsed.error || "Lỗi Mercari API" }, 502);
    const [alertRs, seenRs] = await Promise.all([
      db.execute({
        sql: "SELECT watch_id, price, created_unix, sent_at, mode FROM mercari_alerts WHERE item_id = ? ORDER BY id DESC LIMIT 1",
        args: [itemId],
      }),
      db.execute({
        sql: "SELECT watch_id, price, created_unix, first_seen_at FROM mercari_seen_items WHERE item_id = ? LIMIT 1",
        args: [itemId],
      }),
    ]);
    const alertRow = alertRs.rows[0] || null;
    const seenRow = seenRs.rows[0] || null;
    const alertMode = alertRow ? String(alertRow.mode || "") : null;
    const isFiltered = Boolean(alertMode && (alertMode === "filtered" || alertMode.startsWith("filtered:")));
    const sentToTelegram = Boolean(alertMode && !isFiltered && alertMode !== "failed");
    parsed.history = {
      seen: Boolean(seenRow),
      watchId: seenRow ? Number(seenRow.watch_id) : alertRow ? Number(alertRow.watch_id) : null,
      firstSeenAt: seenRow ? String(seenRow.first_seen_at || "") : null,
      firstSeenPrice: seenRow ? String(seenRow.price || "") : null,
      sentToTelegram,
      alertMode: isFiltered ? "filtered" : alertMode,
      filterReason: alertMode && alertMode.startsWith("filtered:") ? alertMode.slice("filtered:".length) : null,
      sentAt: alertRow ? String(alertRow.sent_at || "") : null,
      alertPrice: alertRow ? String(alertRow.price || "") : null,
      createdUnix: Number(parsed.item?.createdUnix || alertRow?.created_unix || seenRow?.created_unix || 0) || null,
      updatedUnix: Number(parsed.item?.updatedUnix || 0) || null,
    };
    return c.json(parsed);
  }

  await db.execute({ sql: "DELETE FROM mercari_status WHERE key = ?", args: [reqKey] }).catch(() => {});
  return c.json({ error: "Lightsail watcher chưa phản hồi trong 10 giây — hãy kiểm tra container đang chạy." }, 504);
});

watcherTestFilterRoutes.post("/watcher/profile-check", async (c) => {
  const db = getDb(c.env);
  const reqId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const reqKey = `profile_check_req:${reqId}`;
  const resKey = `profile_check_res:${reqId}`;

  await db.execute({
    sql: `INSERT INTO mercari_status (key, value_json, updated_at) VALUES (?, ?, ?)
          ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
    args: [reqKey, JSON.stringify({ requestedBy: c.get("user") || "admin" }), new Date().toISOString()],
  });

  const deadline = Date.now() + 25000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, WAIT_STEP_MS));
    const { rows } = await db.execute({
      sql: "SELECT value_json FROM mercari_status WHERE key = ?",
      args: [resKey],
    });
    if (!rows.length) continue;
    await db.execute({ sql: "DELETE FROM mercari_status WHERE key = ?", args: [resKey] }).catch(() => {});
    const parsed = JSON.parse(String(rows[0].value_json));
    if (parsed.ok === false) return c.json({ error: parsed.error || "Lỗi check profile" }, 400);
    return c.json(parsed);
  }

  await db.execute({ sql: "DELETE FROM mercari_status WHERE key = ?", args: [reqKey] }).catch(() => {});
  return c.json({ error: "Đang quét profile mất hơn 25 giây — kết quả sẽ được gửi thẳng về Telegram." }, 504);
});
