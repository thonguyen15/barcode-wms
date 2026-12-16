import test from "node:test";
import assert from "node:assert/strict";
import { detectShipFee, normalizeProductLink, parseAndNormalizeDate, parseShipFees } from "../src/order_utils.mjs";
import {
  allocateBuyPrices,
  classifyProductCategory,
  matchArrivedItems,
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

test("normalizeProductLink converts bare m.../z... codes to Mercari/Yahoo Furima URLs and preserves full links", () => {
  assert.equal(normalizeProductLink("m91350206197"), "https://jp.mercari.com/item/m91350206197");
  assert.equal(normalizeProductLink("Z747195702"), "https://paypayfleamarket.yahoo.co.jp/item/z747195702");
  assert.equal(
    normalizeProductLink("https://jp.mercari.com/item/m12345?utm_source=ios"),
    "https://jp.mercari.com/item/m12345?utm_source=ios",
  );
  assert.equal(normalizeProductLink(""), "");
});
