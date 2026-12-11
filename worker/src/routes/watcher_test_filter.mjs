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
    return c.json(parsed);
  }

  await db.execute({ sql: "DELETE FROM mercari_status WHERE key = ?", args: [reqKey] }).catch(() => {});
  return c.json({ error: "Lightsail watcher chưa phản hồi trong 10 giây — hãy kiểm tra container đang chạy." }, 504);
});
