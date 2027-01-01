import { Hono } from "hono";
import { requireAdmin, requireAuth } from "../auth.mjs";
import { getDb } from "../db.mjs";
import { detectCategory, genToken, nextPackageId, nowISO } from "../items_common.mjs";
import { ensureOrderMergeColumns, executeOrderMerge, executeOrderUnmerge, UNMERGEABLE_STATUSES } from "../order_merge.mjs";
import {
  ensureOrderPromoteColumns,
  findSiblingOrdersByMvd,
  promoteArrivedToOrder,
  unpromoteOrderToArrived,
} from "../order_promote.mjs";
import { archiveNotionPageById, syncOrderToNotion } from "../notion_sync.mjs";
import { extractProductCode, extractTrackingCode, normalizeProductLink, parseAndNormalizeDate, resolveShipFee } from "../order_utils.mjs";
import { ensureTrackingColumns, refreshOrderTracking } from "../shipment_tracker.mjs";
import {
  resyncWarehouseItemMvdMatch,
  resyncWarehouseItemsByMvd,
  syncMatchedWarehouseItemsByMvd,
  syncTelegramButtons,
} from "../tg_sync.mjs";

function orderProfit(order) {
  return (order.sold_price || 0) * 0.9 - (order.buy_price || 0) - (order.ship_fee || 0);
}

export const orderRoutes = new Hono()
  .get("/orders", requireAuth, requireAdmin, async (c) => {
    try {
      const month = c.req.query("month");
      let sql = "SELECT * FROM items WHERE is_order = 1 AND is_deleted = 0";
      const args = [];
      if (month) {
        sql += " AND order_date LIKE ?";
        args.push(`${month}%`);
      }
      sql += " ORDER BY order_date ASC, id ASC";
      const db = getDb(c.env);
      await ensureOrderPromoteColumns(db);
      const { rows } = await db.execute({ sql, args });
      return c.json({
        rows: rows.map((r) => (r.link ? { ...r, link: normalizeProductLink(r.link) } : r)),
      });
    } catch (e) {
      console.error("Get orders failed:", e);
      return c.json({ error: e.message || "Failed to get orders" }, 500);
    }
  })
  .get("/orders/search", requireAuth, requireAdmin, async (c) => {
    try {
      const rawQ = String(c.req.query("q") || "").trim();
      if (!rawQ) return c.json({ rows: [] });
      const parsedLimit = Number(c.req.query("limit"));
      const safeLimit = Math.max(1, Math.min(50, Number.isFinite(parsedLimit) && parsedLimit > 0 ? Math.floor(parsedLimit) : 30));
      const db = getDb(c.env);
      await Promise.all([ensureOrderPromoteColumns(db), ensureTrackingColumns(db)]);

      const clauses = [];
      const args = [];
      const strippedId = rawQ.replace(/^#/, "");
      if (/^\d+$/.test(strippedId)) {
        clauses.push("id = ?");
        args.push(Number(strippedId));
      }
      const tokens = new Set([rawQ]);
      const prodCode = extractProductCode(rawQ);
      if (prodCode) tokens.add(prodCode);
      const trackCode = extractTrackingCode(rawQ);
      if (trackCode && trackCode !== rawQ) tokens.add(trackCode);

      for (const tok of tokens) {
        const like = `%${tok.toLowerCase()}%`;
        clauses.push(
          "(LOWER(COALESCE(package_id, '')) LIKE ? OR LOWER(COALESCE(serial_clean, '')) LIKE ? OR LOWER(COALESCE(serial_raw, '')) LIKE ? OR LOWER(COALESCE(mvd, '')) LIKE ? OR LOWER(COALESCE(link, '')) LIKE ? OR LOWER(COALESCE(name, '')) LIKE ?)",
        );
        args.push(like, like, like, like, like, like);
      }
      const { rows } = await db.execute({
        sql: `SELECT * FROM items
              WHERE is_deleted = 0 AND (${clauses.join(" OR ")})
              ORDER BY is_order DESC, COALESCE(order_date, created_at) DESC, id DESC
              LIMIT ${safeLimit}`,
        args,
      });
      return c.json({
        rows: rows.map((r) => (r.link ? { ...r, link: normalizeProductLink(r.link) } : r)),
      });
    } catch (e) {
      console.error("Search orders failed:", e);
      return c.json({ error: e.message || "Failed to search orders" }, 500);
    }
  })
  .get("/orders/pending", requireAuth, requireAdmin, async (c) => {
    try {
      const db = getDb(c.env);
      const { rows } = await db.execute(
        "SELECT * FROM items WHERE is_order = 1 AND is_deleted = 0 AND status = 'ORDERED' ORDER BY order_date DESC, id DESC LIMIT 500",
      );
      return c.json({ rows });
    } catch (e) {
      console.error("Get pending orders failed:", e);
      return c.json({ error: e.message || "Failed to get pending orders" }, 500);
    }
  })
  .post("/orders", requireAuth, requireAdmin, async (c) => {
    try {
      const body = await c.req.json().catch(() => ({}));
      const name = String(body.name ?? "").trim();
      const parsedBuy = parseFloat(body.buy_price ?? 0);
      const buy_price = Number.isFinite(parsedBuy) ? parsedBuy : 0;
      const parsedSold = parseFloat(body.sold_price ?? 0);
      const sold_price = Number.isFinite(parsedSold) ? parsedSold : 0;
      const link = normalizeProductLink(body.link ?? "");
      const note = String(body.note ?? "no").trim();
      const mvd = String(body.mvd ?? "").trim();

      if (!name) return c.json({ error: "Product name is required" }, 400);

      const order_date = parseAndNormalizeDate(body.order_date);
      const env = c.env;
      const db = getDb(env);
      const parsedShip = parseFloat(body.ship_fee);
      const ship_fee = Number.isFinite(parsedShip) && parsedShip !== 0 ? parsedShip : await resolveShipFee(db, name);
      const package_id = await nextPackageId(env);
      const token = genToken();
      const t = nowISO();
      const profit = sold_price * 0.9 - buy_price - ship_fee;

      const explicitCat = String(body.category ?? "").trim();
      const resolvedCategory = explicitCat || (await detectCategory(env, name));

      const rs = await db.execute({
        sql: `
          INSERT INTO items (
            package_id, token, name, buy_price, sold_price, ship_fee, profit, link, is_order, order_date, note,
            status, inventory_status, created_at, updated_at, is_deleted, created_by, category, mvd
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, 'ORDERED', 'UNKNOWN', ?, ?, 0, ?, ?, ?)
        `,
        args: [
          package_id, token, name, buy_price, sold_price, ship_fee, profit, link, order_date, note,
          t, t, c.get("user"), resolvedCategory, mvd,
        ],
      });
      const newOrderId = Number(rs.lastInsertRowid);

      if (mvd) {
        c.executionCtx.waitUntil(
          syncMatchedWarehouseItemsByMvd(env, mvd, link, { orderCategory: resolvedCategory, orderStatus: "ORDERED" }),
        );
      }
      if (newOrderId) {
        c.executionCtx.waitUntil(syncOrderToNotion(env, newOrderId));
      }
      return c.json({ ok: true, id: newOrderId, package_id, token, profit, ship_fee, mvd });
    } catch (e) {
      console.error("Create order failed:", e);
      return c.json({ error: e.message || "Failed to create order" }, 500);
    }
  })
  .get("/orders/unmerged-arrived", requireAuth, requireAdmin, async (c) => {
    try {
      const db = getDb(c.env);
      const { rows } = await db.execute(
        "SELECT * FROM items WHERE is_order = 0 AND is_deleted = 0 AND status IN ('CREATED', 'WAIT', 'CHECKED') ORDER BY datetime(updated_at) DESC",
      );
      return c.json({ rows });
    } catch (e) {
      console.error("Get unmerged items failed:", e);
      return c.json({ error: e.message || "Failed to get unmerged items" }, 500);
    }
  })
  .get("/orders/by-mvd", requireAuth, requireAdmin, async (c) => {
    try {
      const mvd = String(c.req.query("mvd") || "").trim();
      if (!mvd) return c.json({ rows: [] });
      const db = getDb(c.env);
      await Promise.all([ensureOrderPromoteColumns(db), ensureTrackingColumns(db)]);
      const rows = await findSiblingOrdersByMvd(db, mvd);
      return c.json({ rows });
    } catch (e) {
      console.error("Get orders by MVD failed:", e);
      return c.json({ error: e.message || "Failed to lookup orders by MVD" }, 500);
    }
  })
  .post("/orders/promote-arrived", requireAuth, requireAdmin, async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const arrivedId = Number(body.arrived_item_id || 0);
    if (!arrivedId) return c.json({ error: "Missing arrived_item_id" }, 400);
    try {
      const db = getDb(c.env);
      const { rows } = await db.execute({
        sql: "SELECT * FROM items WHERE id = ? AND is_order = 0 AND is_deleted = 0",
        args: [arrivedId],
      });
      const arrived = rows[0];
      if (!arrived) return c.json({ error: "Arrived physical item not found" }, 404);
      const actor = c.get("user") || "admin";
      const result = await promoteArrivedToOrder(c.env, db, arrived, body, actor);
      if (result.hasTelegram) {
        c.executionCtx.waitUntil(syncTelegramButtons(c.env, result.orderId));
      }
      c.executionCtx.waitUntil(syncOrderToNotion(c.env, result.orderId));
      return c.json({
        ok: true,
        order_id: result.orderId,
        order_date: result.orderDate,
        status: result.status,
        link: result.link,
        category: result.category,
        buy_price: result.buyPrice,
        sold_price: result.soldPrice,
        ship_fee: result.shipFee,
        profit: result.profit,
        sibling_order_id: result.siblingOrderId,
      });
    } catch (e) {
      console.error("Promote arrived failed:", e);
      return c.json({ error: e.message || "Promote failed" }, 500);
    }
  })
  .post("/orders/unpromote", requireAuth, requireAdmin, async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const orderId = Number(body.order_id || 0);
    if (!orderId) return c.json({ error: "Missing order_id" }, 400);
    try {
      const db = getDb(c.env);
      await ensureOrderPromoteColumns(db);
      const { rows } = await db.execute({
        sql: "SELECT * FROM items WHERE id = ? AND is_order = 1 AND is_deleted = 0",
        args: [orderId],
      });
      const order = rows[0];
      if (!order) return c.json({ error: "Order not found" }, 404);
      const actor = c.get("user") || "admin";
      const result = await unpromoteOrderToArrived(db, order, actor);
      if (!result.ok) return c.json({ error: result.error }, result.httpStatus || 400);
      if (result.prevNotionPageId) {
        c.executionCtx.waitUntil(archiveNotionPageById(c.env, result.prevNotionPageId));
      }
      c.executionCtx.waitUntil(
        resyncWarehouseItemMvdMatch(c.env, result.itemId, actor).then(() =>
          result.hasTelegram ? syncTelegramButtons(c.env, result.itemId) : null,
        ),
      );
      return c.json({ ok: true, item_id: result.itemId });
    } catch (e) {
      console.error("Unpromote failed:", e);
      return c.json({ error: e.message || "Unpromote failed" }, 500);
    }
  })
  .post("/orders/merge", requireAuth, requireAdmin, async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const { order_id, arrived_item_id } = body;
    if (!order_id || !arrived_item_id) return c.json({ error: "Missing order_id or arrived_item_id" }, 400);

    try {
      const db = getDb(c.env);
      await ensureOrderMergeColumns(db);
      const { rows: orderRows } = await db.execute({
        sql: "SELECT * FROM items WHERE id = ? AND is_order = 1 AND is_deleted = 0",
        args: [order_id],
      });
      const { rows: arrivedRows } = await db.execute({
        sql: "SELECT * FROM items WHERE id = ? AND is_order = 0 AND is_deleted = 0",
        args: [arrived_item_id],
      });
      const order = orderRows[0];
      const arrived = arrivedRows[0];

      if (!order) return c.json({ error: "Calendar order not found" }, 404);
      if (order.status !== "ORDERED") return c.json({ error: "Calendar order is already merged" }, 400);
      if (!arrived) return c.json({ error: "Arrived physical item not found" }, 404);
      if (arrived.merged_from_id && Number(arrived.merged_from_id) !== Number(order.id)) {
        return c.json({ error: "Arrived physical item is already merged" }, 400);
      }

      const actor = c.get("user") || "admin";
      const merged = await executeOrderMerge(c.env, db, order, arrived, actor, { statusOverride: "CHECKED" });

      if (merged.hasTelegram) {
        c.executionCtx.waitUntil(syncTelegramButtons(c.env, order.id));
      }
      const mergedMvd = String(order.mvd || arrived.mvd || "").trim();
      if (mergedMvd) {
        c.executionCtx.waitUntil(resyncWarehouseItemsByMvd(c.env, mergedMvd));
      }
      c.executionCtx.waitUntil(syncOrderToNotion(c.env, order.id));

      return c.json({ ok: true, merged_order_id: merged.mergedOrderId, status: merged.mergedStatus });
    } catch (e) {
      console.error("Merge failed:", e);
      return c.json({ error: e.message || "Merge failed" }, 500);
    }
  })
  .post("/orders/unmerge", requireAuth, requireAdmin, async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const { order_id } = body;
    if (!order_id) return c.json({ error: "Missing order_id" }, 400);

    try {
      const db = getDb(c.env);
      await ensureOrderMergeColumns(db);
      const { rows } = await db.execute({
        sql: "SELECT * FROM items WHERE id = ? AND is_order = 1 AND is_deleted = 0",
        args: [order_id],
      });
      const order = rows[0];
      if (!order) return c.json({ error: "Order not found" }, 404);
      if (!UNMERGEABLE_STATUSES.has(order.status) || !order.merged_from_id) {
        return c.json({ error: "Order is not currently merged with a package" }, 400);
      }

      const actor = c.get("user") || "admin";
      const { rows: physicalRows } = await db.execute({
        sql: "SELECT * FROM items WHERE id = ? AND is_order = 0 AND is_deleted = 1",
        args: [order.merged_from_id],
      });
      const physicalItem = physicalRows[0];
      const result = await executeOrderUnmerge(db, order, physicalItem, actor);

      if (result.hasTelegram && result.physicalItemId) {
        c.executionCtx.waitUntil(syncTelegramButtons(c.env, result.physicalItemId));
      }
      const unmergedMvd = String(order.original_order_mvd || order.mvd || "").trim();
      if (unmergedMvd) {
        c.executionCtx.waitUntil(
          syncMatchedWarehouseItemsByMvd(c.env, unmergedMvd, normalizeProductLink(order.link || ""), {
            orderCategory: order.original_order_category || order.category || "",
            orderStatus: "ORDERED",
          }),
        );
      }
      c.executionCtx.waitUntil(syncOrderToNotion(c.env, order.id));

      return c.json({ ok: true, unmerged_order_id: result.unmergedOrderId });
    } catch (e) {
      console.error("Unmerge failed:", e);
      return c.json({ error: e.message || "Unmerge failed" }, 500);
    }
  })
  .put("/orders/:id", requireAuth, requireAdmin, async (c) => {
    const id = c.req.param("id");
    try {
      const body = await c.req.json().catch(() => ({}));
      const db = getDb(c.env);
      await ensureTrackingColumns(db);
      const { rows } = await db.execute({
        sql: "SELECT * FROM items WHERE id = ? AND is_order = 1 AND is_deleted = 0",
        args: [id],
      });
      const order = rows[0];
      if (!order) return c.json({ error: "Order not found" }, 404);

      const num = (v, fallback) => {
        if (v === undefined || v === null || String(v).trim() === "") return fallback;
        const n = parseFloat(v);
        return Number.isFinite(n) ? n : fallback;
      };
      const name = body.name !== undefined ? String(body.name).trim() : order.name;
      const link = body.link !== undefined ? normalizeProductLink(body.link) : normalizeProductLink(order.link);
      const buyPrice = num(body.buy_price, order.buy_price || 0);
      const soldPrice = num(body.sold_price, order.sold_price || 0);
      const shipFee = num(body.ship_fee, order.ship_fee || 0);
      const note = body.note !== undefined ? String(body.note).trim() : order.note;
      const orderDate = body.order_date !== undefined ? parseAndNormalizeDate(body.order_date) : order.order_date;
      const status = body.status !== undefined ? String(body.status).trim() : order.status;
      const mvd = body.mvd !== undefined ? String(body.mvd).trim() : String(order.mvd || "");
      const explicitCategory = body.category !== undefined ? String(body.category).trim() : "";
      const category =
        explicitCategory ||
        (name !== order.name ? await detectCategory(c.env, name) : order.category || (await detectCategory(c.env, name)));
      const mvdChanged = mvd !== String(order.mvd || "").trim();
      const profit = soldPrice * 0.9 - buyPrice - shipFee;
      const t = nowISO();

      const stmts = [
        {
          sql: `UPDATE items
                SET name = ?, link = ?, buy_price = ?, sold_price = ?, ship_fee = ?, profit = ?,
                    note = ?, order_date = ?, status = ?, mvd = ?, category = ?, updated_at = ?
                WHERE id = ?`,
          args: [name, link, buyPrice, soldPrice, shipFee, profit, note, orderDate, status, mvd, category, t, id],
        },
      ];
      if (mvdChanged) {
        stmts.push({
          sql: `UPDATE items
                SET tracking_carrier = NULL, tracking_status = NULL, tracking_notified_status = NULL,
                    tracking_updated_at = NULL, tracking_checked_at = NULL, notified_delivered_at = NULL
                WHERE id = ?`,
          args: [id],
        });
      }
      if (status !== order.status) {
        stmts.push({
          sql: "INSERT INTO status_logs(item_id, from_status, to_status, actor, created_at) VALUES(?, ?, ?, ?, ?)",
          args: [id, order.status, status, c.get("user") || "admin", t],
        });
      }
      await db.batch(stmts);
      if (mvdChanged && order.mvd) {
        c.executionCtx.waitUntil(resyncWarehouseItemsByMvd(c.env, order.mvd));
      }
      if (mvd) {
        c.executionCtx.waitUntil(
          syncMatchedWarehouseItemsByMvd(c.env, mvd, link, { orderCategory: category, orderStatus: status }),
        );
      }
      if (order.tg_chat_id && order.tg_msg_id) {
        c.executionCtx.waitUntil(syncTelegramButtons(c.env, id));
      }
      c.executionCtx.waitUntil(syncOrderToNotion(c.env, id));
      return c.json({ ok: true, mvd_changed: mvdChanged });
    } catch (e) {
      console.error("Update order failed:", e);
      return c.json({ error: e.message || "Failed to update order" }, 500);
    }
  })
  .post("/orders/:id/check-tracking", requireAuth, requireAdmin, async (c) => {
    const id = c.req.param("id");
    try {
      const body = await c.req.json().catch(() => ({}));
      const result = await refreshOrderTracking(c.env, id, body.mvd || "");
      return c.json(result, result.status || 200);
    } catch (e) {
      console.error("Check tracking failed:", e);
      return c.json({ ok: false, error: e.message || "Failed to check tracking" }, 500);
    }
  })
  .delete("/orders/:id", requireAuth, requireAdmin, async (c) => {
    const id = c.req.param("id");
    try {
      const db = getDb(c.env);
      const { rows: oldRows } = await db.execute({
        sql: "SELECT id, mvd, status FROM items WHERE id = ? AND is_order = 1 AND is_deleted = 0",
        args: [id],
      });
      const existing = oldRows[0];
      if (!existing) return c.json({ error: "Order not found" }, 404);
      const oldMvd = String(existing.mvd || "").trim();
      const t = nowISO();
      const actor = c.get("user") || "admin";
      await db.batch([
        {
          sql: "UPDATE items SET is_deleted = 1, status = 'DELETED', deleted_at = ?, deleted_by = ?, updated_at = ? WHERE id = ? AND is_order = 1",
          args: [t, actor, t, id],
        },
        {
          sql: "INSERT INTO status_logs(item_id, from_status, to_status, actor, created_at) VALUES(?, ?, 'DELETED', ?, ?)",
          args: [id, existing.status || "ORDERED", actor, t],
        },
      ]);
      if (oldMvd) {
        c.executionCtx.waitUntil(resyncWarehouseItemsByMvd(c.env, oldMvd));
      }
      c.executionCtx.waitUntil(syncOrderToNotion(c.env, id));
      return c.json({ ok: true });
    } catch (e) {
      console.error("Delete order failed:", e);
      return c.json({ error: e.message || "Failed to delete order" }, 500);
    }
  });

