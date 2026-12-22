import { getDb } from "./db.mjs";
import { extractProductCode, extractTrackingCode, normalizeProductLink, resolveTrackingHref } from "./order_utils.mjs";

const NOTION_API_BASE = "https://api.notion.com/v1";
const NOTION_VERSION = "2022-06-28";
const SCHEMA_CACHE_TTL_MS = 5 * 60 * 1000;
const schemaCache = new Map();
const monthCache = new Map();

/** Extract a canonical hyphenated Notion UUID from a raw ID or Notion page/database URL. */
export function extractNotionId(input) {
  const s = String(input || "").trim();
  if (!s) return "";
  const hyphenated = s.match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i);
  if (hyphenated) return hyphenated[1].toLowerCase();
  const compact = s.match(/([0-9a-f]{32})/i);
  if (!compact) return "";
  const h = compact[1].toLowerCase();
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** Ensure notion_page_id column exists on the items table. */
export async function ensureNotionColumns(db) {
  try {
    await db.execute("ALTER TABLE items ADD COLUMN notion_page_id TEXT");
  } catch {}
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

function normPropKey(name) {
  return String(name || "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s_-]+/g, "");
}

function findProperty(properties, aliases, allowedTypes) {
  const entries = Object.entries(properties || {});
  for (const alias of aliases) {
    const target = normPropKey(alias);
    const exact = entries.find(([k, v]) => normPropKey(k) === target && allowedTypes.includes(v.type));
    if (exact) return { name: exact[0], type: exact[1].type };
  }
  for (const alias of aliases) {
    const target = normPropKey(alias);
    const partial = entries.find(([k, v]) => normPropKey(k).startsWith(target) && allowedTypes.includes(v.type));
    if (partial) return { name: partial[0], type: partial[1].type };
  }
  return null;
}

function richTextValue(text) {
  const s = String(text || "").trim().slice(0, 1900);
  return { rich_text: s ? [{ text: { content: s } }] : [] };
}

function formatTextOrSelect(type, text) {
  const s = String(text || "").trim();
  if (type === "select") return { select: s ? { name: s.slice(0, 100) } : null };
  if (type === "status") return { status: s ? { name: s.slice(0, 100) } : null };
  return richTextValue(s);
}

function parseMonthKey(title) {
  const s = String(title || "").trim();
  const mdy = s.match(/^(\d{1,2})\s*[/.-]\s*(\d{4})$/);
  if (mdy) return `${mdy[2]}-${String(Number(mdy[1])).padStart(2, "0")}`;
  const ymd = s.match(/^(\d{4})\s*[/.-]\s*(\d{1,2})$/);
  if (ymd) return `${ymd[1]}-${String(Number(ymd[2])).padStart(2, "0")}`;
  return "";
}

async function resolveMonthRelation(token, schema, orderDate, { fetchImpl = fetch } = {}) {
  const ym = String(orderDate || "").trim().slice(0, 7);
  if (!/^\d{4}-\d{2}$/.test(ym)) return null;
  const monthProp = findProperty(schema?.properties, ["month", "thang", "tháng"], ["relation"]);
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
  const urlProp = findProperty(schema?.properties, ["url", "link", "linksp"], ["url", "rich_text"]);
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

/** Map a WMS calendar order row onto matching writable Notion database properties. */
export function buildNotionProperties(item, schema, { monthRelation = null } = {}) {
  const props = schema?.properties || {};
  const out = {};
  const mapped = [];

  const titleEntry = Object.entries(props).find(([, v]) => v.type === "title");
  if (titleEntry) {
    out[titleEntry[0]] = {
      title: [{ text: { content: String(item.name || item.package_id || `#${item.id}`).slice(0, 200) } }],
    };
    mapped.push(titleEntry[0]);
  }

  const dateProp = findProperty(props, ["date", "order_date", "orderdate", "ngaydat", "ngàyđặt"], ["date"]);
  if (dateProp && item.order_date) {
    out[dateProp.name] = { date: { start: String(item.order_date).slice(0, 10) } };
    mapped.push(dateProp.name);
  }

  const buyProp = findProperty(props, ["price_tag", "buy_price", "buyprice", "giamua", "giámua"], ["number"]);
  if (buyProp) {
    out[buyProp.name] = { number: Number(item.buy_price || 0) };
    mapped.push(buyProp.name);
  }

  const sellProp = findProperty(
    props,
    ["predict_sold_price", "predict_sell", "predict_sell_price", "predicts", "sold_price", "sell_price", "giaban", "giábán"],
    ["number"],
  );
  if (sellProp) {
    out[sellProp.name] = { number: Number(item.sold_price || 0) };
    mapped.push(sellProp.name);
  }

  const shipProp = findProperty(
    props,
    ["shipping_fee", "shipping", "ship_fee", "shipfee", "phiship", "phíship"],
    ["select", "number"],
  );
  if (shipProp) {
    const fee = Math.round(Number(item.ship_fee || 0));
    out[shipProp.name] =
      shipProp.type === "select" ? { select: fee > 0 ? { name: String(fee) } : null } : { number: fee };
    mapped.push(shipProp.name);
  }

  const urlProp = findProperty(props, ["url", "link", "linksp"], ["url", "rich_text"]);
  if (urlProp) {
    const normUrl = normalizeProductLink(item.link || "");
    const validUrl = /^https?:\/\//i.test(normUrl) ? normUrl : null;
    out[urlProp.name] = urlProp.type === "url" ? { url: validUrl } : richTextValue(normUrl);
    mapped.push(urlProp.name);
  }

  const postedProp = findProperty(props, ["posted", "is_posted", "dangban"], ["checkbox"]);
  if (postedProp) {
    out[postedProp.name] = { checkbox: Boolean(Number(item.is_posted || 0)) };
    mapped.push(postedProp.name);
  }

  const isSold = item.status === "SOLD" || item.status === "SHIPPED";
  const soldProp = findProperty(props, ["sold", "is_sold", "daban"], ["checkbox"]);
  if (soldProp) {
    out[soldProp.name] = { checkbox: isSold };
    mapped.push(soldProp.name);
  }

  const soldDateProp = findProperty(props, ["sold_date", "solddate", "ngayban"], ["date"]);
  if (soldDateProp) {
    const soldYmd = isSold ? String(item.shipped_at || item.updated_at || "").slice(0, 10) : "";
    out[soldDateProp.name] = { date: /^\d{4}-\d{2}-\d{2}$/.test(soldYmd) ? { start: soldYmd } : null };
    mapped.push(soldDateProp.name);
  }

  const statusProp = findProperty(props, ["status", "trangthai", "trạngthái"], ["select", "status", "rich_text"]);
  if (statusProp) {
    out[statusProp.name] = formatTextOrSelect(statusProp.type, item.status || "ORDERED");
    mapped.push(statusProp.name);
  }

  const catProp = findProperty(props, ["product_property", "category", "loai", "loại"], ["select", "rich_text"]);
  if (catProp) {
    let catVal = String(item.category || "").trim();
    const opts = props[catProp.name]?.select?.options;
    if (catProp.type === "select" && Array.isArray(opts) && opts.length && catVal) {
      const exact = opts.find((o) => normPropKey(o.name) === normPropKey(catVal));
      if (exact) catVal = exact.name;
      else if (opts.some((o) => o.name === "else")) catVal = "else";
    }
    out[catProp.name] = formatTextOrSelect(catProp.type, catVal);
    mapped.push(catProp.name);
  }

  const kindProp = findProperty(props, ["properties"], ["select"]);
  if (kindProp) {
    out[kindProp.name] = { select: { name: "stock" } };
    mapped.push(kindProp.name);
  }

  if (monthRelation?.propName && monthRelation?.pageId) {
    out[monthRelation.propName] = { relation: [{ id: monthRelation.pageId }] };
    mapped.push(monthRelation.propName);
  }

  const mvdProp = findProperty(props, ["mvd", "tracking", "mavandon"], ["rich_text", "url"]);
  if (mvdProp) {
    const code = extractTrackingCode(item.mvd || "");
    const href = resolveTrackingHref(item.mvd || "", item.tracking_carrier || "");
    out[mvdProp.name] = mvdProp.type === "url" ? { url: href || null } : richTextValue(code);
    mapped.push(mvdProp.name);
  }

  const serialProp = findProperty(props, ["serial", "serial_clean", "sn"], ["rich_text"]);
  if (serialProp) {
    out[serialProp.name] = richTextValue(item.serial_clean || item.serial_raw || "");
    mapped.push(serialProp.name);
  }

  const batProp = findProperty(props, ["battery", "pin"], ["rich_text"]);
  if (batProp) {
    out[batProp.name] = richTextValue(item.battery || "");
    mapped.push(batProp.name);
  }

  const condProp = findProperty(props, ["condition", "tinhtrang", "tìnhtrạng"], ["rich_text"]);
  if (condProp) {
    out[condProp.name] = richTextValue(item.condition || "");
    mapped.push(condProp.name);
  }

  const noteProp = findProperty(props, ["note", "ghichu", "ghichú"], ["rich_text"]);
  if (noteProp) {
    const noteText = String(item.note || "").trim();
    out[noteProp.name] = richTextValue(noteText.toLowerCase() === "no" ? "" : noteText);
    mapped.push(noteProp.name);
  }

  const wmsIdProp = findProperty(props, ["wms_id", "wmsid"], ["number", "rich_text"]);
  if (wmsIdProp) {
    out[wmsIdProp.name] = wmsIdProp.type === "number" ? { number: Number(item.id) } : richTextValue(String(item.id));
    mapped.push(wmsIdProp.name);
  }

  return { properties: out, mapped };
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
      targetPageId = await findExistingNotionPageByUrl(cfg.token, cfg.databaseId, schema, item.link, { fetchImpl });
    }

    if (targetPageId) {
      const res = await notionRequest(cfg.token, `/pages/${encodeURIComponent(targetPageId)}`, {
        method: "PATCH",
        body: { properties, archived: false },
        fetchImpl,
      });
      if (res.ok) {
        if (targetPageId !== item.notion_page_id) {
          await db.execute({ sql: "UPDATE items SET notion_page_id = ? WHERE id = ?", args: [targetPageId, item.id] });
        }
        return { ok: true, action: "updated", pageId: targetPageId };
      }
      if (res.status !== 404) {
        console.error("Notion update failed:", res.status, res.data?.message);
        return { ok: false, error: res.data?.message || `HTTP ${res.status}` };
      }
    }

    const created = await notionRequest(cfg.token, "/pages", {
      method: "POST",
      body: { parent: { database_id: cfg.databaseId }, properties },
      fetchImpl,
    });
    if (!created.ok) {
      console.error("Notion create failed:", created.status, created.data?.message);
      return { ok: false, error: created.data?.message || `HTTP ${created.status}` };
    }
    const pageId = String(created.data.id || "");
    if (pageId) {
      await db.execute({
        sql: "UPDATE items SET notion_page_id = ? WHERE id = ?",
        args: [pageId, item.id],
      });
    }
    return { ok: true, action: "created", pageId };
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

/** Bulk-sync all active calendar orders for a given YYYY-MM month to Notion. */
export async function syncMonthOrdersToNotion(env, month, { fetchImpl = fetch } = {}) {
  const cfg = await loadNotionConfig(env);
  if (!cfg.token || !cfg.databaseId) throw new Error("Chưa cấu hình NOTION_TOKEN hoặc NOTION_DATABASE_ID.");
  const db = getDb(env);
  await ensureNotionColumns(db);
  await fetchNotionDatabaseSchema(cfg.token, cfg.databaseId, { force: true, fetchImpl });

  const sql = month
    ? "SELECT id FROM items WHERE is_order = 1 AND is_deleted = 0 AND order_date LIKE ? ORDER BY order_date ASC, id ASC LIMIT 200"
    : "SELECT id FROM items WHERE is_order = 1 AND is_deleted = 0 ORDER BY order_date DESC, id DESC LIMIT 100";
  const { rows } = await db.execute({ sql, args: month ? [`${month}%`] : [] });

  let created = 0;
  let updated = 0;
  let failed = 0;
  let lastError = "";
  for (const r of rows) {
    const res = await syncOrderToNotion(env, r.id, { fetchImpl });
    if (res.ok) {
      if (res.action === "created") created += 1;
      else updated += 1;
    } else if (!res.skipped) {
      failed += 1;
      lastError = res.error || lastError;
    }
    await new Promise((resolve) => setTimeout(resolve, 350));
  }
  return { total: rows.length, created, updated, failed, lastError };
}
