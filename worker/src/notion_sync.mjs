import { ensureOnce, getDb } from "./db.mjs";
import { buildNotionProperties, extractNotionId, findNotionProperty, parseMonthKey } from "./notion_mapper.mjs";
import { extractProductCode, normalizeProductLink } from "./order_utils.mjs";

export { buildNotionProperties, extractNotionId };

const NOTION_API_BASE = "https://api.notion.com/v1";
const NOTION_VERSION = "2022-06-28";
const SCHEMA_CACHE_TTL_MS = 5 * 60 * 1000;
const schemaCache = new Map();
const monthCache = new Map();

/** Ensure notion_page_id column exists on the items table once per isolate. */
export async function ensureNotionColumns(db) {
  await ensureOnce(db, "notion_page_id_col", async () => {
    try {
      await db.execute("ALTER TABLE items ADD COLUMN notion_page_id TEXT");
    } catch {}
  });
}

/** Load Notion sync configuration from kv_store with env fallback. */
export async function loadNotionConfig(env) {
  let stored = {};
  try {
    const { rows } = await getDb(env).execute({
      sql: "SELECT value FROM kv_store WHERE key = 'notion_config_json' LIMIT 1",
      args: [],
    });
    if (rows[0]?.value) stored = JSON.parse(String(rows[0].value));
  } catch {}
  const token = String(stored.token || env?.NOTION_TOKEN || "").trim();
  const databaseId = extractNotionId(stored.database_id || env?.NOTION_DATABASE_ID || "");
  const enabled = stored.enabled !== undefined ? Boolean(stored.enabled) : Boolean(token && databaseId);
  return { enabled, token, databaseId };
}

/** Persist Notion sync configuration to kv_store while preserving existing token if omitted. */
export async function saveNotionConfig(env, { enabled, token, database_id }) {
  const prev = await loadNotionConfig(env);
  const nextToken = token !== undefined && String(token).trim() !== "" ? String(token).trim() : prev.token;
  const nextDbId =
    database_id !== undefined ? extractNotionId(database_id) : prev.databaseId;
  const next = {
    enabled: enabled !== undefined ? Boolean(enabled) : prev.enabled,
    token: nextToken,
    database_id: nextDbId,
  };
  await getDb(env).execute({
    sql: "INSERT OR REPLACE INTO kv_store (key, value) VALUES ('notion_config_json', ?)",
    args: [JSON.stringify(next)],
  });
  schemaCache.clear();
  monthCache.clear();
  return { enabled: next.enabled, token: next.token, databaseId: next.database_id };
}

async function notionRequest(token, path, { method = "GET", body = null, fetchImpl = fetch } = {}) {
  const res = await fetchImpl(`${NOTION_API_BASE}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      "Notion-Version": NOTION_VERSION,
      "Content-Type": "application/json",
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}

/** Fetch and cache a Notion database schema (properties & title). */
export async function fetchNotionDatabaseSchema(token, databaseId, { force = false, fetchImpl = fetch } = {}) {
  const key = `${databaseId}`;
  const cached = schemaCache.get(key);
  if (!force && cached && Date.now() - cached.loadedAt < SCHEMA_CACHE_TTL_MS) return cached.schema;
  const res = await notionRequest(token, `/databases/${encodeURIComponent(databaseId)}`, { fetchImpl });
  if (!res.ok) {
    throw new Error(res.data?.message || `Notion HTTP ${res.status}`);
  }
  const title = (res.data?.title || []).map((t) => t.plain_text || "").join("") || "Untitled";
  const schema = { id: res.data.id, title, properties: res.data.properties || {} };
  schemaCache.set(key, { loadedAt: Date.now(), schema });
  return schema;
}

async function resolveMonthRelation(token, schema, orderDate, { fetchImpl = fetch } = {}) {
  const ym = String(orderDate || "").trim().slice(0, 7);
  if (!/^\d{4}-\d{2}$/.test(ym)) return null;
  const monthProp = findNotionProperty(schema?.properties, ["month", "thang", "tháng"], ["relation"]);
  const monthDbId = monthProp ? extractNotionId(schema.properties[monthProp.name]?.relation?.database_id) : "";
  if (!monthProp || !monthDbId) return null;

  let cached = monthCache.get(monthDbId);
  if (!cached || Date.now() - cached.loadedAt >= SCHEMA_CACHE_TTL_MS) {
    const res = await notionRequest(token, `/databases/${encodeURIComponent(monthDbId)}/query`, {
      method: "POST",
      body: { page_size: 100 },
      fetchImpl,
    });
    if (!res.ok) return null;
    const map = new Map();
    for (const page of res.data?.results || []) {
      const titleProp = Object.values(page.properties || {}).find((p) => p.type === "title");
      const titleText = (titleProp?.title || []).map((t) => t.plain_text || "").join("");
      const key = parseMonthKey(titleText);
      if (key && page.id) map.set(key, page.id);
    }
    cached = { loadedAt: Date.now(), map };
    monthCache.set(monthDbId, cached);
  }
  const pageId = cached.map.get(ym);
  return pageId ? { propName: monthProp.name, pageId } : null;
}

async function findExistingNotionPageByUrl(token, databaseId, schema, link, { fetchImpl = fetch } = {}) {
  const urlProp = findNotionProperty(schema?.properties, ["url", "link", "linksp"], ["url", "rich_text"]);
  if (!urlProp) return "";
  const code = extractProductCode(link || "");
  const normUrl = normalizeProductLink(link || "");
  const needle = code || normUrl;
  if (!needle) return "";
  const res = await notionRequest(token, `/databases/${encodeURIComponent(databaseId)}/query`, {
    method: "POST",
    body: {
      filter: { property: urlProp.name, [urlProp.type]: { contains: needle } },
      page_size: 1,
    },
    fetchImpl,
  });
  return res.ok ? String(res.data?.results?.[0]?.id || "") : "";
}

async function upsertNotionPage(cfg, properties, targetPageId, { fetchImpl = fetch } = {}) {
  if (targetPageId) {
    const res = await notionRequest(cfg.token, `/pages/${encodeURIComponent(targetPageId)}`, {
      method: "PATCH",
      body: { properties, archived: false },
      fetchImpl,
    });
    if (res.ok) return { ok: true, action: "updated", pageId: targetPageId };
    if (res.status !== 404) return { ok: false, error: res.data?.message || `HTTP ${res.status}` };
  }
  const created = await notionRequest(cfg.token, "/pages", {
    method: "POST",
    body: { parent: { database_id: cfg.databaseId }, properties },
    fetchImpl,
  });
  if (!created.ok) return { ok: false, error: created.data?.message || `HTTP ${created.status}` };
  return { ok: true, action: "created", pageId: String(created.data.id || "") };
}

function nextMonthFirstDay(ym) {
  const m = String(ym || "").match(/^(\d{4})-(\d{2})$/);
  if (!m) return "";
  const y = Number(m[1]);
  const mo = Number(m[2]);
  return mo === 12 ? `${y + 1}-01-01` : `${y}-${String(mo + 1).padStart(2, "0")}-01`;
}

async function prefetchUrlPageMap(token, databaseId, schema, { month = "", maxPages = 5, fetchImpl = fetch } = {}) {
  const urlProp = findNotionProperty(schema?.properties, ["url", "link", "linksp"], ["url", "rich_text"]);
  const map = new Map();
  if (!urlProp) return map;
  const dateProp = /^\d{4}-\d{2}$/.test(month)
    ? findNotionProperty(schema?.properties, ["date", "order_date", "orderdate", "ngaydat", "ngàyđặt"], ["date"])
    : null;
  const filter = dateProp
    ? {
        and: [
          { property: dateProp.name, date: { on_or_after: `${month}-01` } },
          { property: dateProp.name, date: { before: nextMonthFirstDay(month) } },
        ],
      }
    : undefined;
  let cursor = undefined;
  for (let p = 0; p < maxPages; p++) {
    const body = { page_size: 100 };
    if (filter) body.filter = filter;
    if (cursor) body.start_cursor = cursor;
    const res = await notionRequest(token, `/databases/${encodeURIComponent(databaseId)}/query`, {
      method: "POST",
      body,
      fetchImpl,
    });
    if (!res.ok) break;
    for (const page of res.data?.results || []) {
      const prop = page.properties?.[urlProp.name];
      const raw = prop?.type === "url" ? prop.url : (prop?.rich_text || []).map((t) => t.plain_text || "").join("");
      const code = extractProductCode(raw || "").toLowerCase();
      const norm = normalizeProductLink(raw || "").toLowerCase();
      if (code && page.id) {
        const list = map.get(code) || [];
        if (!list.includes(page.id)) list.push(page.id);
        map.set(code, list);
      }
      if (norm && page.id) {
        const list = map.get(norm) || [];
        if (!list.includes(page.id)) list.push(page.id);
        map.set(norm, list);
      }
    }
    if (!res.data?.has_more || !res.data?.next_cursor) break;
    cursor = res.data.next_cursor;
  }
  return map;
}

/** Archive a Notion page by its page ID when an order is reverted off the calendar. Never throws. */
export async function archiveNotionPageById(env, pageId, { fetchImpl = fetch } = {}) {
  const cleanId = String(pageId || "").trim();
  if (!cleanId) return { skipped: "no_page_id" };
  try {
    const cfg = await loadNotionConfig(env);
    if (!cfg.enabled || !cfg.token) return { skipped: "disabled" };
    const res = await notionRequest(cfg.token, `/pages/${encodeURIComponent(cleanId)}`, {
      method: "PATCH",
      body: { archived: true },
      fetchImpl,
    });
    return { ok: res.ok, action: "archived", pageId: cleanId };
  } catch (err) {
    console.error("archiveNotionPageById error:", err);
    return { ok: false, error: err.message };
  }
}

/** Sync one calendar order (is_order = 1) to Notion; archives if soft-deleted. Never throws. */
export async function syncOrderToNotion(env, itemId, { fetchImpl = fetch } = {}) {
  try {
    const cfg = await loadNotionConfig(env);
    if (!cfg.enabled || !cfg.token || !cfg.databaseId) return { skipped: "disabled" };

    const db = getDb(env);
    await ensureNotionColumns(db);
    const { rows } = await db.execute({ sql: "SELECT * FROM items WHERE id = ?", args: [itemId] });
    const item = rows[0];
    if (!item || Number(item.is_order || 0) !== 1) return { skipped: "not_order" };

    if (Number(item.is_deleted || 0) === 1) {
      if (!item.notion_page_id) return { skipped: "deleted_unsynced" };
      const res = await notionRequest(cfg.token, `/pages/${encodeURIComponent(item.notion_page_id)}`, {
        method: "PATCH",
        body: { archived: true },
        fetchImpl,
      });
      return { ok: res.ok, action: "archived", pageId: item.notion_page_id };
    }

    const schema = await fetchNotionDatabaseSchema(cfg.token, cfg.databaseId, { fetchImpl });
    const monthRelation = await resolveMonthRelation(cfg.token, schema, item.order_date, { fetchImpl });
    const { properties } = buildNotionProperties(item, schema, { monthRelation });

    let targetPageId = String(item.notion_page_id || "").trim();
    if (!targetPageId && item.link) {
      const foundId = await findExistingNotionPageByUrl(cfg.token, cfg.databaseId, schema, item.link, { fetchImpl });
      if (foundId) {
        const { rows: owners } = await db.execute({
          sql: "SELECT id FROM items WHERE notion_page_id = ? AND id != ? AND is_deleted = 0 LIMIT 1",
          args: [foundId, item.id],
        });
        if (!owners.length) targetPageId = foundId;
      }
    }
    const res = await upsertNotionPage(cfg, properties, targetPageId, { fetchImpl });
    if (res.ok && res.pageId && res.pageId !== item.notion_page_id) {
      await db.execute({ sql: "UPDATE items SET notion_page_id = ? WHERE id = ?", args: [res.pageId, item.id] });
    }
    return res;
  } catch (err) {
    console.error("syncOrderToNotion error:", err);
    return { ok: false, error: err.message };
  }
}

/** Sync all active calendar orders whose link contains a given marketplace item code. */
export async function syncOrdersByCodeToNotion(env, itemCode, { fetchImpl = fetch } = {}) {
  const code = String(itemCode || "").trim().toLowerCase();
  if (!code) return;
  const { rows } = await getDb(env).execute({
    sql: "SELECT id FROM items WHERE is_order = 1 AND is_deleted = 0 AND LOWER(COALESCE(link, '')) LIKE ? LIMIT 20",
    args: [`%${code}%`],
  });
  for (const r of rows) {
    await syncOrderToNotion(env, r.id, { fetchImpl });
  }
}

/** Create a ready-to-use Calendar database inside a shared Notion parent page. */
export async function createNotionCalendarDatabase(env, parentPageInput, title = "WMS Orders Calendar", { fetchImpl = fetch } = {}) {
  const cfg = await loadNotionConfig(env);
  if (!cfg.token) throw new Error("Vui lòng nhập và lưu NOTION_TOKEN trước.");
  const pageId = extractNotionId(parentPageInput);
  if (!pageId) throw new Error("Parent Page URL / ID không hợp lệ.");

  const res = await notionRequest(cfg.token, "/databases", {
    method: "POST",
    fetchImpl,
    body: {
      parent: { type: "page_id", page_id: pageId },
      title: [{ type: "text", text: { content: String(title || "WMS Orders Calendar").slice(0, 100) } }],
      properties: {
        Name: { title: {} },
        date: { date: {} },
        status: { select: {} },
        category: { select: {} },
        price_tag: { number: { format: "yen" } },
        predict_sell: { number: { format: "yen" } },
        shipping_fee: { number: { format: "yen" } },
        posted: { checkbox: {} },
        sold: { checkbox: {} },
        sold_date: { date: {} },
        url: { url: {} },
        mvd: { rich_text: {} },
        serial: { rich_text: {} },
        battery: { rich_text: {} },
        condition: { rich_text: {} },
        note: { rich_text: {} },
        wms_id: { number: { format: "number" } },
      },
    },
  });
  if (!res.ok) throw new Error(res.data?.message || `Notion HTTP ${res.status}`);
  const dbId = extractNotionId(res.data.id);
  await saveNotionConfig(env, { enabled: true, database_id: dbId });
  return { database_id: dbId, url: res.data.url || "" };
}

/** Bulk-sync active calendar orders for a given YYYY-MM month in subrequest-safe batches. */
export async function syncMonthOrdersToNotion(env, month, { offset = 0, limit = 15, fetchImpl = fetch } = {}) {
  const cfg = await loadNotionConfig(env);
  if (!cfg.token || !cfg.databaseId) throw new Error("Chưa cấu hình NOTION_TOKEN hoặc NOTION_DATABASE_ID.");
  const db = getDb(env);
  await ensureNotionColumns(db);
  const schema = await fetchNotionDatabaseSchema(cfg.token, cfg.databaseId, { force: offset === 0, fetchImpl });

  const sql = month
    ? "SELECT * FROM items WHERE is_order = 1 AND is_deleted = 0 AND order_date LIKE ? ORDER BY order_date ASC, id ASC LIMIT 200"
    : "SELECT * FROM items WHERE is_order = 1 AND is_deleted = 0 ORDER BY order_date DESC, id DESC LIMIT 100";
  const { rows } = await db.execute({ sql, args: month ? [`${month}%`] : [] });
  const batchRows = rows.slice(offset, offset + limit);
  const urlMap = batchRows.some((r) => !r.notion_page_id && r.link)
    ? await prefetchUrlPageMap(cfg.token, cfg.databaseId, schema, { month, fetchImpl })
    : new Map();

  let created = 0;
  let updated = 0;
  let failed = 0;
  let lastError = "";
  const idUpdates = [];
  const claimedPageIds = new Set();
  for (let i = 0; i < offset; i++) {
    const pid = String(rows[i]?.notion_page_id || "").trim();
    if (pid) claimedPageIds.add(pid);
  }
  const otherClaimed = new Set();
  for (let i = offset + batchRows.length; i < rows.length; i++) {
    const pid = String(rows[i]?.notion_page_id || "").trim();
    if (pid) otherClaimed.add(pid);
  }
  for (const item of batchRows) {
    const monthRelation = await resolveMonthRelation(cfg.token, schema, item.order_date, { fetchImpl });
    const { properties } = buildNotionProperties(item, schema, { monthRelation });
    const code = extractProductCode(item.link || "").toLowerCase();
    const norm = normalizeProductLink(item.link || "").toLowerCase();
    const ownId = String(item.notion_page_id || "").trim();
    let targetPageId = ownId && !claimedPageIds.has(ownId) ? ownId : "";
    if (!targetPageId) {
      const candidates = [...(urlMap.get(code) || []), ...(urlMap.get(norm) || [])];
      const available = candidates.find((cid) => cid && !claimedPageIds.has(cid) && !otherClaimed.has(cid));
      if (available) targetPageId = available;
    }
    const res = await upsertNotionPage(cfg, properties, targetPageId, { fetchImpl });
    if (res.ok) {
      if (res.action === "created") created += 1;
      else updated += 1;
      if (res.pageId) {
        claimedPageIds.add(res.pageId);
        if (res.pageId !== item.notion_page_id) {
          idUpdates.push({ sql: "UPDATE items SET notion_page_id = ? WHERE id = ?", args: [res.pageId, item.id] });
        }
      }
    } else {
      failed += 1;
      lastError = res.error || lastError;
    }
  }
  if (idUpdates.length) await db.batch(idUpdates);
  const nextOffset = offset + batchRows.length;
  return {
    total: rows.length,
    processed: nextOffset,
    created,
    updated,
    failed,
    next_offset: nextOffset,
    has_more: nextOffset < rows.length,
    lastError,
  };
}
