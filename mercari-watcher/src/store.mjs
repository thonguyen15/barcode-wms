import { createClient } from "@libsql/client";

export function createStore(client) {
  async function init() {
    await client.execute(`CREATE TABLE IF NOT EXISTS mercari_watches (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      url TEXT NOT NULL UNIQUE,
      params_json TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      interval_sec INTEGER NOT NULL DEFAULT 5,
      last_run_at TEXT,
      last_error TEXT,
      created_at TEXT NOT NULL
    )`);
    await client.execute(`CREATE TABLE IF NOT EXISTS mercari_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      updated_by TEXT
    )`);
    await client.execute(`CREATE TABLE IF NOT EXISTS mercari_alerts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      watch_id INTEGER NOT NULL,
      item_id TEXT NOT NULL,
      name TEXT,
      price TEXT,
      created_unix INTEGER,
      sent_at TEXT NOT NULL,
      mode TEXT
    )`);
    await client.execute(`CREATE TABLE IF NOT EXISTS mercari_status (
      key TEXT PRIMARY KEY,
      value_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`);
    await client.execute(`CREATE TABLE IF NOT EXISTS mercari_seen_items (
      item_id TEXT PRIMARY KEY,
      watch_id INTEGER NOT NULL,
      name TEXT,
      price TEXT,
      created_unix INTEGER NOT NULL,
      first_seen_at TEXT NOT NULL
    )`);
    await client.execute(`CREATE TABLE IF NOT EXISTS mercari_subscribers (
      chat_id TEXT PRIMARY KEY,
      username TEXT,
      first_name TEXT,
      subscribed_at TEXT NOT NULL
    )`);
    await client.execute(`CREATE TABLE IF NOT EXISTS mercari_blocked_sellers (
      seller_id TEXT PRIMARY KEY,
      item_id TEXT,
      blocked_at TEXT NOT NULL,
      blocked_by TEXT
    )`);
    await client.execute(`CREATE TABLE IF NOT EXISTS mercari_vip_sellers (
      seller_id TEXT PRIMARY KEY,
      item_id TEXT,
      added_at TEXT NOT NULL,
      added_by TEXT
    )`);
    await client.execute(`CREATE TABLE IF NOT EXISTS mercari_pending_block_sellers (
      seller_id TEXT PRIMARY KEY,
      item_type TEXT NOT NULL,
      item_count INTEGER NOT NULL DEFAULT 3,
      sample_items_json TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      detected_at TEXT NOT NULL,
      reviewed_at TEXT,
      reviewed_by TEXT
    )`);
  }

  async function listWatches() {
    const rs = await client.execute("SELECT * FROM mercari_watches ORDER BY id");
    return rs.rows.map(rowToWatch);
  }

  async function getWatch(id) {
    const rs = await client.execute({ sql: "SELECT * FROM mercari_watches WHERE id = ?", args: [id] });
    return rs.rows.length ? rowToWatch(rs.rows[0]) : null;
  }

  async function createWatch({ name, url, paramsJson, intervalSec = 5 }) {
    const now = new Date().toISOString();
    const existing = await client.execute({ sql: "SELECT id FROM mercari_watches WHERE url = ?", args: [url] });
    if (existing.rows.length) {
      return { created: false, id: Number(existing.rows[0].id) };
    }
    const rs = await client.execute({
      sql: "INSERT INTO mercari_watches (name, url, params_json, interval_sec, created_at) VALUES (?, ?, ?, ?, ?)",
      args: [name, url, paramsJson, intervalSec, now],
    });
    return { created: true, id: Number(rs.lastInsertRowid) };
  }

  async function disableWatch(id) {
    const rs = await client.execute({
      sql: "UPDATE mercari_watches SET enabled = 0 WHERE id = ?",
      args: [id],
    });
    return rs.rowsAffected > 0;
  }

  async function updateWatchRun(id, { intervalSec, lastRunAt, lastError }) {
    await client.execute(
      "UPDATE mercari_watches SET interval_sec = ?, last_run_at = ?, last_error = ? WHERE id = ?",
      [intervalSec, lastRunAt, lastError, id],
    );
  }

  async function getSeenItems(itemIds) {
    const seen = new Map();
    for (let i = 0; i < itemIds.length; i += 50) {
      const chunk = itemIds.slice(i, i + 50);
      const placeholders = chunk.map(() => "?").join(", ");
      const rs = await client.execute({
        sql: `SELECT item_id, watch_id, price, created_unix, first_seen_at FROM mercari_seen_items WHERE item_id IN (${placeholders})`,
        args: chunk,
      });
      for (const row of rs.rows) {
        seen.set(String(row.item_id), {
          itemId: String(row.item_id),
          watchId: Number(row.watch_id),
          price: Number(row.price || 0),
          createdUnix: Number(row.created_unix || 0),
          firstSeenAt: String(row.first_seen_at || ""),
        });
      }
    }
    return seen;
  }

  async function filterSeenIds(itemIds) {
    return new Set((await getSeenItems(itemIds)).keys());
  }

  async function updateSeenPrice(itemId, price) {
    await client.execute({
      sql: "UPDATE mercari_seen_items SET price = ? WHERE item_id = ?",
      args: [String(price), String(itemId)],
    });
  }

  async function getAlertHistoryByIds(itemIds) {
    const map = new Map();
    for (let i = 0; i < itemIds.length; i += 50) {
      const chunk = itemIds.slice(i, i + 50);
      const placeholders = chunk.map(() => "?").join(", ");
      const rs = await client.execute({
        sql: `SELECT item_id, price, mode FROM mercari_alerts WHERE item_id IN (${placeholders}) ORDER BY id ASC`,
        args: chunk,
      });
      for (const row of rs.rows) {
        const id = String(row.item_id);
        const mode = String(row.mode || "");
        const isFiltered = mode === "filtered" || mode.startsWith("filtered:");
        const cur = map.get(id) || { hasSent: false, hasFiltered: false, lastFilteredPrice: 0 };
        if (isFiltered) {
          cur.hasFiltered = true;
          const p = Number(row.price || 0);
          if (p > 0) cur.lastFilteredPrice = p;
        } else {
          cur.hasSent = true;
        }
        map.set(id, cur);
      }
    }
    return map;
  }

  async function insertSeenMany(rows) {
    if (!rows.length) return;
    for (let i = 0; i < rows.length; i += 50) {
      const chunk = rows.slice(i, i + 50);
      const placeholders = chunk.map(() => "(?, ?, ?, ?, ?, ?)").join(", ");
      const args = chunk.flatMap((r) => [r.itemId, r.watchId, r.name, r.price, r.createdUnix, r.firstSeenAt]);
      await client.execute(
        `INSERT INTO mercari_seen_items (item_id, watch_id, name, price, created_unix, first_seen_at)
         VALUES ${placeholders}
         ON CONFLICT(item_id) DO NOTHING`,
        args,
      );
    }
  }

  async function deleteSeen(itemIds) {
    if (!itemIds.length) return;
    for (let i = 0; i < itemIds.length; i += 50) {
      const chunk = itemIds.slice(i, i + 50);
      const placeholders = chunk.map(() => "?").join(", ");
      await client.execute({
        sql: `DELETE FROM mercari_seen_items WHERE item_id IN (${placeholders})`,
        args: chunk,
      });
    }
  }

  async function countSeenToday() {
    const today = new Date().toISOString().slice(0, 10);
    const rs = await client.execute({
      sql: "SELECT COUNT(*) AS n FROM mercari_seen_items WHERE first_seen_at >= ?",
      args: [`${today}T00:00:00.000Z`],
    });
    return Number(rs.rows[0].n);
  }

  async function pruneSeen(beforeIso) {
    const rs = await client.execute({
      sql: "DELETE FROM mercari_seen_items WHERE first_seen_at < ?",
      args: [beforeIso],
    });
    return rs.rowsAffected;
  }

  async function getSetting(key) {
    const rs = await client.execute({ sql: "SELECT value FROM mercari_settings WHERE key = ?", args: [key] });
    return rs.rows.length ? String(rs.rows[0].value) : null;
  }

  async function setSetting(key, value, by = null) {
    const now = new Date().toISOString();
    await client.execute(
      `INSERT INTO mercari_settings (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
      [key, String(value), now, by],
    );
  }

  async function getAllSettings() {
    const rs = await client.execute("SELECT key, value FROM mercari_settings");
    const out = {};
    for (const row of rs.rows) out[String(row.key)] = String(row.value);
    return out;
  }

  async function insertAlert({ watchId, itemId, name = null, price = null, createdUnix = null, sentAt, mode = null }) {
    await client.execute(
      `INSERT INTO mercari_alerts (watch_id, item_id, name, price, created_unix, sent_at, mode)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [watchId, itemId, name, price, createdUnix, sentAt, mode],
    );
  }

  async function setStatus(key, valueJson) {
    await client.execute(
      `INSERT INTO mercari_status (key, value_json, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      [key, valueJson, new Date().toISOString()],
    );
  }

  async function listStatusByPrefix(prefix) {
    const rs = await client.execute({
      sql: "SELECT key, value_json, updated_at FROM mercari_status WHERE key LIKE ?",
      args: [`${prefix}%`],
    });
    return rs.rows.map((r) => ({
      key: String(r.key),
      valueJson: String(r.value_json),
      updatedAt: String(r.updated_at),
    }));
  }

  async function deleteStatus(key) {
    await client.execute({ sql: "DELETE FROM mercari_status WHERE key = ?", args: [String(key)] });
  }

  async function pruneAlerts(beforeIso) {
    const rs = await client.execute({
      sql: "DELETE FROM mercari_alerts WHERE sent_at < ?",
      args: [beforeIso],
    });
    return rs.rowsAffected;
  }

  async function upsertSubscriber({ chatId, username, firstName }) {
    await client.execute({
      sql: `INSERT INTO mercari_subscribers (chat_id, username, first_name, subscribed_at)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(chat_id) DO UPDATE SET username = excluded.username, first_name = excluded.first_name`,
      args: [String(chatId), username || null, firstName || null, new Date().toISOString()],
    });
  }

  async function removeSubscriber(chatId) {
    const rs = await client.execute({ sql: "DELETE FROM mercari_subscribers WHERE chat_id = ?", args: [String(chatId)] });
    return rs.rowsAffected > 0;
  }

  async function listSubscribers() {
    const rs = await client.execute("SELECT chat_id FROM mercari_subscribers ORDER BY subscribed_at");
    return rs.rows.map((r) => String(r.chat_id));
  }

  async function blockSeller({ sellerId, itemId = null, blockedBy = null }) {
    const now = new Date().toISOString();
    await client.execute({
      sql: `INSERT INTO mercari_blocked_sellers (seller_id, item_id, blocked_at, blocked_by)
            VALUES (?, ?, ?, ?)
            ON CONFLICT(seller_id) DO UPDATE SET item_id = excluded.item_id, blocked_at = excluded.blocked_at, blocked_by = excluded.blocked_by`,
      args: [String(sellerId), itemId ? String(itemId) : null, now, blockedBy ? String(blockedBy) : null],
    });
  }

  async function unblockSeller(sellerId) {
    const rs = await client.execute({
      sql: "DELETE FROM mercari_blocked_sellers WHERE seller_id = ?",
      args: [String(sellerId)],
    });
    return rs.rowsAffected > 0;
  }

  async function listBlockedSellers() {
    const rs = await client.execute("SELECT seller_id FROM mercari_blocked_sellers ORDER BY blocked_at DESC");
    return rs.rows.map((r) => String(r.seller_id));
  }

  async function addVipSeller({ sellerId, itemId = null, addedBy = null }) {
    const now = new Date().toISOString();
    await client.execute({
      sql: `INSERT INTO mercari_vip_sellers (seller_id, item_id, added_at, added_by)
            VALUES (?, ?, ?, ?)
            ON CONFLICT(seller_id) DO UPDATE SET item_id = excluded.item_id, added_at = excluded.added_at, added_by = excluded.added_by`,
      args: [String(sellerId), itemId ? String(itemId) : null, now, addedBy ? String(addedBy) : null],
    });
  }

  async function removeVipSeller(sellerId) {
    const rs = await client.execute({
      sql: "DELETE FROM mercari_vip_sellers WHERE seller_id = ?",
      args: [String(sellerId)],
    });
    return rs.rowsAffected > 0;
  }

  async function listVipSellers() {
    const rs = await client.execute("SELECT seller_id FROM mercari_vip_sellers ORDER BY added_at DESC");
    return rs.rows.map((r) => String(r.seller_id));
  }

  async function upsertPendingBlockSeller({ sellerId, itemType, itemCount, sampleItems, nowIso = new Date().toISOString() }) {
    const cleanId = String(sellerId || "").trim();
    if (!cleanId) return { queued: false };
    const existing = await client.execute({
      sql: "SELECT status, reviewed_at FROM mercari_pending_block_sellers WHERE seller_id = ?",
      args: [cleanId],
    });
    if (existing.rows.length) {
      const status = String(existing.rows[0].status || "");
      const reviewedAt = String(existing.rows[0].reviewed_at || "");
      if (status === "approved") return { queued: false, reason: "already_approved" };
      if (status === "dismissed" && reviewedAt) {
        const elapsed = Date.parse(nowIso) - Date.parse(reviewedAt);
        if (Number.isFinite(elapsed) && elapsed < 24 * 60 * 60 * 1000) {
          return { queued: false, reason: "recently_dismissed" };
        }
      }
    }
    await client.execute({
      sql: `INSERT INTO mercari_pending_block_sellers
            (seller_id, item_type, item_count, sample_items_json, status, detected_at, reviewed_at, reviewed_by)
            VALUES (?, ?, ?, ?, 'pending', ?, NULL, NULL)
            ON CONFLICT(seller_id) DO UPDATE SET
              item_type = excluded.item_type,
              item_count = excluded.item_count,
              sample_items_json = excluded.sample_items_json,
              status = 'pending',
              detected_at = excluded.detected_at,
              reviewed_at = NULL,
              reviewed_by = NULL`,
      args: [cleanId, String(itemType || ""), Number(itemCount || 3), JSON.stringify(sampleItems || []), nowIso],
    });
    return { queued: true };
  }

  async function markInventoryInStockByCodes(codes, { actor = "profile-checker", nowIso = new Date().toISOString() } = {}) {
    const unique = [...new Set((codes || []).map((c) => String(c || "").trim().toUpperCase()).filter(Boolean))];
    if (!unique.length) return { matched: [], updated: [], alreadyInStock: [] };
    const matchedMap = new Map();
    try {
      for (let i = 0; i < unique.length; i += 40) {
        const chunk = unique.slice(i, i + 40);
        const placeholders = chunk.map(() => "?").join(", ");
        const rs = await client.execute({
          sql: `SELECT id, package_id, name, serial_clean, inventory_status
                FROM items
                WHERE is_deleted = 0
                  AND (COALESCE(is_order, 0) = 0 OR COALESCE(status, '') != 'ORDERED')
                  AND (UPPER(COALESCE(serial_clean, '')) IN (${placeholders})
                       OR UPPER(COALESCE(package_id, '')) IN (${placeholders}))`,
          args: [...chunk, ...chunk],
        });
        for (const r of rs.rows) {
          matchedMap.set(Number(r.id), {
            id: Number(r.id),
            packageId: String(r.package_id || ""),
            name: String(r.name || ""),
            serialClean: String(r.serial_clean || ""),
            inventoryStatus: String(r.inventory_status || "UNKNOWN").toUpperCase(),
          });
        }
      }
    } catch {
      return { matched: [], updated: [], alreadyInStock: [] };
    }
    const matched = [...matchedMap.values()];
    const updated = [];
    const alreadyInStock = [];
    for (const row of matched) {
      if (row.inventoryStatus === "UNKNOWN") {
        await client.execute({
          sql: `UPDATE items
                SET inventory_status = 'IN_STOCK', last_inventory_at = ?, last_inventory_by = ?, updated_at = ?
                WHERE id = ? AND UPPER(COALESCE(inventory_status, 'UNKNOWN')) = 'UNKNOWN'`,
          args: [nowIso, actor, nowIso, row.id],
        });
        try {
          await client.execute({
            sql: "INSERT INTO inventory_logs (item_id, action, actor, created_at) VALUES (?, 'IN_STOCK', ?, ?)",
            args: [row.id, actor, nowIso],
          });
        } catch {}
        updated.push(row);
      } else if (row.inventoryStatus === "IN_STOCK") {
        alreadyInStock.push(row);
      }
    }
    return { matched, updated, alreadyInStock };
  }

  return {
    init,
    listWatches,
    getWatch,
    createWatch,
    disableWatch,
    updateWatchRun,
    getSeenItems,
    filterSeenIds,
    insertSeenMany,
    updateSeenPrice,
    deleteSeen,
    getAlertHistoryByIds,
    countSeenToday,
    pruneSeen,
    getSetting,
    setSetting,
    getAllSettings,
    insertAlert,
    setStatus,
    listStatusByPrefix,
    deleteStatus,
    pruneAlerts,
    upsertSubscriber,
    removeSubscriber,
    listSubscribers,
    blockSeller,
    unblockSeller,
    listBlockedSellers,
    addVipSeller,
    removeVipSeller,
    listVipSellers,
    upsertPendingBlockSeller,
    markInventoryInStockByCodes,
  };
}

function rowToWatch(row) {
  return {
    id: Number(row.id),
    name: String(row.name),
    url: String(row.url),
    paramsJson: String(row.params_json),
    enabled: Number(row.enabled) === 1,
    intervalSec: Number(row.interval_sec),
    lastRunAt: row.last_run_at === null ? null : String(row.last_run_at),
    lastError: row.last_error === null ? null : String(row.last_error),
    createdAt: String(row.created_at),
  };
}

export function createTursoClient() {
  return createClient({
    url: process.env.TURSO_DATABASE_URL,
    authToken: process.env.TURSO_AUTH_TOKEN,
  });
}
