import test from "node:test";
import assert from "node:assert/strict";
import { findMatchedOrderByMvd, isCategoryCompatible } from "../src/order_utils.mjs";
import { findSuggestedOrdersForArrived } from "../src/order_merge.mjs";
import { promoteArrivedToOrder, unpromoteOrderToArrived } from "../src/order_promote.mjs";

function makeFakeDb(initialItems = []) {
  const items = initialItems.map((r) => ({ ...r }));
  const executed = [];
  const runStmt = (stmt) => {
    const sql = typeof stmt === "string" ? stmt : stmt.sql;
    const args = typeof stmt === "string" ? [] : stmt.args || [];
    executed.push({ sql, args });
    if (/PRAGMA table_info/i.test(sql)) {
      return {
        rows: [
          { name: "promoted_from_arrived" },
          { name: "tracking_carrier" },
          { name: "tracking_status" },
          { name: "tracking_notified_status" },
          { name: "tracking_updated_at" },
          { name: "tracking_checked_at" },
          { name: "notified_delivered_at" },
        ],
      };
    }
    if (/FROM kv_store/i.test(sql) || /FROM category_rules/i.test(sql)) {
      return { rows: [] };
    }
    if (/SELECT [\s\S]* FROM items/i.test(sql)) {
      let filtered = items.filter((r) => Number(r.is_deleted || 0) === 0);
      if (/is_order = 1/i.test(sql)) filtered = filtered.filter((r) => Number(r.is_order || 0) === 1);
      if (/status = 'ORDERED'/i.test(sql)) filtered = filtered.filter((r) => r.status === "ORDERED");
      if (/mvd IS NOT NULL/i.test(sql)) filtered = filtered.filter((r) => String(r.mvd || "").trim() !== "");
      return { rows: filtered };
    }
    return { rows: [] };
  };
  return {
    items,
    executed,
    async execute(stmt) {
      return runStmt(stmt);
    },
    async batch(stmts) {
      return stmts.map(runStmt);
    },
  };
}

test("isCategoryCompatible blocks conflicting specific categories and allows else/empty fallback", () => {
  assert.equal(isCategoryCompatible("keyboard", "ipad"), false);
  assert.equal(isCategoryCompatible("apple_watch", "apple_watch_band"), false);
  assert.equal(isCategoryCompatible("aw", "apple_watch"), true);
  assert.equal(isCategoryCompatible("mk", "keyboard"), true);
  assert.equal(isCategoryCompatible("ipad", "else"), true);
  assert.equal(isCategoryCompatible("", "ipad"), true);
});

test("findMatchedOrderByMvd skips already-merged orders and rejects mismatched categories", async () => {
  const dbMergedOnly = makeFakeDb([
    { id: 10, is_order: 1, is_deleted: 0, status: "CHECKED", mvd: "623526515931", link: "m111111", category: "ipad" },
  ]);
  const resMerged = await findMatchedOrderByMvd(dbMergedOnly, "623526515931", { category: "ipad" });
  assert.equal(resMerged.matched, false);

  const dbWrongCat = makeFakeDb([
    { id: 11, is_order: 1, is_deleted: 0, status: "ORDERED", mvd: "623526515931", link: "m222222", category: "ipad" },
  ]);
  const resWrong = await findMatchedOrderByMvd(dbWrongCat, "623526515931", { category: "keyboard" });
  assert.equal(resWrong.matched, false);

  const resRight = await findMatchedOrderByMvd(dbWrongCat, "623526515931", { category: "ipad" });
  assert.equal(resRight.matched, true);
  assert.equal(resRight.orderId, 11);
  assert.equal(resRight.link, "https://jp.mercari.com/item/m222222");
});

test("findSuggestedOrdersForArrived enforces category even with 1 open order and flags already-merged MVD", async () => {
  const dbOneWrong = makeFakeDb([
    { id: 20, is_order: 1, is_deleted: 0, status: "ORDERED", mvd: "999888777666", category: "ipad", name: "iPad Air 5" },
  ]);
  const mismatch = await findSuggestedOrdersForArrived(dbOneWrong, { mvd: "999888777666", category: "keyboard" });
  assert.equal(mismatch.status, "mismatch_category");

  const dbAlreadyMerged = makeFakeDb([
    { id: 21, is_order: 1, is_deleted: 0, status: "CHECKED", mvd: "999888777666", category: "ipad", name: "iPad Air 5" },
  ]);
  const merged = await findSuggestedOrdersForArrived(dbAlreadyMerged, { mvd: "999888777666", category: "ipad" });
  assert.equal(merged.status, "already_merged_mvd");
  assert.equal(merged.sibling.id, 21);

  const dbCombo = makeFakeDb([
    { id: 22, is_order: 1, is_deleted: 0, status: "ORDERED", mvd: "999888777666", category: "ipad", name: "iPad" },
    { id: 23, is_order: 1, is_deleted: 0, status: "ORDERED", mvd: "999888777666", category: "keyboard", name: "Magic Keyboard" },
  ]);
  const exact = await findSuggestedOrdersForArrived(dbCombo, { mvd: "999888777666", category: "keyboard" });
  assert.equal(exact.status, "matched");
  assert.equal(exact.order.id, 23);
});

test("promoteArrivedToOrder inherits sibling link, date, tracking and supports explicit drop date override", async () => {
  const sibling = {
    id: 101,
    is_order: 1,
    is_deleted: 0,
    status: "CHECKED",
    name: "iPad Air 5",
    mvd: "623526515931",
    order_date: "2026-12-20",
    link: "https://jp.mercari.com/item/m36215641421",
    category: "ipad",
    tracking_carrier: "Yamato",
    tracking_status: "配達完了",
    tracking_notified_status: "配達完了",
    tracking_updated_at: "2026-12-26T12:18:00+09:00",
    tracking_checked_at: "2026-12-26T12:18:00+09:00",
    notified_delivered_at: "2026-12-26T12:18:00+09:00",
  };
  const arrived = {
    id: 502,
    is_order: 0,
    is_deleted: 0,
    status: "CREATED",
    name: "Magic Keyboard 11",
    mvd: "623526515931",
    category: "keyboard",
    tg_chat_id: "-100123",
    tg_msg_id: "99",
  };
  const db = makeFakeDb([sibling, arrived]);

  const way2 = await promoteArrivedToOrder({}, db, arrived, { buy_price: 12000, sold_price: 20000 }, "dat");
  assert.equal(way2.orderId, 502);
  assert.equal(way2.orderDate, "2026-12-20");
  assert.equal(way2.link, "https://jp.mercari.com/item/m36215641421");
  assert.equal(way2.status, "CHECKED");
  assert.equal(way2.shipFee, 750);
  assert.equal(way2.profit, 20000 * 0.9 - 12000 - 750);
  assert.equal(way2.hasTelegram, true);
  assert.equal(way2.siblingOrderId, 101);
  const updateCall = db.executed.find((e) => /UPDATE items/i.test(e.sql));
  assert.ok(updateCall && updateCall.args.includes("Yamato") && updateCall.args.includes("配達完了"));

  const way1 = await promoteArrivedToOrder(
    {},
    db,
    arrived,
    { order_date: "2026-12-22", buy_price: 10000, sold_price: 18000, ship_fee: 800 },
    "dat",
  );
  assert.equal(way1.orderDate, "2026-12-22");
  assert.equal(way1.link, "https://jp.mercari.com/item/m36215641421");
  assert.equal(way1.shipFee, 800);
});

test("unpromoteOrderToArrived reverts promoted order cleanly and blocks non-promoted or SOLD orders", async () => {
  const db = makeFakeDb([]);
  const okRes = await unpromoteOrderToArrived(
    db,
    { id: 502, is_order: 1, promoted_from_arrived: 1, status: "CHECKED", notion_page_id: "page-abc", tg_chat_id: "1", tg_msg_id: "2" },
    "dat",
  );
  assert.equal(okRes.ok, true);
  assert.equal(okRes.itemId, 502);
  assert.equal(okRes.prevNotionPageId, "page-abc");
  assert.equal(okRes.hasTelegram, true);

  const notPromoted = await unpromoteOrderToArrived(
    db,
    { id: 101, is_order: 1, promoted_from_arrived: 0, status: "CHECKED" },
    "dat",
  );
  assert.equal(notPromoted.ok, false);

  const soldOrder = await unpromoteOrderToArrived(
    db,
    { id: 502, is_order: 1, promoted_from_arrived: 1, status: "SOLD" },
    "dat",
  );
  assert.equal(soldOrder.ok, false);
});
