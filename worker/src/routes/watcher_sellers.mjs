import { Hono } from "hono";
import { getDb } from "../db.mjs";
import { normalizeSellerInput } from "../shipment_parsers.mjs";
import { parseMaxPriceTable } from "../../../mercari-watcher/src/max_price_table.mjs";

export { normalizeSellerInput };

async function ensureSellerTables(db) {
  await db.batch([
    {
      sql: `CREATE TABLE IF NOT EXISTS mercari_blocked_sellers (
        seller_id TEXT PRIMARY KEY,
        item_id TEXT,
        blocked_at TEXT NOT NULL,
        blocked_by TEXT
      )`,
      args: [],
    },
    {
      sql: `CREATE TABLE IF NOT EXISTS mercari_vip_sellers (
        seller_id TEXT PRIMARY KEY,
        item_id TEXT,
        added_at TEXT NOT NULL,
        added_by TEXT
      )`,
      args: [],
    },
  ]);
}

export const watcherSellersRoutes = new Hono();

watcherSellersRoutes.get("/watcher/sellers", async (c) => {
  const db = getDb(c.env);
  await ensureSellerTables(db);
  const [blockedRs, vipRs] = await Promise.all([
    db.execute("SELECT seller_id, item_id, blocked_at, blocked_by FROM mercari_blocked_sellers ORDER BY blocked_at DESC"),
    db.execute("SELECT seller_id, item_id, added_at, added_by FROM mercari_vip_sellers ORDER BY added_at DESC"),
  ]);
  return c.json({
    blocked: blockedRs.rows.map((r) => ({
      sellerId: String(r.seller_id),
      itemId: r.item_id ? String(r.item_id) : "",
      at: String(r.blocked_at || ""),
      by: r.blocked_by ? String(r.blocked_by) : "",
    })),
    vip: vipRs.rows.map((r) => ({
      sellerId: String(r.seller_id),
      itemId: r.item_id ? String(r.item_id) : "",
      at: String(r.added_at || ""),
      by: r.added_by ? String(r.added_by) : "",
    })),
  });
});

watcherSellersRoutes.post("/watcher/sellers/blocked", async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const sellerId = normalizeSellerInput(body.sellerId);
  if (!sellerId) return c.json({ error: "Seller ID hoặc link profile không hợp lệ" }, 400);
  const db = getDb(c.env);
  await ensureSellerTables(db);
  const now = new Date().toISOString();
  await db.batch([
    {
      sql: `INSERT INTO mercari_blocked_sellers (seller_id, item_id, blocked_at, blocked_by)
            VALUES (?, NULL, ?, ?)
            ON CONFLICT(seller_id) DO UPDATE SET blocked_at = excluded.blocked_at, blocked_by = excluded.blocked_by`,
      args: [sellerId, now, c.get("user") || "admin"],
    },
    { sql: "DELETE FROM mercari_vip_sellers WHERE seller_id = ?", args: [sellerId] },
  ]);
  return c.json({ ok: true, sellerId });
});

watcherSellersRoutes.delete("/watcher/sellers/blocked/:sellerId", async (c) => {
  const sellerId = String(c.req.param("sellerId") || "").trim();
  const db = getDb(c.env);
  await ensureSellerTables(db);
  await db.execute({ sql: "DELETE FROM mercari_blocked_sellers WHERE seller_id = ?", args: [sellerId] });
  return c.json({ ok: true });
});

watcherSellersRoutes.post("/watcher/sellers/vip", async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const sellerId = normalizeSellerInput(body.sellerId);
  if (!sellerId) return c.json({ error: "Seller ID hoặc link profile không hợp lệ" }, 400);
  const db = getDb(c.env);
  await ensureSellerTables(db);
  const now = new Date().toISOString();
  await db.batch([
    {
      sql: `INSERT INTO mercari_vip_sellers (seller_id, item_id, added_at, added_by)
            VALUES (?, NULL, ?, ?)
            ON CONFLICT(seller_id) DO UPDATE SET added_at = excluded.added_at, added_by = excluded.added_by`,
      args: [sellerId, now, c.get("user") || "admin"],
    },
    { sql: "DELETE FROM mercari_blocked_sellers WHERE seller_id = ?", args: [sellerId] },
  ]);
  return c.json({ ok: true, sellerId });
});

watcherSellersRoutes.delete("/watcher/sellers/vip/:sellerId", async (c) => {
  const sellerId = String(c.req.param("sellerId") || "").trim();
  const db = getDb(c.env);
  await ensureSellerTables(db);
  await db.execute({ sql: "DELETE FROM mercari_vip_sellers WHERE seller_id = ?", args: [sellerId] });
  return c.json({ ok: true });
});

watcherSellersRoutes.get("/watcher/price-table", async (c) => {
  const db = getDb(c.env);
  const { rows } = await db.execute({
    sql: "SELECT value FROM mercari_settings WHERE key = 'max_price_table'",
    args: [],
  });
  return c.json(parseMaxPriceTable(rows[0]?.value || ""));
});

watcherSellersRoutes.put("/watcher/price-table", async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const normalized = parseMaxPriceTable(body);
  const now = new Date().toISOString();
  await getDb(c.env).execute({
    sql: `INSERT INTO mercari_settings (key, value, updated_at, updated_by) VALUES ('max_price_table', ?, ?, ?)
          ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at,
          updated_by = excluded.updated_by`,
    args: [JSON.stringify(normalized), now, c.get("user") || "admin"],
  });
  return c.json(normalized);
});
