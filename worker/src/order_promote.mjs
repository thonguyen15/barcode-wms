import { ensureOnce } from "./db.mjs";
import { detectCategory, nowISO } from "./items_common.mjs";
import { ensureNotionColumns } from "./notion_sync.mjs";
import { UNMERGEABLE_STATUSES } from "./order_merge.mjs";
import { isMvdMatch, normalizeProductLink, parseAndNormalizeDate, resolveShipFee } from "./order_utils.mjs";
import { ensureTrackingColumns } from "./shipment_tracker.mjs";

/** Ensure promoted_from_arrived column exists on items once per isolate. */
export async function ensureOrderPromoteColumns(db) {
  await ensureOnce(db, "order_promote_cols", async () => {
    let existing = null;
    try {
      const { rows } = await db.execute("PRAGMA table_info(items)");
      if (Array.isArray(rows) && rows.length) {
        existing = new Set(rows.map((r) => String(r.name || "").toLowerCase()));
      }
    } catch {}
    if (existing && existing.has("promoted_from_arrived")) return;
    try {
      await db.execute("ALTER TABLE items ADD COLUMN promoted_from_arrived INTEGER NOT NULL DEFAULT 0");
    } catch {}
  });
}

/** Find active calendar orders sharing the same MVD, prioritizing already-merged siblings. */
export async function findSiblingOrdersByMvd(db, mvd) {
  const cleanMvd = String(mvd || "").trim();
  if (!cleanMvd) return [];
  const { rows } = await db.execute(
    `SELECT id, name, order_date, link, mvd, buy_price, sold_price, ship_fee, status, category,
            tracking_carrier, tracking_status, tracking_notified_status,
            tracking_updated_at, tracking_checked_at, notified_delivered_at
     FROM items
     WHERE is_order = 1 AND is_deleted = 0 AND mvd IS NOT NULL AND TRIM(mvd) != ''
     ORDER BY CASE WHEN status != 'ORDERED' THEN 0 ELSE 1 END, order_date DESC, id DESC
     LIMIT 400`,
  );
  return rows
    .filter((o) => isMvdMatch(o.mvd, cleanMvd))
    .map((o) => ({ ...o, link: normalizeProductLink(o.link || "") }));
}

function parseOptionalNumber(val) {
  if (val === undefined || val === null || String(val).trim() === "") return null;
  const n = parseFloat(val);
  return Number.isFinite(n) ? n : null;
}

/** Promote an unmerged arrived physical item in-place into a CHECKED calendar order. */
export async function promoteArrivedToOrder(env, db, arrived, body, actor) {
  await Promise.all([ensureOrderPromoteColumns(db), ensureTrackingColumns(db)]);
  const siblings = arrived.mvd ? await findSiblingOrdersByMvd(db, arrived.mvd) : [];
  const sibling =
    (body.sibling_order_id ? siblings.find((s) => Number(s.id) === Number(body.sibling_order_id)) : null) ||
    siblings[0] ||
    null;

  const orderDate = parseAndNormalizeDate(body.order_date || sibling?.order_date || "");
  const link = normalizeProductLink(body.link || arrived.link || sibling?.link || "");
  const explicitCat = String(body.category || "").trim();
  const category = explicitCat || arrived.category || (await detectCategory(env, arrived.name));
  const buyPrice = parseOptionalNumber(body.buy_price) ?? 0;
  const soldPrice = parseOptionalNumber(body.sold_price) ?? 0;
  const shipFeeInput = parseOptionalNumber(body.ship_fee);
  const shipFee = shipFeeInput !== null && shipFeeInput >= 0 ? shipFeeInput : await resolveShipFee(db, arrived.name);
  const profit = soldPrice * 0.9 - buyPrice - shipFee;
  const t = nowISO();

  await db.batch([
    {
      sql: `
        UPDATE items
        SET
          is_order = 1,
          promoted_from_arrived = 1,
          order_date = ?,
          buy_price = ?,
          sold_price = ?,
          ship_fee = ?,
          profit = ?,
          link = ?,
          category = ?,
          status = 'CHECKED',
          tracking_carrier = COALESCE(NULLIF(tracking_carrier, ''), ?),
          tracking_status = COALESCE(NULLIF(tracking_status, ''), ?),
          tracking_notified_status = COALESCE(NULLIF(tracking_notified_status, ''), ?),
          tracking_updated_at = COALESCE(NULLIF(tracking_updated_at, ''), ?),
          tracking_checked_at = COALESCE(NULLIF(tracking_checked_at, ''), ?),
          notified_delivered_at = COALESCE(NULLIF(notified_delivered_at, ''), ?),
          updated_at = ?
        WHERE id = ? AND is_order = 0 AND is_deleted = 0
      `,
      args: [
        orderDate,
        buyPrice,
        soldPrice,
        shipFee,
        profit,
        link,
        category,
        sibling?.tracking_carrier || null,
        sibling?.tracking_status || null,
        sibling?.tracking_notified_status || null,
        sibling?.tracking_updated_at || null,
        sibling?.tracking_checked_at || null,
        sibling?.notified_delivered_at || null,
        t,
        arrived.id,
      ],
    },
    {
      sql: "INSERT INTO status_logs(item_id, from_status, to_status, actor, created_at) VALUES(?, ?, 'CHECKED', ?, ?)",
      args: [arrived.id, arrived.status || "CREATED", actor, t],
    },
  ]);

  return {
    orderId: Number(arrived.id),
    orderDate,
    status: "CHECKED",
    link,
    category,
    buyPrice,
    soldPrice,
    shipFee,
    profit,
    siblingOrderId: sibling ? Number(sibling.id) : null,
    hasTelegram: Boolean(arrived.tg_chat_id && arrived.tg_msg_id),
  };
}

/** Revert a promoted calendar order back to an unmerged arrived warehouse item without deleting it. */
export async function unpromoteOrderToArrived(db, order, actor) {
  await Promise.all([ensureOrderPromoteColumns(db), ensureNotionColumns(db)]);
  if (Number(order.is_order || 0) !== 1 || Number(order.promoted_from_arrived || 0) !== 1) {
    return { ok: false, httpStatus: 400, error: "Đơn này không phải item được thêm từ hàng về" };
  }
  if (!UNMERGEABLE_STATUSES.has(order.status)) {
    return { ok: false, httpStatus: 400, error: `Không thể đưa về chờ đối chiếu khi đang ở trạng thái ${order.status}` };
  }
  const t = nowISO();
  const prevNotionPageId = String(order.notion_page_id || "").trim();

  await db.batch([
    {
      sql: `
        UPDATE items
        SET
          is_order = 0,
          promoted_from_arrived = 0,
          order_date = NULL,
          buy_price = 0,
          sold_price = 0,
          ship_fee = 0,
          profit = 0,
          link = '',
          status = 'CREATED',
          notion_page_id = NULL,
          updated_at = ?
        WHERE id = ?
      `,
      args: [t, order.id],
    },
    {
      sql: "INSERT INTO status_logs(item_id, from_status, to_status, actor, created_at) VALUES(?, ?, 'CREATED', ?, ?)",
      args: [order.id, order.status, actor, t],
    },
  ]);

  return {
    ok: true,
    itemId: Number(order.id),
    prevNotionPageId,
    hasTelegram: Boolean(order.tg_chat_id && order.tg_msg_id),
  };
}
