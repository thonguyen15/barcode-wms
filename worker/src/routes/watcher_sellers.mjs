import { Hono } from "hono";
import { ensureOnce, getDb } from "../db.mjs";
import { normalizeSellerInput } from "../shipment_parsers.mjs";
import { mercariItemUrl } from "../watcher_utils.mjs";
import { parseMaxPriceTable } from "../../../mercari-watcher/src/max_price_table.mjs";

export { normalizeSellerInput };

async function ensureSellerTables(db) {
  await ensureOnce(db, "seller_tables", () =>
    db.batch([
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
      {
        sql: `CREATE TABLE IF NOT EXISTS mercari_pending_block_sellers (
          seller_id TEXT PRIMARY KEY,
          item_type TEXT NOT NULL,
          item_count INTEGER NOT NULL DEFAULT 3,
          sample_items_json TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'pending',
          detected_at TEXT NOT NULL,
          reviewed_at TEXT,
          reviewed_by TEXT
        )`,
        args: [],
      },
    ]),
  );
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
    {
      sql: "UPDATE mercari_pending_block_sellers SET status = 'approved', reviewed_at = ?, reviewed_by = ? WHERE seller_id = ?",
      args: [now, c.get("user") || "admin", sellerId],
    },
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

function parseGlobalExcludeList(raw) {
  return [...new Set(String(raw || "").split(/[\r\n,]+/).map((s) => s.trim()).filter(Boolean))];
}

function parseSuggestionsList(raw) {
  try {
    const arr = JSON.parse(raw || "[]");
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

async function readReportSettings(db) {
  const { rows } = await db.execute({
    sql: "SELECT key, value FROM mercari_settings WHERE key IN ('reported_keyword_suggestions', 'global_exclude_keywords')",
    args: [],
  });
  const map = Object.fromEntries(rows.map((r) => [String(r.key), String(r.value || "")]));
  return {
    suggestions: parseSuggestionsList(map.reported_keyword_suggestions),
    globalExclude: parseGlobalExcludeList(map.global_exclude_keywords),
  };
}

async function writeSetting(db, key, value, user) {
  await db.execute({
    sql: `INSERT INTO mercari_settings (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?)
          ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at,
          updated_by = excluded.updated_by`,
    args: [key, value, new Date().toISOString(), user || "admin"],
  });
}

watcherSellersRoutes.get("/watcher/reports", async (c) => {
  const db = getDb(c.env);
  return c.json(await readReportSettings(db));
});

watcherSellersRoutes.post("/watcher/reports/approve", async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const id = String(body.id || "").trim();
  const db = getDb(c.env);
  const { suggestions, globalExclude } = await readReportSettings(db);
  const target = suggestions.find((s) => String(s?.id || "") === id);
  const keyword = String(body.keyword || target?.keyword || "").trim();
  if (!keyword) return c.json({ error: "Thiếu từ khóa cần duyệt" }, 400);
  const lower = keyword.toLowerCase();
  const nextExclude = globalExclude.some((k) => k.toLowerCase() === lower)
    ? globalExclude
    : [...globalExclude, keyword];
  const nextSuggestions = suggestions.filter(
    (s) => String(s?.id || "") !== id && String(s?.keyword || "").trim().toLowerCase() !== lower,
  );
  const user = c.get("user") || "admin";
  await Promise.all([
    writeSetting(db, "global_exclude_keywords", nextExclude.join(", "), user),
    writeSetting(db, "reported_keyword_suggestions", JSON.stringify(nextSuggestions), user),
  ]);
  return c.json({ ok: true, suggestions: nextSuggestions, globalExclude: nextExclude });
});

watcherSellersRoutes.post("/watcher/reports/reject", async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const id = String(body.id || "").trim();
  const db = getDb(c.env);
  const { suggestions, globalExclude } = await readReportSettings(db);
  const nextSuggestions = suggestions.filter((s) => String(s?.id || "") !== id);
  await writeSetting(db, "reported_keyword_suggestions", JSON.stringify(nextSuggestions), c.get("user") || "admin");
  return c.json({ ok: true, suggestions: nextSuggestions, globalExclude });
});

watcherSellersRoutes.post("/watcher/reports/global-exclude", async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const added = parseGlobalExcludeList(body.keyword || "");
  if (!added.length) return c.json({ error: "Thiếu từ khóa" }, 400);
  const db = getDb(c.env);
  const { suggestions, globalExclude } = await readReportSettings(db);
  const existingLower = new Set(globalExclude.map((k) => k.toLowerCase()));
  const nextExclude = [...globalExclude];
  for (const kw of added) {
    if (!existingLower.has(kw.toLowerCase())) {
      existingLower.add(kw.toLowerCase());
      nextExclude.push(kw);
    }
  }
  await writeSetting(db, "global_exclude_keywords", nextExclude.join(", "), c.get("user") || "admin");
  return c.json({ ok: true, suggestions, globalExclude: nextExclude });
});

watcherSellersRoutes.delete("/watcher/reports/global-exclude", async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const kw = String(body.keyword || "").trim().toLowerCase();
  if (!kw) return c.json({ error: "Thiếu từ khóa" }, 400);
  const db = getDb(c.env);
  const { suggestions, globalExclude } = await readReportSettings(db);
  const nextExclude = globalExclude.filter((k) => k.toLowerCase() !== kw);
  await writeSetting(db, "global_exclude_keywords", nextExclude.join(", "), c.get("user") || "admin");
  return c.json({ ok: true, suggestions, globalExclude: nextExclude });
});

function parsePendingItems(raw) {
  try {
    const arr = JSON.parse(raw || "[]");
    if (!Array.isArray(arr)) return [];
    return arr.map((it) => ({
      id: String(it?.id || ""),
      name: String(it?.name || ""),
      price: Number(it?.price || 0),
      url: it?.id ? mercariItemUrl(it.id) : "",
    }));
  } catch {
    return [];
  }
}

async function listPendingBlocks(db) {
  const rs = await db.execute(
    "SELECT seller_id, item_type, item_count, sample_items_json, detected_at FROM mercari_pending_block_sellers WHERE status = 'pending' ORDER BY detected_at DESC",
  );
  return rs.rows.map((r) => ({
    sellerId: String(r.seller_id),
    itemType: String(r.item_type || ""),
    itemCount: Number(r.item_count || 0),
    sampleItems: parsePendingItems(r.sample_items_json),
    detectedAt: String(r.detected_at || ""),
  }));
}

watcherSellersRoutes.get("/watcher/sellers/pending-block", async (c) => {
  const db = getDb(c.env);
  await ensureSellerTables(db);
  return c.json({ rows: await listPendingBlocks(db) });
});

watcherSellersRoutes.post("/watcher/sellers/pending-block/approve", async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const sellerId = normalizeSellerInput(body.sellerId);
  if (!sellerId) return c.json({ error: "Seller ID không hợp lệ" }, 400);
  const db = getDb(c.env);
  await ensureSellerTables(db);
  const now = new Date().toISOString();
  const user = c.get("user") || "admin";
  await db.batch([
    {
      sql: `INSERT INTO mercari_blocked_sellers (seller_id, item_id, blocked_at, blocked_by)
            VALUES (?, NULL, ?, ?)
            ON CONFLICT(seller_id) DO UPDATE SET blocked_at = excluded.blocked_at, blocked_by = excluded.blocked_by`,
      args: [sellerId, now, user],
    },
    { sql: "DELETE FROM mercari_vip_sellers WHERE seller_id = ?", args: [sellerId] },
    {
      sql: "UPDATE mercari_pending_block_sellers SET status = 'approved', reviewed_at = ?, reviewed_by = ? WHERE seller_id = ?",
      args: [now, user, sellerId],
    },
  ]);
  return c.json({ ok: true, sellerId, rows: await listPendingBlocks(db) });
});

watcherSellersRoutes.post("/watcher/sellers/pending-block/dismiss", async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const sellerId = normalizeSellerInput(body.sellerId);
  if (!sellerId) return c.json({ error: "Seller ID không hợp lệ" }, 400);
  const db = getDb(c.env);
  await ensureSellerTables(db);
  const now = new Date().toISOString();
  await db.execute({
    sql: "UPDATE mercari_pending_block_sellers SET status = 'dismissed', reviewed_at = ?, reviewed_by = ? WHERE seller_id = ?",
    args: [now, c.get("user") || "admin", sellerId],
  });
  return c.json({ ok: true, sellerId, rows: await listPendingBlocks(db) });
});
