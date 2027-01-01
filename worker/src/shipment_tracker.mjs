import { ensureOnce, getDb } from "./db.mjs";
import { escapeTelegramHtml as escTg } from "./format_utils.mjs";
import { extractTrackingCode, normalizeProductLink, resolveTrackingHref } from "./order_utils.mjs";
import {
  checkTrackingStatus,
  classifyShippingStage,
  isJapanQuietHour,
  shouldNotifyShippingStage,
} from "./shipment_parsers.mjs";
import { tgApiNoRetry } from "./telegram.mjs";

const DEFAULT_DELIVERY_GROUP_ID = "7818712996";
const MAX_ORDERS_PER_RUN = 8;

const TRACKING_COLUMNS = [
  ["notified_delivered_at", "TEXT"],
  ["tracking_carrier", "TEXT"],
  ["tracking_status", "TEXT"],
  ["tracking_updated_at", "TEXT"],
  ["tracking_checked_at", "TEXT"],
  ["tracking_notified_status", "TEXT"],
];

export {
  checkTrackingStatus,
  classifyShippingStage,
  isJapanQuietHour,
  parseEcoMercariHtml,
  parseJapanPostHtml,
  parseSagawaHtml,
  parseTrackingInput,
  parseYamatoHtml,
  shouldNotifyShippingStage,
} from "./shipment_parsers.mjs";

function formatShortProductLink(rawLink) {
  const norm = normalizeProductLink(rawLink || "");
  if (!norm) return "";
  if (!/^https?:\/\//i.test(norm)) return escTg(norm);
  let href = norm;
  let label = norm.replace(/^https?:\/\/(www\.)?/i, "");
  const mercariItem = norm.match(/^https?:\/\/jp\.mercari\.com\/item\/(m\d+)/i);
  const mercariShop = norm.match(/^https?:\/\/jp\.mercari\.com\/shops\/product\/([A-Za-z0-9_-]+)/i);
  const yahooItem = norm.match(/^https?:\/\/paypayfleamarket\.yahoo\.co\.jp\/item\/(z\d+)/i);
  if (mercariItem) {
    const id = mercariItem[1].toLowerCase();
    href = `https://jp.mercari.com/item/${id}`;
    label = `Mercari · ${id}`;
  } else if (mercariShop) {
    const id = mercariShop[1];
    href = `https://jp.mercari.com/shops/product/${id}`;
    label = `Mercari Shops · ${id}`;
  } else if (yahooItem) {
    const id = yahooItem[1].toLowerCase();
    href = `https://paypayfleamarket.yahoo.co.jp/item/${id}`;
    label = `Yahoo Furima · ${id}`;
  } else {
    const noQuery = label.split("?")[0];
    label = noQuery.length > 42 ? `${noQuery.slice(0, 26)}…${noQuery.slice(-12)}` : noQuery;
  }
  return `<a href="${escTg(href)}">${escTg(label)}</a>`;
}

/** Ensure tracking columns exist on the items table once per isolate using 1 PRAGMA check. */
export async function ensureTrackingColumns(db) {
  await ensureOnce(db, "tracking_cols", async () => {
    let existing = null;
    try {
      const { rows } = await db.execute("PRAGMA table_info(items)");
      if (Array.isArray(rows) && rows.length) {
        existing = new Set(rows.map((r) => String(r.name || "").toLowerCase()));
      }
    } catch {}
    for (const [name, type] of TRACKING_COLUMNS) {
      if (existing && existing.has(name)) continue;
      try {
        await db.execute(`ALTER TABLE items ADD COLUMN ${name} ${type}`);
      } catch {}
    }
  });
}

/** Check active orders across Yamato, JP Post, and Sagawa; persist status and alert Telegram only on abnormal or delivered states. */
export async function checkDeliveredShipments(
  env,
  hasBudget = () => true,
  { fetchImpl = fetch, nowMs = Date.now(), sendTelegram = tgApiNoRetry } = {},
) {
  if (isJapanQuietHour(nowMs)) return { checked: 0, changed: 0, delivered: 0, skipped: "quiet_hour" };
  if (!env.TELEGRAM_BOT_TOKEN) return { checked: 0, changed: 0, delivered: 0, skipped: "no_token" };
  const chatId = String(env.DELIVERY_GROUP_CHAT_ID || DEFAULT_DELIVERY_GROUP_ID);
  const db = getDb(env);
  await ensureTrackingColumns(db);

  const { rows } = await db.execute({
    sql: `SELECT id, package_id, name, mvd, link, tracking_carrier, tracking_status, tracking_notified_status
          FROM items
          WHERE is_order = 1
            AND is_deleted = 0
            AND status = 'ORDERED'
            AND merged_from_id IS NULL
            AND mvd IS NOT NULL
            AND TRIM(mvd) != ''
            AND notified_delivered_at IS NULL
          ORDER BY COALESCE(tracking_checked_at, '') ASC, id ASC
          LIMIT ?`,
    args: [MAX_ORDERS_PER_RUN],
  });

  const byMvd = new Map();
  for (const r of rows) {
    const mvd = String(r.mvd || "").trim();
    if (!mvd) continue;
    if (!byMvd.has(mvd)) byMvd.set(mvd, []);
    byMvd.get(mvd).push(r);
  }

  let checked = 0;
  let changedCount = 0;
  let deliveredCount = 0;
  let budgetExhausted = false;
  const updates = [];
  const checkedAt = new Date(nowMs).toISOString();
  const budgetedFetch = async (...args) => {
    if (!hasBudget()) {
      budgetExhausted = true;
      throw new Error("subrequest_budget_exhausted");
    }
    return fetchImpl(...args);
  };

  for (const [mvd, group] of byMvd.entries()) {
    if (budgetExhausted) break;
    let status;
    try {
      status = await checkTrackingStatus(mvd, { fetchImpl: budgetedFetch });
    } catch {
      status = null;
    }
    if (budgetExhausted) break;
    checked += 1;
    for (const order of group) {
      updates.push({
        sql: "UPDATE items SET tracking_checked_at = ? WHERE id = ?",
        args: [checkedAt, order.id],
      });
    }
    if (!status || !status.found || !status.statusText) continue;

    const prevSaved = String(group[0].tracking_status ?? "").trim();
    const prevNotified = String(group[0].tracking_notified_status ?? "").trim();
    const stage = classifyShippingStage(status.statusText, status.delivered);
    const shouldAlert = shouldNotifyShippingStage(stage);

    if (!shouldAlert) {
      const needsSync = group.some(
        (o) => String(o.tracking_status ?? "").trim() !== status.statusText || String(o.tracking_carrier ?? "") !== status.carrier,
      );
      if (needsSync) {
        for (const order of group) {
          updates.push({
            sql: `UPDATE items
                  SET tracking_carrier = ?, tracking_status = ?, tracking_updated_at = ?, tracking_checked_at = ?
                  WHERE id = ?`,
            args: [status.carrier, status.statusText, checkedAt, checkedAt, order.id],
          });
        }
      }
      continue;
    }

    if (status.statusText === prevNotified && !status.delivered) continue;

    const titleList = group.map((o) => o.name || o.package_id || `#${o.id}`).join(" + ");
    const prevDisplay = prevSaved || prevNotified;
    const transition = prevDisplay && prevDisplay !== status.statusText
      ? `${escTg(prevDisplay)} → <b>${escTg(status.statusText)}</b>`
      : `<b>${escTg(status.statusText)}</b>`;
    const dateSuffix = status.latestDate ? ` (${escTg(status.latestDate)})` : "";
    const statusIcon = status.delivered ? "📦" : stage.icon;
    const mvdCode = extractTrackingCode(mvd) || mvd;
    const mvdHref = resolveTrackingHref(mvd, status.carrier);
    const mvdHtml = mvdHref
      ? `<a href="${escTg(mvdHref)}">${escTg(mvdCode)}</a>`
      : `<code>${escTg(mvdCode)}</code>`;
    const lines = [
      `${statusIcon} ${transition}${dateSuffix}`,
      `🏷 <b>${escTg(titleList)}</b>`,
      `🚚 MVD: ${mvdHtml}`,
    ];
    const shortLink = formatShortProductLink(group[0].link);
    if (shortLink) lines.push(`🔗 ${shortLink}`);

    if (!hasBudget()) break;
    const res = await sendTelegram(env, "sendMessage", {
      chat_id: chatId,
      text: lines.join("\n"),
      parse_mode: "HTML",
      disable_web_page_preview: true,
    });
    if (res?.ok) {
      changedCount += 1;
      if (status.delivered) deliveredCount += 1;
      const deliveredAtIso = status.delivered ? parseCarrierDateToIso(status.latestDate, nowMs, checkedAt) : null;
      for (const order of group) {
        updates.push({
          sql: `UPDATE items
                SET tracking_carrier = ?, tracking_status = ?, tracking_notified_status = ?,
                    tracking_updated_at = ?, tracking_checked_at = ?,
                    notified_delivered_at = CASE WHEN ? = 1 THEN COALESCE(notified_delivered_at, ?) ELSE notified_delivered_at END
                WHERE id = ?`,
          args: [
            status.carrier,
            status.statusText,
            status.statusText,
            checkedAt,
            checkedAt,
            status.delivered ? 1 : 0,
            deliveredAtIso,
            order.id,
          ],
        });
      }
    }
  }
  if (updates.length) await db.batch(updates);
  return { checked, changed: changedCount, delivered: deliveredCount };
}

function parseCarrierDateToIso(rawDate, nowMs, fallbackIso) {
  const s = String(rawDate || "").trim();
  if (!s) return fallbackIso;
  const full = s.match(/(\d{4})[\/\-](\d{1,2})[\/\-](\d{1,2})(?:\s+(\d{1,2}):(\d{2}))?/);
  if (full) {
    const iso = `${full[1]}-${full[2].padStart(2, "0")}-${full[3].padStart(2, "0")}T${(full[4] || "00").padStart(2, "0")}:${(full[5] || "00").padStart(2, "0")}:00+09:00`;
    return Number.isFinite(Date.parse(iso)) ? iso : fallbackIso;
  }
  const md = s.match(/(\d{1,2})[\/月](\d{1,2})日?(?:\s+(\d{1,2}):(\d{2}))?/);
  if (md) {
    const jstNow = new Date(nowMs + 9 * 3600 * 1000);
    let year = jstNow.getUTCFullYear();
    const build = (y) =>
      `${y}-${md[1].padStart(2, "0")}-${md[2].padStart(2, "0")}T${(md[3] || "00").padStart(2, "0")}:${(md[4] || "00").padStart(2, "0")}:00+09:00`;
    let iso = build(year);
    const parsedMs = Date.parse(iso);
    if (!Number.isFinite(parsedMs)) return fallbackIso;
    if (parsedMs - nowMs > 15 * 86400 * 1000) iso = build(year - 1);
    return Number.isFinite(Date.parse(iso)) ? iso : fallbackIso;
  }
  return fallbackIso;
}

/** Query carrier status on demand for one order, persist to DB, and return latest state. */
export async function refreshOrderTracking(
  env,
  orderId,
  mvdOverride = "",
  { fetchImpl = fetch, nowMs = Date.now() } = {},
) {
  const db = getDb(env);
  await ensureTrackingColumns(db);
  const { rows } = await db.execute({
    sql: "SELECT id, mvd, tracking_carrier, tracking_status, tracking_updated_at, notified_delivered_at FROM items WHERE id = ? AND is_order = 1 AND is_deleted = 0",
    args: [orderId],
  });
  const order = rows[0];
  if (!order) return { ok: false, error: "Order not found", status: 404 };

  const mvd = String(mvdOverride || order.mvd || "").trim();
  if (!mvd) return { ok: false, error: "Chưa có mã vận đơn (MVD)", status: 400 };

  const status = await checkTrackingStatus(mvd, { fetchImpl });
  const checkedAt = new Date(nowMs).toISOString();
  if (!status.found || !status.statusText) {
    return {
      ok: true,
      found: false,
      carrier: status.carrier || null,
      statusText: "",
      latestDate: "",
      delivered: false,
      tracking_updated_at: checkedAt,
      notified_delivered_at: order.notified_delivered_at || null,
    };
  }

  const deliveredIso = status.delivered ? parseCarrierDateToIso(status.latestDate, nowMs, checkedAt) : null;
  const savedMvd = String(order.mvd || "").trim();
  if (mvd !== savedMvd) {
    return {
      ok: true,
      found: true,
      persisted: false,
      carrier: status.carrier,
      statusText: status.statusText,
      latestDate: status.latestDate,
      delivered: Boolean(status.delivered),
      stage: classifyShippingStage(status.statusText, status.delivered),
      tracking_updated_at: checkedAt,
      notified_delivered_at: deliveredIso,
    };
  }

  await db.execute({
    sql: `UPDATE items
          SET tracking_carrier = ?, tracking_status = ?, tracking_updated_at = ?, tracking_checked_at = ?,
              tracking_notified_status = COALESCE(tracking_notified_status, ''),
              notified_delivered_at = CASE WHEN ? = 1 THEN COALESCE(notified_delivered_at, ?) ELSE notified_delivered_at END
          WHERE is_order = 1 AND is_deleted = 0 AND (id = ? OR TRIM(mvd) = ?)`,
    args: [status.carrier, status.statusText, checkedAt, checkedAt, status.delivered ? 1 : 0, deliveredIso, order.id, mvd],
  });

  return {
    ok: true,
    found: true,
    carrier: status.carrier,
    statusText: status.statusText,
    latestDate: status.latestDate,
    delivered: Boolean(status.delivered),
    stage: classifyShippingStage(status.statusText, status.delivered),
    tracking_updated_at: checkedAt,
    notified_delivered_at: order.notified_delivered_at || deliveredIso,
  };
}
