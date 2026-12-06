import { test } from "node:test";
import assert from "node:assert/strict";
import { createVipPoller, buildVipSearchCondition, DEFAULT_VIP_INTERVAL_MS } from "../src/vip_poller.mjs";
import { createAlertDispatcher } from "../src/alert_dispatch.mjs";
import { formatAlert, blockSellerKeyboard } from "../src/commands.mjs";

function makeFakeStore() {
  return {
    seen: new Set(),
    vipMap: new Map(),
    alertRows: [],
    async addVipSeller({ sellerId, itemId = null, addedBy = null }) {
      this.vipMap.set(String(sellerId), { itemId, addedBy });
    },
    async removeVipSeller(sellerId) {
      return this.vipMap.delete(String(sellerId));
    },
    async listVipSellers() {
      return [...this.vipMap.keys()];
    },
    async getAllSettings() {
      return {};
    },
    async filterSeenIds(ids) {
      return new Set(ids.filter((id) => this.seen.has(String(id))));
    },
    async insertSeenMany(rows) {
      for (const r of rows) this.seen.add(String(r.itemId));
    },
    async deleteSeen(ids) {
      for (const id of ids) this.seen.delete(String(id));
    },
    async insertAlert(row) {
      this.alertRows.push(row);
    },
  };
}

test("buildVipSearchCondition splits numeric sellerIds and alphanumeric shopIds", () => {
  const cond = buildVipSearchCondition(["467120204", "2JaVB44zpmAo4hpRGtD4rv", "304224136"]);
  assert.deepEqual(cond.sellerId, ["467120204", "304224136"]);
  assert.deepEqual(cond.shopIds, ["2JaVB44zpmAo4hpRGtD4rv"]);
  assert.equal(cond.sort, "SORT_CREATED_TIME");
  assert.equal(cond.order, "ORDER_DESC");
  assert.deepEqual(cond.status, ["STATUS_ON_SALE"]);
  assert.deepEqual(cond.itemTypes, ["ITEM_TYPE_MERCARI", "ITEM_TYPE_BEYOND"]);
});

test("vip poller makes zero calls when empty, baselines newly added seller, then polls every 15s (4x/min)", async () => {
  const store = makeFakeStore();
  let fakeNow = 1_800_000_000_000;
  const vipSet = new Set();
  const searchCalls = [];
  const sentAlerts = [];
  let catalog = [];

  const vipPoller = createVipPoller({
    store,
    searchMercari: async (cond) => {
      searchCalls.push({ ts: fakeNow, cond });
      return { items: catalog, numFound: catalog.length };
    },
    getVipSellers: () => vipSet,
    alert: async (watch, items) => {
      sentAlerts.push({ watch, items });
      return { ok: true, mode: "photo" };
    },
    now: () => fakeNow,
  });

  assert.equal(DEFAULT_VIP_INTERVAL_MS, 15000);

  await vipPoller.tick();
  assert.equal(searchCalls.length, 0);

  await store.addVipSeller({ sellerId: "467120204", itemId: "m11111111111", addedBy: "1" });
  for (const id of await store.listVipSellers()) vipSet.add(id);

  const nowSec = Math.floor(fakeNow / 1000);
  catalog = [{ id: "m11111111111", sellerId: "467120204", name: "Existing iPad", price: "12000", created: nowSec - 60 }];

  await vipPoller.tick();
  assert.equal(searchCalls.length, 1);
  assert.equal(sentAlerts.length, 0);

  fakeNow += 10_000;
  await vipPoller.tick();
  assert.equal(searchCalls.length, 1);

  fakeNow += 5_000;
  catalog = [
    { id: "m22222222222", sellerId: "467120204", name: "New SE3 40mm", price: "19800", created: Math.floor(fakeNow / 1000) - 5 },
    ...catalog,
  ];
  await vipPoller.tick();
  assert.equal(searchCalls.length, 2);
  assert.equal(sentAlerts.length, 1);
  assert.equal(sentAlerts[0].items[0].id, "m22222222222");
  assert.equal(sentAlerts[0].items[0].isVip, true);
  assert.equal(store.alertRows.length, 1);

  let pollsInOneMinute = 0;
  for (let s = 0; s < 60; s += 1) {
    fakeNow += 1000;
    const before = searchCalls.length;
    await vipPoller.tick();
    if (searchCalls.length > before) pollsInOneMinute += 1;
  }
  assert.equal(pollsInOneMinute, 4);
});

test("vip poller never soft-block pauses across consecutive empty results and respects quiet hours + backoff", async () => {
  const store = makeFakeStore();
  let fakeNow = 1_800_000_000_000;
  let quiet = false;
  let shouldFail = false;
  let calls = 0;
  const vipSet = new Set(["467120204"]);

  const vipPoller = createVipPoller({
    store,
    searchMercari: async () => {
      calls += 1;
      if (shouldFail) throw new Error("HTTP 503");
      return { items: [], numFound: 0 };
    },
    getVipSellers: () => vipSet,
    alert: async () => ({ ok: true, mode: "plain" }),
    now: () => fakeNow,
    isQuietHour: () => quiet,
  });
  vipPoller.markBaselined(["467120204"]);

  for (let i = 0; i < 5; i += 1) {
    await vipPoller.tick();
    fakeNow += 15000;
  }
  assert.equal(calls, 5);

  quiet = true;
  await vipPoller.tick();
  fakeNow += 30000;
  await vipPoller.tick();
  assert.equal(calls, 5);

  quiet = false;
  fakeNow += 31000;
  shouldFail = true;
  await vipPoller.tick();
  assert.equal(calls, 6);

  fakeNow += 16000;
  await vipPoller.tick();
  assert.equal(calls, 6);

  fakeNow += 15000;
  shouldFail = false;
  await vipPoller.tick();
  assert.equal(calls, 7);
});

test("alert dispatcher marks VIP seller items with ⭐VIP badge and skips blocked sellers before detail fetch", async () => {
  const store = makeFakeStore();
  const sentPayloads = [];
  let detailCalls = 0;
  const { alert } = createAlertDispatcher({
    store,
    settings: { get: (k) => (k === "alert_chat_id" ? "-1001" : null) },
    getTelegram: () => ({
      sendPhoto: async (p) => {
        sentPayloads.push(p);
        return { ok: true };
      },
      sendMessage: async (p) => {
        sentPayloads.push(p);
        return { ok: true };
      },
    }),
    subscribers: new Set(),
    blockedSellers: new Set(["999"]),
    vipSellers: new Set(["467120204"]),
    fetchItemDetail: async () => {
      detailCalls += 1;
      return { description: "バッテリー98%", attributes: [] };
    },
  });

  const blockedRes = await alert({ id: 1, name: "watch" }, [
    { id: "m00000000001", sellerId: "999", name: "Blocked item", price: 10000, created: Math.floor(Date.now() / 1000) },
  ]);
  assert.equal(blockedRes.mode, "filtered");
  assert.equal(detailCalls, 0);
  assert.equal(sentPayloads.length, 0);

  const vipRes = await alert({ id: 1, name: "watch" }, [
    {
      id: "m79925868339",
      sellerId: "467120204",
      name: "Apple Watch SE2",
      price: 16800,
      created: Math.floor(Date.now() / 1000),
      itemConditionId: 2,
      thumbnails: ["https://static.mercdn.net/thumb/1.jpg"],
    },
  ]);
  assert.equal(vipRes.ok, true);
  assert.equal(detailCalls, 1);
  assert.equal(sentPayloads.length, 1);
  assert.ok(sentPayloads[0].caption.startsWith("⭐VIP | <b>¥16,800</b> | 🔋98% | Apple Watch SE2"));
  assert.equal(sentPayloads[0].reply_markup.inline_keyboard[0][0].text, "⭐ Bỏ lưu Seller");
});

test("formatAlert shows ⭐VIP badge and blockSellerKeyboard renders <=64-byte VIP toggle buttons", () => {
  const item = {
    id: "m79925868339",
    sellerId: "467120204",
    name: "Apple Watch SE2",
    price: 16800,
    created: Math.floor(Date.now() / 1000),
    itemConditionId: 2,
  };
  const text = formatAlert(item, "VIP Seller", { isVip: true });
  assert.ok(text.startsWith("⭐VIP | <b>¥16,800</b> | Apple Watch SE2"));

  const kbAdd = blockSellerKeyboard(item, { isVip: false });
  assert.equal(kbAdd[0].length, 2);
  assert.equal(kbAdd[0][0].text, "⭐ Lưu Seller");
  assert.equal(kbAdd[0][0].callback_data, "vip_seller:467120204:m79925868339");
  assert.ok(Buffer.byteLength(kbAdd[0][0].callback_data, "utf8") <= 64);

  const kbRemove = blockSellerKeyboard(item, { isVip: true });
  assert.equal(kbRemove[0][0].text, "⭐ Bỏ lưu Seller");
  assert.equal(kbRemove[0][0].callback_data, "unvip_seller:467120204");
  assert.ok(Buffer.byteLength(kbRemove[0][0].callback_data, "utf8") <= 64);
});
