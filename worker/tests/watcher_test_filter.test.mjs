import test from "node:test";
import assert from "node:assert/strict";
import {
  evaluateItemAgainstConfig,
  extractItemIdFromInput,
} from "../src/watcher_test_filter_core.mjs";
import { parseMaxPriceTable } from "../../mercari-watcher/src/max_price_table.mjs";

test("extractItemIdFromInput extracts Mercari item id from URL or bare id", () => {
  assert.equal(
    extractItemIdFromInput("https://jp.mercari.com/item/m38194930056?utm_medium=share"),
    "m38194930056",
  );
  assert.equal(extractItemIdFromInput("m75613210750"), "m75613210750");
  assert.equal(extractItemIdFromInput("https://example.com/nope"), "");
});

test("evaluateItemAgainstConfig returns true when passing and false with exact reason when blocked", () => {
  const table = parseMaxPriceTable("");
  for (const r of table.rows) {
    if (r.id === "ipad-9") r.maxPrice = 26000;
  }
  const settings = { max_price_table: JSON.stringify(table) };

  const passRes = evaluateItemAgainstConfig({
    item: {
      id: "m100001",
      name: "Apple iPad 第9世代 256GB Wi-Fi",
      price: 30000,
      status: "on_sale",
      sellerId: "12345",
      description: "美品 バッテリー95%",
      attributes: [],
      isAuction: false,
    },
    watchFilter: { include: "", exclude: "ジャンク", priceRules: "", useMaxPriceTable: true },
    settings,
  });
  assert.equal(passRes.passed, true);
  assert.equal(passRes.item.batteryPercent, 95);
  assert.equal(passRes.item.storage, "256GB");

  const overPrice = evaluateItemAgainstConfig({
    item: {
      id: "m100002",
      name: "Apple iPad 第9世代 64GB Wi-Fi",
      price: 30000,
      status: "on_sale",
      sellerId: "12345",
      description: "",
      attributes: [],
      isAuction: false,
    },
    watchFilter: { include: "", exclude: "", priceRules: "", useMaxPriceTable: true },
    settings,
  });
  assert.equal(overPrice.passed, false);

  const blockedSeller = evaluateItemAgainstConfig({
    item: {
      id: "m100003",
      name: "Apple iPad 第9世代 64GB",
      price: 20000,
      status: "on_sale",
      sellerId: "99999",
      description: "",
      attributes: [],
      isAuction: false,
    },
    blockedSellers: new Set(["99999"]),
    settings,
  });
  assert.equal(blockedSeller.passed, false);

  const auctionItem = evaluateItemAgainstConfig({
    item: {
      id: "m100004",
      name: "Apple iPad 第9世代 64GB",
      price: 15000,
      status: "on_sale",
      sellerId: "12345",
      description: "",
      attributes: [],
      isAuction: true,
    },
    settings,
  });
  assert.equal(auctionItem.passed, false);

  const lowBattery = evaluateItemAgainstConfig({
    item: {
      id: "m100005",
      name: "Apple iPad 第9世代 64GB",
      price: 18000,
      status: "on_sale",
      sellerId: "12345",
      description: "バッテリー最大容量 78%",
      attributes: [],
      isAuction: false,
    },
    settings,
  });
  assert.equal(lowBattery.passed, false);
  assert.ok(lowBattery.checks.some((c) => c.step === "Pin tối thiểu" && c.ok === false));

  const battery80Pass = evaluateItemAgainstConfig({
    item: {
      id: "m100006",
      name: "Apple iPad 第9世代 64GB",
      price: 18000,
      status: "on_sale",
      sellerId: "12345",
      description: "バッテリー最大容量 80%",
      attributes: [],
      isAuction: false,
    },
    settings,
  });
  assert.equal(battery80Pass.passed, true);

  const batteryDisabled = evaluateItemAgainstConfig({
    item: {
      id: "m100007",
      name: "Apple iPad 第9世代 64GB",
      price: 18000,
      status: "on_sale",
      sellerId: "12345",
      description: "バッテリー最大容量 72%",
      attributes: [],
      isAuction: false,
    },
    settings: { ...settings, min_battery_percent: "0" },
  });
  assert.equal(batteryDisabled.passed, true);

  const conflictPass = evaluateItemAgainstConfig({
    item: {
      id: "m100008",
      name: "Apple iPad 第10世代 128GB Wi-Fi",
      price: 55000,
      status: "on_sale",
      sellerId: "12345",
      description: "美品 バッテリー最大容量 92%",
      attributes: [],
      isAuction: false,
    },
    settings,
  });
  assert.equal(conflictPass.passed, true);
  assert.ok(conflictPass.checks.some((c) => c.step === "Đồng nhất thông tin" && c.ok === true));

  const awSe2WithOneCableAndLowBat = evaluateItemAgainstConfig({
    item: {
      id: "m39490491920",
      name: "Apple Watch 本体 SE 第2世代 40mm 箱・純正充電器2本付き",
      price: 12800,
      status: "on_sale",
      sellerId: "12345",
      description: "Apple Watch SE（第2世代）40mmです。\n・バッテリー最大容量75％\n（1本は購入時の付属品で未使用）",
      attributes: [],
      isAuction: false,
    },
    settings,
  });
  assert.equal(awSe2WithOneCableAndLowBat.passed, false);
  assert.ok(awSe2WithOneCableAndLowBat.checks.some((c) => c.step === "Pin tối thiểu" && c.ok === false));

  const titleDescBatteryMismatch = evaluateItemAgainstConfig({
    item: {
      id: "m100009",
      name: "Apple iPad 第9世代 64GB バッテリー92%",
      price: 40000,
      status: "on_sale",
      sellerId: "12345",
      description: "バッテリー最大容量 76%",
      attributes: [],
      isAuction: false,
    },
    settings,
  });
  assert.equal(titleDescBatteryMismatch.passed, true);
  assert.ok(titleDescBatteryMismatch.checks.some((c) => c.step === "Đồng nhất thông tin" && c.ok === true));

  const blockedByGlobalReport = evaluateItemAgainstConfig({
    item: {
      id: "m100010",
      name: "iPad 第9世代 64GB 空箱のみ",
      price: 1500,
      status: "on_sale",
      sellerId: "12345",
      description: "箱だけです",
      attributes: [],
      isAuction: false,
    },
    settings: { ...settings, global_exclude_keywords: "空箱, ケースのみ" },
  });
  assert.equal(blockedByGlobalReport.passed, false);
});
