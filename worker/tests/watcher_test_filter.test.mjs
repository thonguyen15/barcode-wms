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
});
