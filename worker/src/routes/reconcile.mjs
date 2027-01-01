import { Hono } from "hono";
import { ensureOnce, getDb } from "../db.mjs";
import { detectCategory, genToken, nextPackageId, nowISO } from "../items_common.mjs";
import {
  extractProductCode,
  fetchProductMetaFromLink,
  isMvdMatch,
  normalizeProductLink,
  parseAndNormalizeDate,
  resolveShipFee,
} from "../order_utils.mjs";
import {
  classifyProductCategory,
  detectModelSignature,
  matchArrivedItems,
} from "../reconcile_core.mjs";
import { ensureTrackingColumns } from "../shipment_tracker.mjs";
import { syncOrdersByCodeToNotion, syncOrderToNotion } from "../notion_sync.mjs";
import { resyncWarehouseItemsByMvd, syncMatchedWarehouseItemsByMvd, syncTelegramButtons } from "../tg_sync.mjs";

async function ensureReconcileTables(db) {
  await ensureOnce(db, "reconcile_tables", () =>
    db.batch([
      {
        sql: `CREATE TABLE IF NOT EXISTS purchase_orders (
          id INTEGER PRIMARY KEY AUTOINCREMENT, mercari_item_id TEXT UNIQUE NOT NULL, title TEXT,
          total_buy_price REAL NOT NULL DEFAULT 0, mvd TEXT, ship_fee REAL DEFAULT 0, order_date TEXT,
          item_count INTEGER NOT NULL DEFAULT 1, status TEXT NOT NULL DEFAULT 'ORDERED',
          created_at TEXT NOT NULL, updated_at TEXT NOT NULL
        )`,
        args: [],
      },
      {
        sql: `CREATE TABLE IF NOT EXISTS purchase_order_items (
          id INTEGER PRIMARY KEY AUTOINCREMENT, order_id INTEGER NOT NULL, mercari_item_id TEXT NOT NULL,
          mvd TEXT, name TEXT NOT NULL, category TEXT NOT NULL, model_key TEXT,
          buy_price REAL NOT NULL DEFAULT 0, expected_sell_price REAL NOT NULL DEFAULT 0,
          reconcile_status TEXT NOT NULL DEFAULT 'PENDING', matched_wms_item_id INTEGER,
          matched_package_id TEXT, serial_clean TEXT, match_note TEXT, sold_price REAL DEFAULT 0,
          sold_at TEXT, profit REAL DEFAULT 0, notion_synced_at TEXT,
          created_at TEXT NOT NULL, updated_at TEXT NOT NULL
        )`,
        args: [],
      },
    ]),
  );
}

async function insertCalendarOrderRow(env, db, { name, buyPrice, expectedSellPrice, link, orderDate, category, mvd, now }) {
  const packageId = await nextPackageId(env);
  const token = genToken();
  const shipFee = await resolveShipFee(db, name);
  const profit = expectedSellPrice * 0.9 - buyPrice - shipFee;
  const resolvedCategory = (await detectCategory(env, name)) || category || "else";
  const rs = await db.execute({
    sql: `INSERT INTO items (
      package_id, token, name, buy_price, sold_price, ship_fee, profit, link, is_order, order_date,
      status, inventory_status, created_at, updated_at, is_deleted, created_by, category, mvd
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, 'ORDERED', 'UNKNOWN', ?, ?, 0, 'shortcut', ?, ?)`,
    args: [packageId, token, name, buyPrice, expectedSellPrice, shipFee, profit, link, orderDate, now, now, resolvedCategory, mvd || ""],
  });
  return { itemId: Number(rs.lastInsertRowid), packageId, token, shipFee, profit };
}

function isAuthorizedShortcut(c) {
  const apiKey = c.req.header("x-api-key");
  return Boolean(apiKey && c.env.SHORTCUT_API_KEY && apiKey === c.env.SHORTCUT_API_KEY);
}

export const reconcileRoutes = new Hono();

reconcileRoutes.use("/reconcile/*", async (c, next) => {
  if (isAuthorizedShortcut(c)) return next();
  return c.json({ error: "Unauthorized. Missing or invalid x-api-key header." }, 401);
});

reconcileRoutes.post("/reconcile/log-order", async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const link = normalizeProductLink(body.link || "");
  const rawCode = String(body.item_code || body.mercari_item_id || link || body.code || "").trim();
  const mercariItemId = extractProductCode(rawCode) || rawCode;
  if (!mercariItemId) return c.json({ error: "Thiếu mã sản phẩm (item_code / link)" }, 400);
  const resolvedLink = normalizeProductLink(link || mercariItemId);

  let singleName = String(body.name ?? "").trim();
  const rawBuy = body.buy_price;
  const hasBuy = rawBuy !== undefined && rawBuy !== null && String(rawBuy).trim() !== "";
  let singleBuy = hasBuy ? Number(rawBuy) : null;
  if (!Array.isArray(body.items) && resolvedLink && (!singleName || !hasBuy)) {
    const meta = await fetchProductMetaFromLink(resolvedLink);
    if (!singleName && meta.title) singleName = meta.title;
    if (!hasBuy && meta.price !== null) singleBuy = meta.price;
  }

  const rawItems = Array.isArray(body.items) && body.items.length
    ? body.items
    : [{
      name: singleName,
      buy_price: Number.isFinite(singleBuy) ? singleBuy : 0,
      expected_sell_price: body.expected_sell_price ?? body.expectedSellPrice ?? body.predicted_price ?? body.sold_price,
    }];
  const cleanItems = rawItems
    .map((it) => ({
      name: String(it?.name || "").trim(),
      buyPrice: Number(it?.buy_price ?? it?.buyPrice) || 0,
      expectedSellPrice:
        Number(it?.expected_sell_price ?? it?.expectedSellPrice ?? it?.predicted_price ?? it?.sold_price) || 0,
    }))
    .filter((it) => it.name);
  if (!cleanItems.length) return c.json({ error: "Thiếu tên sản phẩm (hoặc không trích được từ link)" }, 400);

  const totalBuy = cleanItems.reduce((a, b) => a + b.buyPrice, 0);
  const orderDate = parseAndNormalizeDate(body.order_date);
  const title = String(body.title || cleanItems.map((i) => i.name).join(" + ")).slice(0, 240);
  const now = nowISO();
  const db = getDb(c.env);
  await ensureReconcileTables(db);

  const existing = await db.execute({
    sql: "SELECT * FROM purchase_orders WHERE mercari_item_id = ? LIMIT 1",
    args: [mercariItemId],
  });

  if (existing.rows.length) {
    const order = existing.rows[0];
    const orderId = Number(order.id);
    const existingMvd = order.mvd ? String(order.mvd) : null;
    const { rows: prevRows } = await db.execute({
      sql: "SELECT id FROM purchase_order_items WHERE order_id = ?",
      args: [orderId],
    });
    const nextTotalBuy = Number(order.total_buy_price || 0) + totalBuy;
    const nextTitle = `${String(order.title || "")} + ${title}`.slice(0, 240);
    const nextCount = prevRows.length + cleanItems.length;

    const itemLink = normalizeProductLink(link || mercariItemId);
    const orderDateVal = String(order.order_date || orderDate);
    for (const it of cleanItems) {
      const category = classifyProductCategory(it.name);
      const sig = detectModelSignature(it.name);
      await db.execute({
        sql: `INSERT INTO purchase_order_items
              (order_id, mercari_item_id, mvd, name, category, model_key, buy_price, expected_sell_price, reconcile_status, created_at, updated_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', ?, ?)`,
        args: [orderId, mercariItemId, existingMvd, it.name, category, sig.modelKey || null, it.buyPrice, it.expectedSellPrice, now, now],
      });
      const cal = await insertCalendarOrderRow(c.env, db, {
        name: it.name, buyPrice: it.buyPrice, expectedSellPrice: it.expectedSellPrice,
        link: itemLink, orderDate: orderDateVal, category, mvd: existingMvd || "", now,
      });
      if (cal.itemId) c.executionCtx.waitUntil(syncOrderToNotion(c.env, cal.itemId));
    }

    await db.execute({
      sql: "UPDATE purchase_orders SET title = ?, total_buy_price = ?, item_count = ?, updated_at = ? WHERE id = ?",
      args: [nextTitle, nextTotalBuy, nextCount, now, orderId],
    });
    const { rows: finalItems } = await db.execute({
      sql: "SELECT id, name, category, model_key, buy_price, expected_sell_price, mvd, reconcile_status FROM purchase_order_items WHERE order_id = ? ORDER BY id ASC",
      args: [orderId],
    });
    return c.json({
      ok: true,
      appended: true,
      order_id: orderId,
      mercari_item_id: mercariItemId,
      total_buy_price: nextTotalBuy,
      item_count: finalItems.length,
      items: finalItems,
    });
  }

  const rs = await db.execute({
    sql: `INSERT INTO purchase_orders (mercari_item_id, title, total_buy_price, order_date, item_count, status, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, 'ORDERED', ?, ?)`,
    args: [mercariItemId, title, totalBuy, orderDate, cleanItems.length, now, now],
  });
  const orderId = Number(rs.lastInsertRowid);

  const createdItems = [];
  const itemLink = resolvedLink;
  for (const it of cleanItems) {
    const category = classifyProductCategory(it.name);
    const sig = detectModelSignature(it.name);
    const irs = await db.execute({
      sql: `INSERT INTO purchase_order_items
            (order_id, mercari_item_id, name, category, model_key, buy_price, expected_sell_price, reconcile_status, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, 'PENDING', ?, ?)`,
      args: [orderId, mercariItemId, it.name, category, sig.modelKey || null, it.buyPrice, it.expectedSellPrice, now, now],
    });
    const cal = await insertCalendarOrderRow(c.env, db, {
      name: it.name, buyPrice: it.buyPrice, expectedSellPrice: it.expectedSellPrice,
      link: itemLink, orderDate, category, mvd: "", now,
    });
    if (cal.itemId) c.executionCtx.waitUntil(syncOrderToNotion(c.env, cal.itemId));
    createdItems.push({
      id: Number(irs.lastInsertRowid),
      package_id: cal.packageId,
      name: it.name,
      category,
      model_key: sig.modelKey || null,
      buy_price: it.buyPrice,
      expected_sell_price: it.expectedSellPrice,
    });
  }

  return c.json({ ok: true, order_id: orderId, mercari_item_id: mercariItemId, total_buy_price: totalBuy, items: createdItems });
});

reconcileRoutes.post("/reconcile/tracking", async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const mvd = String(body.mvd || body.tracking_number || "").trim();
  if (!mvd) return c.json({ error: "Thiếu mã vận chuyển (mvd)" }, 400);

  const rawCode = String(body.item_code || body.mercari_item_id || body.link || body.code || "").trim();
  const mercariItemId = extractProductCode(rawCode) || rawCode;
  const db = getDb(c.env);
  await ensureReconcileTables(db);

  let order = null;
  if (mercariItemId) {
    const { rows } = await db.execute({
      sql: "SELECT * FROM purchase_orders WHERE mercari_item_id = ? LIMIT 1",
      args: [mercariItemId],
    });
    order = rows[0] || null;
  } else {
    const { rows } = await db.execute(
      "SELECT * FROM purchase_orders WHERE mvd IS NULL OR mvd = '' ORDER BY id DESC LIMIT 1",
    );
    order = rows[0] || null;
  }
  if (!order) return c.json({ error: "Không tìm thấy đơn mua phù hợp để gán MVD" }, 404);

  const now = nowISO();
  const prevMvd = String(order.mvd || "").trim();
  const mvdChanged = prevMvd !== mvd;
  await ensureTrackingColumns(db);
  await db.batch([
    {
      sql: "UPDATE purchase_orders SET mvd = ?, status = CASE WHEN status = 'ORDERED' THEN 'SHIPPED' ELSE status END, updated_at = ? WHERE id = ?",
      args: [mvd, now, order.id],
    },
    {
      sql: "UPDATE purchase_order_items SET mvd = ?, updated_at = ? WHERE order_id = ?",
      args: [mvd, now, order.id],
    },
    {
      sql: `UPDATE items
            SET mvd = ?, updated_at = ?,
                tracking_carrier = CASE WHEN ? = 1 THEN NULL ELSE tracking_carrier END,
                tracking_status = CASE WHEN ? = 1 THEN NULL ELSE tracking_status END,
                tracking_notified_status = CASE WHEN ? = 1 THEN NULL ELSE tracking_notified_status END,
                tracking_updated_at = CASE WHEN ? = 1 THEN NULL ELSE tracking_updated_at END,
                tracking_checked_at = CASE WHEN ? = 1 THEN NULL ELSE tracking_checked_at END,
                notified_delivered_at = CASE WHEN ? = 1 THEN NULL ELSE notified_delivered_at END
            WHERE is_order = 1 AND is_deleted = 0 AND LOWER(COALESCE(link, '')) LIKE ?`,
      args: [mvd, now, mvdChanged ? 1 : 0, mvdChanged ? 1 : 0, mvdChanged ? 1 : 0, mvdChanged ? 1 : 0, mvdChanged ? 1 : 0, mvdChanged ? 1 : 0, `%${String(order.mercari_item_id).toLowerCase()}%`],
    },
  ]);

  const orderLink = normalizeProductLink(String(order.mercari_item_id || ""));
  if (prevMvd && mvdChanged) c.executionCtx.waitUntil(resyncWarehouseItemsByMvd(c.env, prevMvd));
  c.executionCtx.waitUntil(syncMatchedWarehouseItemsByMvd(c.env, mvd, orderLink));
  c.executionCtx.waitUntil(syncOrdersByCodeToNotion(c.env, order.mercari_item_id));

  return c.json({
    ok: true,
    order_id: Number(order.id),
    mercari_item_id: String(order.mercari_item_id),
    mvd,
    overwritten: Boolean(prevMvd && mvdChanged),
    item_count: Number(order.item_count),
  });
});

reconcileRoutes.post("/reconcile/match", async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const mvd = String(body.mvd || body.tracking_number || "").trim();
  if (!mvd) return c.json({ error: "Thiếu mã vận chuyển (mvd)" }, 400);

  const db = getDb(c.env);
  await ensureReconcileTables(db);

  const { rows: rawOrderItems } = await db.execute(
    "SELECT * FROM purchase_order_items WHERE mvd IS NOT NULL AND TRIM(mvd) != '' AND reconcile_status IN ('PENDING', 'NEEDS_REVIEW') ORDER BY id ASC LIMIT 300",
  );
  const orderItemRows = rawOrderItems.filter((r) => isMvdMatch(r.mvd, mvd));
  if (!orderItemRows.length) {
    return c.json({ error: `Không tìm thấy món chờ đối chiếu với MVD: ${mvd}` }, 404);
  }

  let arrivedItems = Array.isArray(body.items) && body.items.length
    ? body.items.map((it) => ({
      id: it.id || null,
      package_id: String(it.package_id || ""),
      name: String(it.name || ""),
      serial_clean: String(it.serial_clean || it.serial || "").trim().toUpperCase(),
      category: it.category || null,
    }))
    : null;

  if (!arrivedItems) {
    const { rows: rawWmsRows } = await db.execute(
      "SELECT id, package_id, name, serial_clean, category, mvd FROM items WHERE mvd IS NOT NULL AND TRIM(mvd) != '' AND is_deleted = 0 AND COALESCE(is_order, 0) = 0 AND status IN ('CREATED', 'WAIT', 'CHECKED') ORDER BY id DESC LIMIT 300",
    );
    arrivedItems = rawWmsRows
      .filter((r) => isMvdMatch(r.mvd, mvd))
      .map((r) => ({
        id: Number(r.id),
        package_id: String(r.package_id || ""),
        name: String(r.name || ""),
        serial_clean: String(r.serial_clean || ""),
        category: String(r.category || ""),
      }));
  }
  if (!arrivedItems.length) {
    return c.json({ error: `Chưa có hàng nhập kho nào mang MVD: ${mvd}` }, 404);
  }

  const orderItems = orderItemRows.map((r) => ({
    id: Number(r.id),
    order_id: Number(r.order_id),
    name: String(r.name || ""),
    category: String(r.category || "else"),
    model_key: r.model_key ? String(r.model_key) : "",
    buy_price: Number(r.buy_price || 0),
    expected_sell_price: Number(r.expected_sell_price || 0),
  }));

  const { matches, unmatchedOrders, unmatchedArrived } = matchArrivedItems(orderItems, arrivedItems);
  const now = nowISO();
  const stmts = [];
  for (const m of matches) {
    stmts.push({
      sql: `UPDATE purchase_order_items
            SET reconcile_status = ?, matched_wms_item_id = ?, matched_package_id = ?, serial_clean = ?, match_note = ?, updated_at = ?
            WHERE id = ?`,
      args: [
        m.status,
        m.arrivedItem.id || null,
        m.arrivedItem.package_id || null,
        m.arrivedItem.serial_clean || null,
        m.note,
        now,
        m.orderItem.id,
      ],
    });
  }
  if (stmts.length) {
    const unmatchedByOrder = new Set(unmatchedOrders.map((o) => Number(o.order_id)));
    const touchedOrderIds = [...new Set(matches.map((m) => Number(m.orderItem.order_id)))];
    for (const oid of touchedOrderIds) {
      stmts.push({
        sql: "UPDATE purchase_orders SET status = ?, updated_at = ? WHERE id = ?",
        args: [unmatchedByOrder.has(oid) ? "PARTIAL_ARRIVED" : "ARRIVED", now, oid],
      });
    }
    await db.batch(stmts);
  }

  return c.json({
    ok: true,
    mvd,
    matched: matches.map((m) => ({
      order_item_id: m.orderItem.id,
      order_name: m.orderItem.name,
      category: m.orderItem.category,
      arrived_name: m.arrivedItem.name,
      package_id: m.arrivedItem.package_id || null,
      serial: m.arrivedItem.serial_clean || null,
      status: m.status,
      note: m.note,
    })),
    unmatched_orders: unmatchedOrders.map((o) => ({ id: o.id, name: o.name, category: o.category })),
    unmatched_arrived: unmatchedArrived.map((a) => ({ name: a.name, serial: a.serial_clean || null })),
  });
});

reconcileRoutes.post("/reconcile/sold", async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const code = String(body.serial || body.code || body.package_id || "").trim().toUpperCase();
  const soldPrice = Number(body.sold_price ?? body.price);
  if (!code) return c.json({ error: "Thiếu serial (hoặc mã package_id)" }, 400);
  if (!Number.isFinite(soldPrice) || soldPrice <= 0) return c.json({ error: "Thiếu giá bán hợp lệ (sold_price / price)" }, 400);

  const db = getDb(c.env);
  await ensureReconcileTables(db);

  const [poRs, wmsRs] = await Promise.all([
    db.execute({
      sql: `SELECT * FROM purchase_order_items
            WHERE (UPPER(COALESCE(serial_clean, '')) = ? OR UPPER(COALESCE(matched_package_id, '')) = ?)
            ORDER BY id DESC LIMIT 1`,
      args: [code, code],
    }),
    db.execute({
      sql: `SELECT * FROM items
            WHERE is_deleted = 0
              AND (UPPER(COALESCE(serial_clean, '')) = ? OR UPPER(COALESCE(package_id, '')) = ?)
            ORDER BY is_order DESC, id DESC LIMIT 1`,
      args: [code, code],
    }),
  ]);
  const poItem = poRs.rows[0] || null;
  const wmsItem = wmsRs.rows[0] || null;
  if (!poItem && !wmsItem) {
    return c.json({ error: `Không tìm thấy sản phẩm với mã: ${code}` }, 404);
  }

  const refName = String(poItem?.name || wmsItem?.name || "");
  const hasExplicitShip = body.ship_fee !== undefined && body.ship_fee !== null && String(body.ship_fee).trim() !== "";
  const rawShipFee = hasExplicitShip
    ? Number(body.ship_fee)
    : Number(wmsItem?.ship_fee) > 0
      ? Number(wmsItem.ship_fee)
      : await resolveShipFee(db, refName);
  const shipFee = Number.isFinite(rawShipFee) && rawShipFee >= 0 ? rawShipFee : 0;
  const buyPrice = Number(poItem?.buy_price ?? wmsItem?.buy_price ?? 0);
  const profit = Math.round(soldPrice * 0.9 - buyPrice - shipFee);
  const now = nowISO();

  const stmts = [];
  if (poItem) {
    stmts.push({
      sql: "UPDATE purchase_order_items SET reconcile_status = 'SOLD', sold_price = ?, sold_at = ?, profit = ?, updated_at = ? WHERE id = ?",
      args: [soldPrice, now, profit, now, poItem.id],
    });
  }
  if (wmsItem) {
    const wmsBuy = Number(wmsItem.buy_price ?? buyPrice);
    const wmsProfit = Math.round(soldPrice * 0.9 - wmsBuy - shipFee);
    stmts.push({
      sql: "UPDATE items SET status = 'SOLD', sold_price = ?, ship_fee = ?, profit = ?, updated_at = ? WHERE id = ?",
      args: [soldPrice, shipFee, wmsProfit, now, wmsItem.id],
    });
    if (String(wmsItem.status || "") !== "SOLD") {
      stmts.push({
        sql: "INSERT INTO status_logs(item_id, from_status, to_status, actor, created_at) VALUES(?, ?, 'SOLD', 'shortcut', ?)",
        args: [wmsItem.id, wmsItem.status || "CREATED", now],
      });
    }
  }
  await db.batch(stmts);
  if (wmsItem) {
    c.executionCtx.waitUntil(syncOrderToNotion(c.env, wmsItem.id));
    c.executionCtx.waitUntil(syncTelegramButtons(c.env, wmsItem.id));
  }

  return c.json({
    ok: true,
    order_item_id: poItem ? Number(poItem.id) : null,
    wms_item_id: wmsItem ? Number(wmsItem.id) : null,
    package_id: String(wmsItem?.package_id || poItem?.matched_package_id || ""),
    name: refName,
    category: String(poItem?.category || wmsItem?.category || ""),
    serial: String(poItem?.serial_clean || wmsItem?.serial_clean || code),
    buy_price: buyPrice,
    sold_price: soldPrice,
    ship_fee: shipFee,
    profit,
    sold_at: now,
  });
});

reconcileRoutes.get("/reconcile/orders", async (c) => {
  const limit = Math.min(Number(c.req.query("limit")) || 50, 200);
  const db = getDb(c.env);
  await ensureReconcileTables(db);
  const [ordersRs, itemsRs] = await Promise.all([
    db.execute({ sql: "SELECT * FROM purchase_orders ORDER BY id DESC LIMIT ?", args: [limit] }),
    db.execute({ sql: "SELECT * FROM purchase_order_items ORDER BY id DESC LIMIT ?", args: [limit * 3] }),
  ]);
  const byOrder = new Map();
  for (const it of itemsRs.rows) {
    const oid = Number(it.order_id);
    if (!byOrder.has(oid)) byOrder.set(oid, []);
    byOrder.get(oid).push(it);
  }
  return c.json({
    rows: ordersRs.rows.map((o) => ({ ...o, items: byOrder.get(Number(o.id)) || [] })),
  });
});
