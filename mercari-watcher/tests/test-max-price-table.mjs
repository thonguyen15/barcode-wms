import test from "node:test";
import assert from "node:assert/strict";
import { evaluateMaxPriceTable, parseMaxPriceTable } from "../src/max_price_table.mjs";

function buildSampleTable() {
  const table = parseMaxPriceTable("");
  for (const row of table.rows) {
    if (row.id === "ipad-8") row.maxPrice = 18000;
    if (row.id === "ipad-9") row.maxPrice = 24000;
    if (row.id === "ipad-11") row.maxPrice = 42000;
    if (row.id === "ipad-air-5") row.maxPrice = 46000;
    if (row.id === "ipad-pro-11-m4") row.maxPrice = 110000;
    if (row.id === "ipad-pro-129-m1") row.maxPrice = 75000;
  }
  return table;
}

test("evaluateMaxPriceTable computes Base + Storage + Cellular ceiling and avoids over-adding on high-base models", () => {
  const table = buildSampleTable();

  const ipad9Base = evaluateMaxPriceTable({
    name: "Apple iPad 第9世代 64GB Wi-Fiモデル",
    price: 24000,
    tableRaw: table,
  });
  assert.equal(ipad9Base.matched, true);
  assert.equal(ipad9Base.ceiling, 24000);

  const ipad9Over = evaluateMaxPriceTable({
    name: "Apple iPad 第9世代 64GB",
    price: 25000,
    tableRaw: table,
  });
  assert.equal(ipad9Over.matched, false);

  const ipad9Upgraded = evaluateMaxPriceTable({
    name: "アイパッド 9世代 256GB セルラー SIMフリー",
    price: 33000,
    tableRaw: table,
  });
  assert.equal(ipad9Upgraded.matched, true);
  assert.equal(ipad9Upgraded.ceiling, 24000 + 5000 + 4000);

  const proM4Base256 = evaluateMaxPriceTable({
    name: "iPad Pro 11インチ M4 256GB Wi-Fi",
    price: 112000,
    tableRaw: table,
  });
  assert.equal(proM4Base256.matched, false);
  assert.equal(proM4Base256.ceiling, 110000);

  const proM4Up512 = evaluateMaxPriceTable({
    name: "iPad Pro 11インチ M4 512GB Wi-Fi",
    price: 118000,
    tableRaw: table,
  });
  assert.equal(proM4Up512.matched, true);
  assert.equal(proM4Up512.ceiling, 120000);

  const pro129M1 = evaluateMaxPriceTable({
    name: "美品 iPad Pro 12.9インチ 第5世代 128GB",
    price: 74000,
    tableRaw: table,
  });
  assert.equal(pro129M1.matched, true);
  assert.equal(pro129M1.row.id, "ipad-pro-129-m1");
});

test("evaluateMaxPriceTable passes through unmatched or unpriced models without blocking, and matches across title and description", () => {
  const table = buildSampleTable();

  const unpricedPro11M2 = evaluateMaxPriceTable({
    name: "iPad Pro 11インチ 第4世代 M2 128GB",
    price: 85000,
    tableRaw: table,
  });
  assert.equal(unpricedPro11M2.matched, true);
  assert.match(unpricedPro11M2.reason, /^no_ceiling:ipad-pro-11-m2/);

  const unmatchedModel = evaluateMaxPriceTable({
    name: "Sony WH-1000XM5 ヘッドホン",
    price: 45000,
    tableRaw: table,
  });
  assert.equal(unmatchedModel.matched, true);
  assert.equal(unmatchedModel.reason, "no_model_match");

  const inDescOnly = evaluateMaxPriceTable({
    name: "アップル タブレット 本体",
    description: "iPad 第9世代 64GB Wi-Fi",
    price: 22000,
    tableRaw: table,
  });
  assert.equal(inDescOnly.matched, true);
  assert.equal(inDescOnly.row.id, "ipad-9");
});
