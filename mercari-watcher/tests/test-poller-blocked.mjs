import { test } from "node:test";
import assert from "node:assert/strict";
import { createPoller } from "../src/poller.mjs";

function makeStore() {
  const seen = new Map();
  const alerts = [];
  const watches = [
    {
      id: 1,
      name: "iPad",
      paramsJson: JSON.stringify({ keyword: "ipad", priceMin: 5000, priceMax: 80000 }),
      intervalSec: 15,
      enabled: 1,
      lastRunAt: "2026-01-01T00:00:00.000Z",
      lastError: null,
    },
  ];
  let histCalls = 0;
  return {
    seen,
    alerts,
    get histCalls() {
      return histCalls;
    },
    async listWatches() { return watches; },
    async getSeenItems(ids) {
      const out = new Map();
      for (const id of ids) if (seen.has(String(id))) out.set(String(id), seen.get(String(id)));
      return out;
    },
    async insertSeenMany(rows) {
      for (const r of rows) seen.set(String(r.itemId), { itemId: String(r.itemId), price: Number(r.price) });
    },
    async deleteSeen(ids) { for (const id of ids) seen.delete(String(id)); },
    async insertAlert(row) { alerts.push(row); },
    async updateWatchRun() {},
    async setStatus() {},
    async getAlertHistoryByIds() {
      histCalls += 1;
      return new Map();
    },
  };
}

test("poller drops blocked sellers before head/tail slicing and skips price-drop queries for them", async () => {
  const store = makeStore();
  const blocked = new Set(["spam-1", "shop-bad"]);
  const baseTs = 10_000_000;
  let ts = baseTs;
  const created = Math.floor(baseTs / 1000) - 5;
  const spamItems = Array.from({ length: 6 }, (_, i) => ({
    id: `m_spam_${i}`,
    name: `Spam ${i}`,
    price: 30000,
    created,
    sellerId: i % 2 === 0 ? "spam-1" : "",
    shopId: i % 2 === 1 ? "shop-bad" : "",
    thumbnails: [],
  }));
  const goodItems = [
    { id: "m_good_1", name: "Good 1", price: 25000, created, sellerId: "ok-1", thumbnails: [] },
    { id: "m_good_2", name: "Good 2", price: 26000, created, sellerId: "ok-2", thumbnails: [] },
  ];
  const batches = [];
  const logs = [];
  let searchCalls = 0;
  let page = [...spamItems, ...goodItems];

  const poller = createPoller({
    store,
    searchMercari: async () => {
      searchCalls += 1;
      return { items: page, numFound: page.length };
    },
    alert: async (_w, items) => {
      batches.push(items.map((it) => it.id));
      return { ok: true, mode: "photo" };
    },
    alertError: async () => {},
    isBlockedSeller: (it) => blocked.has(String(it?.sellerId || it?.shopId || "")),
    log: (e) => logs.push(e),
    now: () => ts,
  });

  await poller.tick();
  assert.deepEqual(batches.sort(), [["m_good_1"], ["m_good_2"]]);
  assert.equal(store.seen.size, 8);
  assert.equal(store.alerts.length, 2);
  assert.equal(logs.find((e) => e.msg === "polled")?.blockedSkipped, 6);

  ts += 20_000;
  page = [{ ...spamItems[0], price: 20000 }];
  await poller.tick();
  assert.equal(searchCalls, 2);
  assert.equal(store.histCalls, 0);
  assert.equal(batches.length, 2);
});
