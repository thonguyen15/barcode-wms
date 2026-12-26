import test from "node:test";
import assert from "node:assert/strict";
import {
  detectShipFee,
  extractTrackingCode,
  isMvdMatch,
  normalizeProductLink,
  parseAndNormalizeDate,
  parseShipFees,
  resolveTrackingHref,
} from "../src/order_utils.mjs";
import { buildItemQuery } from "../src/item_utils.mjs";
import { toggleCheckAndAutoMerge } from "../src/order_merge.mjs";
import {
  allocateBuyPrices,
  classifyProductCategory,
  matchArrivedItems,
  normalizeReconcileCategory,
} from "../src/reconcile_core.mjs";

test("classifyProductCategory maps Apple Watch, Pencil, iPad, Keyboard, MacBook, and else", () => {
  assert.equal(classifyProductCategory("Apple Watch Series 9 41mm"), "Apple Watch");
  assert.equal(classifyProductCategory("Apple Pencil 第2世代 iPad用"), "Pencil");
  assert.equal(classifyProductCategory("Magic Keyboard iPad Pro 11インチ"), "Keyboard");
  assert.equal(classifyProductCategory("iPad Air 5 64GB Wi-Fi"), "iPad");
  assert.equal(classifyProductCategory("MacBook Air M2 256GB"), "MacBook");
  assert.equal(classifyProductCategory("Dyson Airwrap"), "else");
});

test("allocateBuyPrices splits combo total proportionally by expected sell price", () => {
  const split = allocateBuyPrices(60000, [
    { name: "iPad Air 5", expected_sell_price: 50000 },
    { name: "Apple Pencil 2", expected_sell_price: 10000 },
  ]);
  assert.deepEqual(
    split.map((s) => s.buyPrice),
    [50000, 10000],
  );
  assert.equal(
    split.reduce((a, b) => a + b.buyPrice, 0),
    60000,
  );
});

test("matchArrivedItems handles 1-item direct match, 3-item multi-category match, and same-category model match", () => {
  const single = matchArrivedItems(
    [{ id: 1, name: "iPad 9 64GB" }],
    [{ id: 101, name: "iPad 第9世代", serial_clean: "KWGK2LT1P4" }],
  );
  assert.equal(single.matches.length, 1);
  assert.equal(single.matches[0].status, "AUTO_MATCHED");

  const comboDifferentCats = matchArrivedItems(
    [
      { id: 1, name: "iPad Air 5 64GB" },
      { id: 2, name: "Apple Pencil 2" },
      { id: 3, name: "Magic Keyboard 11" },
    ],
    [
      { id: 201, name: "Magic Keyboard 11インチ", serial_clean: "MK001" },
      { id: 202, name: "iPad Air 第5世代", serial_clean: "IPAD001" },
      { id: 203, name: "Apple Pencil 第2世代", serial_clean: "PEN001" },
    ],
  );
  assert.equal(comboDifferentCats.matches.length, 3);
  assert.ok(comboDifferentCats.matches.every((m) => m.status === "AUTO_MATCHED"));
  assert.equal(comboDifferentCats.matches.find((m) => m.orderItem.id === 1).arrivedItem.serial_clean, "IPAD001");

  const comboSameCatDifferentModel = matchArrivedItems(
    [
      { id: 10, name: "iPad 第9世代 64GB" },
      { id: 11, name: "iPad 第10世代 64GB" },
    ],
    [
      { id: 301, name: "iPad 10 A2696 64GB", serial_clean: "SER10" },
      { id: 302, name: "iPad 9 A2602 64GB", serial_clean: "SER9" },
    ],
  );
  assert.equal(comboSameCatDifferentModel.matches.length, 2);
  assert.ok(comboSameCatDifferentModel.matches.every((m) => m.status === "AUTO_MATCHED"));
  assert.equal(comboSameCatDifferentModel.matches.find((m) => m.orderItem.id === 10).arrivedItem.serial_clean, "SER9");
  assert.equal(comboSameCatDifferentModel.matches.find((m) => m.orderItem.id === 11).arrivedItem.serial_clean, "SER10");

  const comboIdenticalNeedsReview = matchArrivedItems(
    [
      { id: 20, name: "iPad 第9世代 64GB" },
      { id: 21, name: "iPad 第9世代 64GB" },
    ],
    [
      { id: 401, name: "iPad 9 64GB", serial_clean: "S1" },
      { id: 402, name: "iPad 9 64GB", serial_clean: "S2" },
    ],
  );
  assert.equal(comboIdenticalNeedsReview.matches.length, 2);
  assert.equal(comboIdenticalNeedsReview.matches[0].status, "NEEDS_REVIEW");
});

test("parseAndNormalizeDate keeps naive Shortcut Current Date on the same day without +9h rollover", () => {
  assert.equal(parseAndNormalizeDate("14 Dec 2026 at 17:50"), "2026-12-14");
  assert.equal(parseAndNormalizeDate("Dec 14, 2026 at 19:50"), "2026-12-14");
  assert.equal(parseAndNormalizeDate("2026-12-14 18:30"), "2026-12-14");
  assert.equal(parseAndNormalizeDate("14/12/2026 21:00"), "2026-12-14");
  assert.equal(parseAndNormalizeDate("2026-12-14T10:50:00Z"), "2026-12-14");
});

test("detectShipFee applies default and custom per-category shipping fees", () => {
  assert.equal(detectShipFee("Apple Watch SE 2"), 210);
  assert.equal(detectShipFee("iPad 第10世代 64GB"), 850);
  assert.equal(detectShipFee("MacBook Air M2"), 1000);
  assert.equal(detectShipFee("Magic Keyboard iPad Pro 11"), 750);
  assert.equal(detectShipFee("Apple Pencil 第2世代 iPad用"), 210);
  assert.equal(detectShipFee("Dyson Airwrap"), 1000);

  const custom = parseShipFees({ ipad: 900, keyboard: 600 });
  assert.equal(detectShipFee("iPad Air 5", custom), 900);
  assert.equal(detectShipFee("Magic Keyboard 11", custom), 600);
  assert.equal(detectShipFee("Apple Watch S9", custom), 210);
});

test("normalizeProductLink converts bare m.../z... codes to Mercari/Yahoo Furima URLs and repairs misrouted z-links", () => {
  assert.equal(normalizeProductLink("m91350206197"), "https://jp.mercari.com/item/m91350206197");
  assert.equal(normalizeProductLink("Z747195702"), "https://paypayfleamarket.yahoo.co.jp/item/z747195702");
  assert.equal(
    normalizeProductLink("https://jp.mercari.com/item/z747195702"),
    "https://paypayfleamarket.yahoo.co.jp/item/z747195702",
  );
  assert.equal(
    normalizeProductLink("https://jp.mercari.com/item/Z747195702?utm_source=ios"),
    "https://paypayfleamarket.yahoo.co.jp/item/z747195702",
  );
  assert.equal(
    normalizeProductLink("https://jp.mercari.com/item/m12345?utm_source=ios"),
    "https://jp.mercari.com/item/m12345?utm_source=ios",
  );
  assert.equal(normalizeProductLink(""), "");
});

test("classifyProductCategory detects Apple Watch bands separately from watch bodies", () => {
  assert.equal(classifyProductCategory("Apple Watch 45mm スポーツバンド ミッドナイト"), "Band");
  assert.equal(classifyProductCategory("ブレイデッドソロループ 44mm"), "Band");
  assert.equal(classifyProductCategory("45mm Milanese Loop"), "Band");
  assert.equal(classifyProductCategory("Apple Watch Series 9 45mm GPS + スポーツバンド"), "Apple Watch");
  assert.equal(classifyProductCategory("Apple Watch SE 2 40mm 本体"), "Apple Watch");
});

test("matchArrivedItems normalizes DB category names (apple_watch/band) against reconcile categories", () => {
  assert.equal(normalizeReconcileCategory("apple_watch"), "Apple Watch");
  assert.equal(normalizeReconcileCategory("band"), "Band");

  const res = matchArrivedItems(
    [
      { id: 1, name: "Apple Watch Series 9 45mm", category: "Apple Watch" },
      { id: 2, name: "45mm スポーツバンド", category: "Band" },
    ],
    [
      { id: 101, name: "45mm Midnight Sport Band", category: "band", serial_clean: "BAND01" },
      { id: 102, name: "Watch Series 9 45mm", category: "apple_watch", serial_clean: "AW0901" },
    ],
  );
  assert.equal(res.matches.length, 2);
  assert.equal(res.matches.find((m) => m.orderItem.id === 1).arrivedItem.serial_clean, "AW0901");
  assert.equal(res.matches.find((m) => m.orderItem.id === 2).arrivedItem.serial_clean, "BAND01");
});

test("isMvdMatch preserves 4-digit and tracking URL matching and buildItemQuery omits is_meru_logged", () => {
  assert.equal(isMvdMatch("https://toi.kuronekoyamato.co.jp/cgi-bin/tneko?number=623238482322", "2322"), true);
  const stockQ = buildItemQuery({ tab: "stock" });
  assert.ok(stockQ.where.some((w) => w.includes("'WAIT'") && w.includes("'CHECKED'")));
  const oldTabQ = buildItemQuery({ tab: "not_logged" });
  assert.equal(oldTabQ.where.some((w) => w.includes("is_meru_logged")), false);

  assert.equal(
    extractTrackingCode("https://toi.kuronekoyamato.co.jp/cgi-bin/tneko?number01=623238482322"),
    "623238482322",
  );
  assert.equal(
    resolveTrackingHref("https://toi.kuronekoyamato.co.jp/cgi-bin/tneko?number01=623238482322"),
    "https://toi.kuronekoyamato.co.jp/cgi-bin/tneko?number01=623238482322",
  );
  assert.equal(resolveTrackingHref("2322"), "");
  assert.ok(resolveTrackingHref("725567234770").includes("725567234770"));
});

test("toggleCheckAndAutoMerge unmerges merged CHECKED order back to original Calendar name/MVD and restores physical item to WAIT", async () => {
  const batches = [];
  const mergedOrder = {
    id: 10,
    is_order: 1,
    is_deleted: 0,
    status: "CHECKED",
    merged_from_id: 20,
    package_id: "PKG-PHYS",
    token: "TOK-PHYS",
    name: "Web Warehouse Name",
    mvd: "623526515931",
    category: "ipad",
    original_order_name: "Calendar Original Order Name",
    original_order_category: "iPad",
    original_order_package_id: "ORD-10",
    original_order_mvd: "https://toi.kuronekoyamato.co.jp/cgi-bin/tneko?no01=623526515931",
    original_order_note: "no",
    buy_price: 20000,
    sold_price: 30000,
    ship_fee: 780,
    is_posted: 1,
    tg_chat_id: "-1001",
    tg_msg_id: "999",
  };
  const physicalItem = {
    id: 20,
    is_order: 0,
    is_deleted: 1,
    status: "WAIT",
    package_id: "ORD-10",
    token: "TOK-ORD",
    name: "Web Warehouse Name",
    mvd: "623526515931",
    is_posted: 0,
  };
  const mockDb = {
    async execute(q) {
      const sql = typeof q === "string" ? q : q.sql;
      if (sql.includes("PRAGMA table_info")) {
        return {
          rows: [
            { name: "original_order_name" },
            { name: "original_order_category" },
            { name: "original_order_package_id" },
            { name: "original_order_mvd" },
            { name: "original_order_note" },
          ],
        };
      }
      const id = Number(q.args?.[0]);
      if (id === 10) return { rows: [mergedOrder] };
      if (id === 20) return { rows: [physicalItem] };
      return { rows: [] };
    },
    async batch(stmts) {
      batches.push(stmts);
    },
  };

  const res = await toggleCheckAndAutoMerge({ __DB_CLIENT: mockDb }, 10, "tho");
  assert.equal(res.ok, true);
  assert.equal(res.status, "WAIT");
  assert.equal(res.unmerged, true);
  assert.equal(res.targetItemId, 20);
  assert.equal(res.notionItemId, 10);

  const flat = batches.flat();
  const restoreOrderStmt = flat.find((s) => s.sql.includes("status = 'ORDERED'") && s.args.includes(10));
  assert.ok(restoreOrderStmt, "Expected Calendar order to be restored to ORDERED");
  assert.ok(restoreOrderStmt.sql.includes("original_order_name"));
  assert.ok(restoreOrderStmt.args.includes("https://toi.kuronekoyamato.co.jp/cgi-bin/tneko?no01=623526515931"));
  assert.ok(restoreOrderStmt.args.includes("ORD-10"));

  const restorePhysStmt = flat.find((s) => s.sql.includes("is_deleted = 0") && s.args.includes(20));
  assert.ok(restorePhysStmt, "Expected physical warehouse item to be restored");
  assert.ok(restorePhysStmt.args.includes("WAIT"));
  assert.ok(restorePhysStmt.args.includes("-1001"));
  assert.ok(restorePhysStmt.args.includes("999"));
});
