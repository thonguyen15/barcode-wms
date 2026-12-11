import test from "node:test";
import assert from "node:assert/strict";
import { startTestFilterLoop } from "../src/test_filter_worker.mjs";
import { parseMaxPriceTable } from "../src/max_price_table.mjs";

test("startTestFilterLoop processes pending Turso RPC requests and writes JSON result", async () => {
  const table = parseMaxPriceTable("");
  for (const r of table.rows) {
    if (r.id === "ipad-9") r.maxPrice = 26000;
  }
  const statusMap = new Map([
    ["test_filter_req:abc1", JSON.stringify({ itemId: "m123456", watchId: 13 })],
  ]);
  const store = {
    async listStatusByPrefix(prefix) {
      return [...statusMap.entries()]
        .filter(([k]) => k.startsWith(prefix))
        .map(([key, valueJson]) => ({ key, valueJson, updatedAt: new Date().toISOString() }));
    },
    async deleteStatus(key) {
      statusMap.delete(key);
    },
    async setStatus(key, valueJson) {
      statusMap.set(key, valueJson);
    },
    async getAllSettings() {
      return {
        max_price_table: JSON.stringify(table),
        "watch_filter:13": JSON.stringify({ include: "", exclude: "ジャンク", priceRules: "", useMaxPriceTable: true }),
      };
    },
  };
  const { timer, tick } = startTestFilterLoop({
    store,
    settings: { get: () => "" },
    blockedSellers: new Set(),
    vipSellers: new Set(),
    fetchItemStatus: async () => ({
      ok: true,
      httpStatus: 200,
      id: "m123456",
      name: "iPad 第9世代 64GB Wi-Fi",
      price: 24000,
      status: "on_sale",
      sellerId: "558578894",
      description: "美品 バッテリー96%",
      attributes: [],
    }),
    searchMercari: async () => ({ items: [] }),
  });
  clearInterval(timer);

  await tick();
  assert.equal(statusMap.has("test_filter_req:abc1"), false);
  assert.equal(statusMap.has("test_filter_res:abc1"), true);
  const res = JSON.parse(statusMap.get("test_filter_res:abc1"));
  assert.equal(res.ok, true);
  assert.equal(res.passed, true);
  assert.equal(res.item.batteryPercent, 96);

  statusMap.set("test_filter_req:low1", JSON.stringify({ itemId: "m123457", watchId: 13 }));
  const lowLoop = startTestFilterLoop({
    store,
    settings: { get: () => "" },
    blockedSellers: new Set(),
    vipSellers: new Set(),
    fetchItemStatus: async () => ({
      ok: true,
      httpStatus: 200,
      id: "m123457",
      name: "iPad 第9世代 64GB Wi-Fi",
      price: 20000,
      status: "on_sale",
      sellerId: "558578894",
      description: "バッテリー最大容量 80%未満",
      attributes: [],
    }),
    searchMercari: async () => ({ items: [] }),
  });
  clearInterval(lowLoop.timer);
  await lowLoop.tick();
  const lowRes = JSON.parse(statusMap.get("test_filter_res:low1"));
  assert.equal(lowRes.ok, true);
  assert.equal(lowRes.passed, false);
  assert.equal(lowRes.item.batteryPercent, 80);
  assert.equal(lowRes.item.batteryUnder, true);
});
