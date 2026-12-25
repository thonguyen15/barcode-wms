import { Hono } from "hono";
import { getDb } from "../db.mjs";
import { mercariItemUrl } from "../watcher_utils.mjs";

const CHUNK_SIZE = 80;

function isFilteredMode(mode) {
  const m = String(mode || "");
  return m === "filtered" || m.startsWith("filtered:");
}

function normCode(id) {
  const s = String(id || "").trim();
  return /^m\d+$/i.test(s) ? s.toLowerCase() : s;
}

/** Extract a canonical Mercari item or Shops product id from a URL or code. */
export function extractMercariId(raw) {
  const text = String(raw || "").trim();
  const regular = text.match(/\b(m\d{8,14})\b/i);
  if (regular) return regular[1].toLowerCase();
  const shop = text.match(/\/shops\/product\/([A-Za-z0-9_-]{8,64})/i);
  return shop ? shop[1] : "";
}

/** Cross-check purchased Calendar orders against Mercari Watcher alerts and seen rows. */
export function computeWatcherEffectiveness({
  orders = [],
  alerts = [],
  seenRows = [],
  watchMap = new Map(),
  firstAlertDate = "",
  month = "",
}) {
  const mercariOrders = new Map();
  let yahooSkipped = 0;
  let noLinkSkipped = 0;
  let beforeWatcherSkipped = 0;

  for (const o of orders) {
    const link = String(o.link || "").trim();
    if (/\b(z\d{6,14})\b/i.test(link)) {
      yahooSkipped += 1;
      continue;
    }
    const code = extractMercariId(link);
    if (!code) {
      noLinkSkipped += 1;
      continue;
    }
    if (!month && firstAlertDate && o.order_date && String(o.order_date) < firstAlertDate) {
      beforeWatcherSkipped += 1;
      continue;
    }
    if (!mercariOrders.has(code)) {
      mercariOrders.set(code, {
        code,
        date: String(o.order_date || ""),
        items: [],
        buyPrice: 0,
        profit: 0,
        category: String(o.category || ""),
      });
    }
    const g = mercariOrders.get(code);
    g.items.push(o);
    g.buyPrice += Number(o.buy_price || 0);
    g.profit += Number(o.profit || 0);
  }

  const alertsByCode = new Map();
  for (const a of alerts) {
    const k = normCode(a.item_id);
    if (!k) continue;
    const arr = alertsByCode.get(k) || [];
    arr.push(a);
    alertsByCode.set(k, arr);
  }
  const seenByCode = new Map();
  for (const s of seenRows) {
    const k = normCode(s.item_id);
    if (k && !seenByCode.has(k)) seenByCode.set(k, s);
  }

  const sent = [];
  const filtered = [];
  const seenOnly = [];
  const missed = [];
  const watchStats = new Map();

  const ensureWatch = (watchId) => {
    const key = Number(watchId);
    if (!watchStats.has(key)) {
      watchStats.set(key, {
        watchId: key,
        watchName: watchMap.get(key) || (key === 0 ? "⭐VIP Seller" : `Watch #${key}`),
        sentCount: 0,
        filteredCount: 0,
        sentProfit: 0,
      });
    }
    return watchStats.get(key);
  };

  for (const [code, g] of mercariOrders.entries()) {
    const itemAlerts = alertsByCode.get(code) || [];
    const seen = seenByCode.get(code) || null;
    const sentAlert = itemAlerts.find((a) => !isFilteredMode(a.mode));
    const filtAlert = itemAlerts.find((a) => isFilteredMode(a.mode));
    const base = {
      code,
      url: mercariItemUrl(code),
      date: g.date,
      title: g.items.map((x) => x.name || x.package_id || `#${x.id}`).join(" + "),
      buyPrice: Math.round(g.buyPrice),
      profit: Math.round(g.profit),
      category: g.category,
    };

    if (sentAlert) {
      const ws = ensureWatch(sentAlert.watch_id);
      ws.sentCount += 1;
      ws.sentProfit += base.profit;
      const createdSec = Number(sentAlert.created_unix || 0);
      const sentSec = sentAlert.sent_at ? Date.parse(sentAlert.sent_at) / 1000 : 0;
      const lagSec = createdSec > 0 && sentSec > 0 ? Math.max(0, Math.round(sentSec - createdSec)) : null;
      sent.push({
        ...base,
        watchId: Number(sentAlert.watch_id),
        watchName: ws.watchName,
        mode: String(sentAlert.mode || "sent"),
        alertPrice: Number(sentAlert.price || 0),
        sentAt: sentAlert.sent_at || "",
        lagSec,
      });
    } else if (filtAlert) {
      const ws = ensureWatch(filtAlert.watch_id);
      ws.filteredCount += 1;
      const modeStr = String(filtAlert.mode || "");
      filtered.push({
        ...base,
        watchId: Number(filtAlert.watch_id),
        watchName: ws.watchName,
        reason: modeStr.startsWith("filtered:") ? modeStr.slice("filtered:".length) : "",
        alertPrice: Number(filtAlert.price || 0),
        sentAt: filtAlert.sent_at || "",
      });
    } else if (seen) {
      const wid = Number(seen.watch_id || 0);
      seenOnly.push({
        ...base,
        watchId: wid,
        watchName: watchMap.get(wid) || (wid === 0 ? "⭐VIP Seller" : `Watch #${wid}`),
        seenPrice: Number(seen.price || 0),
        seenAt: seen.first_seen_at || "",
      });
    } else {
      missed.push(base);
    }
  }

  const totalMercari = mercariOrders.size;
  const lags = sent.map((x) => x.lagSec).filter((n) => typeof n === "number" && n <= 3600);
  const avgLagSec = lags.length ? Math.round(lags.reduce((a, b) => a + b, 0) / lags.length) : null;
  const caughtAny = sent.length + filtered.length + seenOnly.length;

  return {
    summary: {
      since: firstAlertDate,
      month: month || "all",
      totalMercari,
      yahooSkipped,
      noLinkSkipped,
      beforeWatcherSkipped,
      sentCount: sent.length,
      sentRate: totalMercari ? Math.round((sent.length / totalMercari) * 1000) / 10 : 0,
      sentProfit: sent.reduce((s, x) => s + x.profit, 0),
      avgLagSec,
      filteredCount: filtered.length,
      filteredProfit: filtered.reduce((s, x) => s + x.profit, 0),
      seenOnlyCount: seenOnly.length,
      missedCount: missed.length,
      missedProfit: missed.reduce((s, x) => s + x.profit, 0),
      caughtAnyCount: caughtAny,
      caughtAnyRate: totalMercari ? Math.round((caughtAny / totalMercari) * 1000) / 10 : 0,
    },
    byWatch: [...watchStats.values()].sort((a, b) => b.sentCount - a.sentCount || b.filteredCount - a.filteredCount),
    sent,
    filtered,
    seenOnly,
    missed,
  };
}

export const watcherEffectivenessRoutes = new Hono();

watcherEffectivenessRoutes.get("/watcher/effectiveness", async (c) => {
  const rawMonth = String(c.req.query("month") || "").trim();
  const month = /^\d{4}-\d{2}$/.test(rawMonth) ? rawMonth : "";
  try {
    const db = getDb(c.env);
    const [rangeRes, watchesRes, ordersRes] = await Promise.all([
      db.execute("SELECT MIN(sent_at) as first_alert FROM mercari_alerts"),
      db.execute("SELECT id, name FROM mercari_watches"),
      db.execute({
        sql: month
          ? "SELECT id, package_id, name, order_date, link, buy_price, profit, category FROM items WHERE is_order = 1 AND is_deleted = 0 AND order_date LIKE ? ORDER BY order_date DESC, id DESC LIMIT 500"
          : "SELECT id, package_id, name, order_date, link, buy_price, profit, category FROM items WHERE is_order = 1 AND is_deleted = 0 ORDER BY order_date DESC, id DESC LIMIT 500",
        args: month ? [`${month}%`] : [],
      }),
    ]);

    const firstAlertDate = String(rangeRes.rows[0]?.first_alert || "").slice(0, 10);
    const watchMap = new Map(watchesRes.rows.map((w) => [Number(w.id), String(w.name || "")]));
    watchMap.set(0, "⭐VIP Seller");

    const codes = [
      ...new Set(
        ordersRes.rows
          .filter((o) => month || !firstAlertDate || !o.order_date || String(o.order_date) >= firstAlertDate)
          .map((o) => extractMercariId(o.link))
          .filter(Boolean),
      ),
    ];
    const alerts = [];
    const seenRows = [];
    for (let i = 0; i < codes.length; i += CHUNK_SIZE) {
      const chunk = codes.slice(i, i + CHUNK_SIZE);
      const ph = chunk.map(() => "?").join(",");
      const [aRes, sRes] = await Promise.all([
        db.execute({
          sql: `SELECT id, watch_id, item_id, name, price, created_unix, sent_at, mode FROM mercari_alerts WHERE item_id IN (${ph}) ORDER BY id ASC`,
          args: chunk,
        }),
        db.execute({
          sql: `SELECT watch_id, item_id, price, first_seen_at FROM mercari_seen_items WHERE item_id IN (${ph})`,
          args: chunk,
        }),
      ]);
      alerts.push(...aRes.rows);
      seenRows.push(...sRes.rows);
    }

    const report = computeWatcherEffectiveness({
      orders: ordersRes.rows,
      alerts,
      seenRows,
      watchMap,
      firstAlertDate,
      month,
    });
    return c.json({ ok: true, ...report });
  } catch (err) {
    return c.json({ ok: false, error: err.message || "Không tải được thống kê hiệu quả" }, 500);
  }
});
