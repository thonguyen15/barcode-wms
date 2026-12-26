import test from "node:test";
import assert from "node:assert/strict";
import { createAlertDispatcher } from "../src/alert_dispatch.mjs";
import { parseMaxPriceTable } from "../src/max_price_table.mjs";

function makeDispatcher({ table, fetchItemDetail, prefetchPhoto, sendCalls }) {
  const settingsMap = {
    alert_chat_id: "100",
    max_price_table: JSON.stringify(table),
    min_battery_percent: "0",
  };
  return createAlertDispatcher({
    store: { getAllSettings: async () => ({}) },
    settings: { get: (k) => settingsMap[k] ?? null },
    getTelegram: () => ({
      sendPhoto: async (args) => {
        sendCalls.push(args);
        return { ok: true, result: { message_id: 1 } };
      },
      sendMessage: async (args) => {
        sendCalls.push(args);
        return { ok: true, result: { message_id: 1 } };
      },
    }),
    subscribers: new Set(["100"]),
    blockedSellers: new Set(),
    vipSellers: new Set(),
    fetchItemDetail,
    prefetchPhoto,
  });
}

test("early max-price check skips fetchItemDetail and prefetchPhoto on obvious over-ceiling items", async () => {
  const table = parseMaxPriceTable("");
  for (const r of table.rows) {
    if (r.id === "ipad-air-5") r.maxPrice = 45000;
  }
  let detailCalls = 0;
  let photoCalls = 0;
  const sendCalls = [];
  const { alert } = makeDispatcher({
    table,
    fetchItemDetail: async () => {
      detailCalls += 1;
      return { description: "256GB セルラー 美品", attributes: [] };
    },
    prefetchPhoto: async () => {
      photoCalls += 1;
      return null;
    },
    sendCalls,
  });

  const over = await alert(
    { id: 1, name: "iPad", isVipWatch: false },
    [{ id: "m1", name: "iPad Air 第5世代 美品", price: 62000, thumbnails: ["https://static.mercdn.net/1.jpg"] }],
  );
  assert.equal(over.ok, true);
  assert.equal(over.mode, "filtered");
  assert.match(over.reason, /^over_max_table:ipad-air-5:/);
  assert.equal(detailCalls, 0);
  assert.equal(photoCalls, 0);
  assert.equal(sendCalls.length, 0);

  const blockedAw = await alert(
    { id: 2, name: "AW", isVipWatch: false },
    [{ id: "m2", name: "Apple Watch Series 3 38mm", price: 7000, thumbnails: ["https://static.mercdn.net/2.jpg"] }],
  );
  assert.equal(blockedAw.mode, "filtered");
  assert.equal(detailCalls, 0);
  assert.equal(photoCalls, 0);

  const borderline = await alert(
    { id: 1, name: "iPad", isVipWatch: false },
    [{ id: "m3", name: "iPad Air 第5世代 美品", price: 52000, thumbnails: ["https://static.mercdn.net/3.jpg"] }],
  );
  assert.equal(borderline.ok, true);
  assert.notEqual(borderline.mode, "filtered");
  assert.equal(detailCalls, 1);
  assert.equal(photoCalls, 1);
  assert.equal(sendCalls.length, 1);

  const vipOver = await alert(
    { id: 9, name: "VIP", isVipWatch: true },
    [{ id: "m4", name: "Apple Watch Series 3 38mm", price: 7000, thumbnails: ["https://static.mercdn.net/4.jpg"] }],
  );
  assert.equal(vipOver.ok, true);
  assert.notEqual(vipOver.mode, "filtered");
  assert.equal(detailCalls, 2);
});
