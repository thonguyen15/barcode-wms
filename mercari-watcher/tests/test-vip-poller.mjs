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
  assert.equal(sentPayloads[0].reply_markup.inline_keyboard[0][0].text, "🚫 Block người bán");
});

test("formatAlert shows ⭐VIP badge and blockSellerKeyboard renders <=64-byte Block button", () => {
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

  const kb = blockSellerKeyboard(item);
  assert.equal(kb[0].length, 2);
  assert.equal(kb[0][0].text, "🚫 Block người bán");
  assert.equal(kb[0][0].callback_data, "block_seller:467120204:m79925868339");
  assert.equal(kb[0][1].text, "🚩 Report SP");
  assert.equal(kb[0][1].callback_data, "report_item:m79925868339");
  assert.ok(Buffer.byteLength(kb[0][0].callback_data, "utf8") <= 64);
});

test("alert dispatcher blocks items with battery under 80% in title, description, or attributes", async () => {
  const store = makeFakeStore();
  const sentPayloads = [];
  let detailCalls = 0;
  let minBatSetting = "80";
  const detailById = {
    m2: { description: "最大容量 79%", attributes: [] },
    m3: { description: "本体のみ", attributes: [{ name: "バッテリー最大容量", value: "79%以下" }] },
    m4: { description: "バッテリー最大容量 80%未満", attributes: [] },
    m5: { description: "バッテリー最大容量 80%", attributes: [] },
    m6: { description: "美品 動作良好", attributes: [] },
  };
  const { alert } = createAlertDispatcher({
    store,
    settings: {
      get: (k) => (k === "alert_chat_id" ? "-1001" : k === "min_battery_percent" ? minBatSetting : null),
    },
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
    blockedSellers: new Set(),
    vipSellers: new Set(),
    fetchItemDetail: async (id) => {
      detailCalls += 1;
      return detailById[id] || { description: "", attributes: [] };
    },
  });

  const now = Math.floor(Date.now() / 1000);
  const titleLow = await alert({ id: 1, name: "w" }, [
    { id: "m1", sellerId: "1", name: "iPhone 13 バッテリー75%", price: 30000, created: now },
  ]);
  assert.equal(titleLow.mode, "filtered");
  assert.equal(detailCalls, 0);

  for (const id of ["m2", "m3", "m4"]) {
    const res = await alert({ id: 1, name: "w" }, [
      { id, sellerId: "1", name: "iPhone 13 128GB", price: 30000, created: now },
    ]);
    assert.equal(res.mode, "filtered", `expected ${id} to be filtered`);
  }
  assert.equal(sentPayloads.length, 0);

  for (const id of ["m5", "m6"]) {
    const res = await alert({ id: 1, name: "w" }, [
      { id, sellerId: "1", name: "iPhone 13 128GB", price: 30000, created: now },
    ]);
    assert.equal(res.ok, true, `expected ${id} to pass`);
    assert.notEqual(res.mode, "filtered");
  }
  assert.equal(sentPayloads.length, 2);

  minBatSetting = "0";
  const allowLowWhenDisabled = await alert({ id: 1, name: "w" }, [
    { id: "m2", sellerId: "1", name: "iPhone 13 128GB", price: 30000, created: now },
  ]);
  assert.equal(allowLowWhenDisabled.ok, true);
  assert.notEqual(allowLowWhenDisabled.mode, "filtered");
  assert.equal(sentPayloads.length, 3);
});

test("alert dispatcher bypasses filters when product info is inconsistent between title and description", async () => {
  const store = makeFakeStore();
  const sentPayloads = [];
  const { alert } = createAlertDispatcher({
    store,
    settings: {
      get: (k) => (k === "alert_chat_id" ? "-1001" : k === "min_battery_percent" ? "80" : null),
    },
    getTelegram: () => ({
      sendMessage: async (p) => {
        sentPayloads.push(p);
        return { ok: true };
      },
    }),
    subscribers: new Set(),
    blockedSellers: new Set(),
    vipSellers: new Set(),
    fetchItemDetail: async () => ({ description: "美品 動作良好", attributes: [] }),
  });

  const now = Math.floor(Date.now() / 1000);
  const res = await alert({ id: 1, name: "w" }, [
    { id: "m99", sellerId: "1", name: "iPad 第10世代 128GB Wi-Fi", price: 50000, created: now },
  ]);
  assert.equal(res.ok, true);
  assert.notEqual(res.mode, "filtered");
  assert.equal(sentPayloads.length, 1);
});

test("vip poller makes zero API calls while paused and resumes immediately on unpause", async () => {
  const store = makeFakeStore();
  let fakeNow = 1_800_000_000_000;
  let paused = true;
  let calls = 0;
  const vipPoller = createVipPoller({
    store,
    searchMercari: async () => {
      calls += 1;
      return { items: [], numFound: 0 };
    },
    getVipSellers: () => new Set(["467120204"]),
    alert: async () => ({ ok: true, mode: "plain" }),
    now: () => fakeNow,
    isPaused: () => paused,
  });
  vipPoller.markBaselined(["467120204"]);

  await vipPoller.tick();
  fakeNow += 20_000;
  await vipPoller.tick();
  assert.equal(calls, 0);

  paused = false;
  await vipPoller.tick();
  assert.equal(calls, 1);
});

test("vip poller dispatches up to 5 head items in parallel without head-of-line blocking", async () => {
  const store = makeFakeStore();
  const fakeNow = 1_800_000_000_000;
  const created = Math.floor(fakeNow / 1000) - 5;
  const vipSet = new Set(["467120204"]);
  let inFlight = 0;
  let maxInFlight = 0;
  const finished = [];
  const tailBatches = [];

  const vipPoller = createVipPoller({
    store,
    searchMercari: async () => ({
      items: [1, 2, 3, 4, 5, 6, 7].map((n) => ({
        id: `m${n}`,
        sellerId: "467120204",
        name: `VIP ${n}`,
        price: "15000",
        created,
      })),
      numFound: 7,
    }),
    getVipSellers: () => vipSet,
    alert: async (_watch, items) => {
      if (items.length > 1) {
        tailBatches.push(items.map((it) => it.id));
        return { ok: true, mode: "plain" };
      }
      const id = items[0].id;
      inFlight += 1;
      if (inFlight > maxInFlight) maxInFlight = inFlight;
      await new Promise((r) => setTimeout(r, id === "m1" ? 80 : 5));
      inFlight -= 1;
      finished.push(id);
      return { ok: true, mode: "photo" };
    },
    now: () => fakeNow,
  });
  vipPoller.markBaselined(["467120204"]);

  await vipPoller.tick();

  assert.equal(maxInFlight, 5);
  assert.equal(finished[finished.length - 1], "m1");
  assert.deepEqual(tailBatches, [["m6", "m7"]]);
  assert.equal(store.alertRows.length, 7);
});
