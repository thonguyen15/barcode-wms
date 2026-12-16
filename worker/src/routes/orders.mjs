import { Hono } from "hono";
import { requireAdmin, requireAuth } from "../auth.mjs";
import { getDb } from "../db.mjs";
import { detectCategory, genToken, nextPackageId, nowISO } from "../items_common.mjs";
import { normalizeProductLink, parseAndNormalizeDate, resolveShipFee } from "../order_utils.mjs";
import { ensureTrackingColumns, refreshOrderTracking } from "../shipment_tracker.mjs";
import { syncMatchedWarehouseItemsByMvd } from "../tg_sync.mjs";

function orderProfit(order) {
  return (order.sold_price || 0) * 0.9 - (order.buy_price || 0) - (order.ship_fee || 0);
}

async function ensureOrderMergeColumns(db) {
  try {
    await db.execute("ALTER TABLE items ADD COLUMN original_order_name TEXT");
  } catch {}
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
      const { rows } = await db.execute({ sql, args });
      return c.json({ rows });
    } catch (e) {
      console.error("Get orders failed:", e);
      return c.json({ error: e.message || "Failed to get orders" }, 500);
    }
  })
  .post("/orders", requireAuth, requireAdmin, async (c) => {
    try {
      const body = await c.req.json().catch(() => ({}));
      const name = (body.name ?? "").trim();
      const buy_price = parseFloat(body.buy_price ?? 0);
      const sold_price = parseFloat(body.sold_price ?? 0);
      const link = normalizeProductLink(body.link ?? "");
      const note = (body.note ?? "no").trim();
      const mvd = (body.mvd ?? "").trim();

      if (!name) return c.json({ error: "Product name is required" }, 400);

      const order_date = parseAndNormalizeDate(body.order_date);
      const env = c.env;
      const db = getDb(env);
      const ship_fee =
        body.ship_fee !== undefined && parseFloat(body.ship_fee) !== 0
          ? parseFloat(body.ship_fee)
          : await resolveShipFee(db, name);
      const package_id = await nextPackageId(env);
      const token = genToken();
      const t = nowISO();
      const profit = sold_price * 0.9 - buy_price - ship_fee;

      const explicitCat = String(body.category ?? "").trim();
      const resolvedCategory = explicitCat || (await detectCategory(env, name));

      await db.execute({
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

      if (mvd) {
        c.executionCtx.waitUntil(syncMatchedWarehouseItemsByMvd(env, mvd, link));
      }
      return c.json({ ok: true, package_id, token, profit, ship_fee, mvd });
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

      const t = nowISO();
      const profit = (order.sold_price || 0) * 0.9 - (order.buy_price || 0) - (order.ship_fee || 0);
      const mergedName = arrived.name || order.name;
      const mergedCategory = arrived.category || (await detectCategory(c.env, mergedName));
      const actor = c.get("user") || "admin";

      await db.batch([
        {
          sql: "UPDATE items SET is_deleted = 1, deleted_at = ?, deleted_by = ?, merged_from_id = NULL WHERE id = ?",
          args: [t, actor, arrived.id],
        },
        {
          sql: `
            UPDATE items
            SET
              original_order_name = COALESCE(NULLIF(original_order_name, ''), name),
              name = ?,
              mvd = CASE WHEN mvd IS NULL OR mvd = '' THEN ? ELSE mvd END,
              serial_raw = ?,
              serial_clean = ?,
              condition = ?,
              battery = ?,
              coverage = ?,
              note = ?,
              status = 'CREATED',
              inventory_status = ?,
              category = ?,
              profit = ?,
              merged_from_id = ?,
              updated_at = ?
            WHERE id = ?
          `,
          args: [
            mergedName,
            arrived.mvd,
            arrived.serial_raw,
            arrived.serial_clean,
            arrived.condition,
            arrived.battery,
            arrived.coverage,
            arrived.note,
            arrived.inventory_status || "UNKNOWN",
            mergedCategory,
            profit,
            arrived.id,
            t,
            order.id,
          ],
        },
        {
          sql: "INSERT INTO status_logs(item_id, from_status, to_status, actor, created_at) VALUES(?, ?, 'CREATED', ?, ?)",
          args: [order.id, order.status, actor, t],
        },
      ]);

      return c.json({ ok: true, merged_order_id: order.id });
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
      if (order.status !== "CREATED" || !order.merged_from_id) {
        return c.json({ error: "Order is not currently merged with a package" }, 400);
      }

      const t = nowISO();
      const { rows: physicalRows } = await db.execute({
        sql: "SELECT * FROM items WHERE id = ? AND is_order = 0 AND is_deleted = 1",
        args: [order.merged_from_id],
      });
      const physicalItem = physicalRows[0];

      const profit = (order.sold_price || 0) * 0.9 - (order.buy_price || 0) - (order.ship_fee || 0);
      const stmts = [
        {
          sql: `
            UPDATE items
            SET
              name = CASE WHEN original_order_name IS NOT NULL AND original_order_name != '' THEN original_order_name ELSE name END,
              original_order_name = NULL,
              serial_raw = NULL,
              serial_clean = NULL,
              condition = NULL,
              battery = NULL,
              coverage = NULL,
              note = 'no',
              status = 'ORDERED',
              profit = ?,
              merged_from_id = NULL,
              updated_at = ?
            WHERE id = ?
          `,
          args: [profit, t, order.id],
        },
      ];
      if (physicalItem) {
        stmts.push({
          sql: "UPDATE items SET is_deleted = 0, deleted_at = NULL, deleted_by = NULL, status = 'CREATED' WHERE id = ?",
          args: [physicalItem.id],
        });
      }
      await db.batch(stmts);

      return c.json({ ok: true, unmerged_order_id: order.id });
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
      if (mvd) {
        c.executionCtx.waitUntil(syncMatchedWarehouseItemsByMvd(c.env, mvd, link));
      }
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
      await db.execute({
        sql: "UPDATE items SET is_deleted = 1, deleted_at = ?, deleted_by = ? WHERE id = ?",
        args: [nowISO(), c.get("user"), id],
      });
      return c.json({ ok: true });
    } catch (e) {
      console.error("Delete order failed:", e);
      return c.json({ error: e.message || "Failed to delete order" }, 500);
    }
  });

