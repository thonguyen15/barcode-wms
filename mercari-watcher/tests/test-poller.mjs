import { test } from "node:test";
import assert from "node:assert/strict";
import { createPoller } from "../src/poller.mjs";

function fakeStore() {
  return {
    watches: [
      {
        id: 1,
        name: "keyboard",
        url: "https://jp.mercari.com/search?keyword=keyboard",
        paramsJson: JSON.stringify({ keyword: "keyboard" }),
        enabled: true,
        intervalSec: 5,
        lastRunAt: new Date(1000).toISOString(),
        lastError: null,
        createdAt: new Date(1000).toISOString(),
      },
    ],
    seen: new Set(),
    statusRows: {},
    alertRows: [],
    async listWatches() {
      return this.watches;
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
    async updateWatchRun(id, patch) {
      const w = this.watches.find((x) => x.id === id);
      Object.assign(w, patch);
    },
    async setStatus(key, valueJson) {
      this.statusRows[key] = valueJson;
    },
    async insertAlert(row) {
      this.alertRows.push(row);
    },
  };
}

const freshItem = (id, created) => ({ id: String(id), name: `item ${id}`, price: "1000", created, thumbnails: [] });

test("tick writes contract snapshot and alert rows only for sent alerts", async () => {
  const store = fakeStore();
  const baseTs = 10_000_000;
  let ts = baseTs;
  const sent = [];
  const poller = createPoller({
    store,
    searchMercari: async () => ({
      items: [freshItem(101, baseTs / 1000 - 30), freshItem(102, baseTs / 1000 - 30), freshItem(103, baseTs / 1000 - 30)],
      numFound: 3,
    }),
    alert: async (watch, items) => {
      sent.push(items.map((it) => it.id));
      return items[0].id === "102" ? { ok: true, mode: "plain" } : { ok: false, mode: "failed", description: "rejected" };
    },
    alertError: async () => { },
    now: () => ts,
    random: () => 0,
    getBudgetPerMinute: () => 36,
    getFreshWindowMin: () => 15,
    getTelegramLastError: () => "stale-token",
  });

  await poller.tick();

  assert.deepEqual(sent, [["101"], ["102"], ["103"]]);
  const sentOnly = store.alertRows.map((r) => r.itemId);
  assert.deepEqual(sentOnly, ["102"]);
  assert.equal(store.alertRows[0].mode, "plain");
  assert.equal(store.alertRows[0].watchId, 1);
  assert.equal(store.alertRows[0].name, "item 102");
  assert.equal(store.alertRows[0].price, "1000");
  assert.equal(store.alertRows[0].createdUnix, baseTs / 1000 - 30);
  assert.match(store.alertRows[0].sentAt, /^\d{4}-\d{2}-\d{2}T/);
  assert.equal(store.seen.has("102"), true);
  assert.equal(store.seen.has("101"), false);
  assert.equal(store.seen.has("103"), false);

  const snapshot = JSON.parse(store.statusRows.snapshot);
  assert.match(snapshot.updatedAt, /^\d{4}-\d{2}-\d{2}T/);
  assert.equal(snapshot.alertedToday, 1);
  assert.equal(snapshot.budgetUsedLastMinute, 1);
  assert.equal(snapshot.telegramLastError, "stale-token");
  assert.equal(snapshot.watches.length, 1);
  const w = snapshot.watches[0];
  assert.deepEqual(
    [w.id, w.name, w.enabled, w.intervalMs, w.consecutiveEmpty, w.lastNumFound, w.baselineDone],
    [1, "keyboard", true, 5000, 0, 3, true],
  );
  assert.equal(w.pausedUntil, null);
  assert.match(w.lastRunAt, /^\d{4}-\d{2}-\d{2}T/);
  assert.equal(w.lastError, null);
});

test("baseline run sends no alerts", async () => {
  const store = fakeStore();
  store.watches[0].lastRunAt = null;
  let alertCalls = 0;
  const poller = createPoller({
    store,
    searchMercari: async () => ({ items: [freshItem(201, 9)], numFound: 1 }),
    alert: async () => {
      alertCalls += 1;
      return { ok: true, mode: "plain" };
    },
    alertError: async () => { },
    now: () => 10_000_000,
  });
  await poller.tick();
  assert.equal(alertCalls, 0);
  assert.deepEqual(store.alertRows, []);
  const snapshot = JSON.parse(store.statusRows.snapshot);
  assert.equal(snapshot.watches[0].baselineDone, true);
});

test("budget change takes effect on next tick", async () => {
  const store = fakeStore();
  let budget = 2;
  let ts = 10_000_000;
  let polls = 0;
  const poller = createPoller({
    store,
    searchMercari: async () => {
      polls += 1;
      return { items: [], numFound: 0 };
    },
    alert: async () => ({ ok: true, mode: "plain" }),
    alertError: async () => { },
    now: () => ts,
    getBudgetPerMinute: () => budget,
  });
  await poller.tick();
  assert.equal(polls, 1);
  assert.equal(JSON.parse(store.statusRows.snapshot).budgetUsedLastMinute, 1);
  budget = 1;
  ts += 1000;
  await poller.tick();
  assert.equal(polls, 1);
  const snapshot = JSON.parse(store.statusRows.snapshot);
  assert.equal(snapshot.budgetUsedLastMinute, 1);
  assert.equal(snapshot.watches[0].lastNumFound, 0);
});

test("paused poller skips all Mercari API calls and resumes immediately when unpaused", async () => {
  const store = fakeStore();
  let ts = 10_000_000;
  let paused = true;
  let polls = 0;
  const poller = createPoller({
    store,
    searchMercari: async () => {
      polls += 1;
      return { items: [], numFound: 0 };
    },
    alert: async () => ({ ok: true, mode: "plain" }),
    alertError: async () => { },
    now: () => ts,
    isPaused: () => paused,
  });

  await poller.tick();
  ts += 10_000;
  await poller.tick();
  assert.equal(polls, 0);
  assert.equal(JSON.parse(store.statusRows.snapshot).paused, true);

  paused = false;
  await poller.tick();
  assert.equal(polls, 1);
  assert.equal(JSON.parse(store.statusRows.snapshot).paused, false);
});

test("head items run in parallel up to 5 at once so slow items do not block fast items behind them", async () => {
  const store = fakeStore();
  const baseTs = 10_000_000;
  const created = baseTs / 1000 - 10;
  const completedOrder = [];
  let inFlight = 0;
  let maxInFlight = 0;
  const tailBatches = [];
  const poller = createPoller({
    store,
    searchMercari: async () => ({
      items: [1, 2, 3, 4, 5, 6, 7].map((n) => freshItem(n, created)),
      numFound: 7,
    }),
    alert: async (_watch, items) => {
      if (items.length > 1) {
        tailBatches.push(items.map((it) => it.id));
        return { ok: true, mode: "plain" };
      }
      const id = items[0].id;
      inFlight += 1;
      if (inFlight > maxInFlight) maxInFlight = inFlight;
      const delayMs = id === "1" ? 80 : 5;
      await new Promise((r) => setTimeout(r, delayMs));
      inFlight -= 1;
      completedOrder.push(id);
      return id === "1" ? { ok: true, mode: "filtered", reason: "over_max_table" } : { ok: true, mode: "photo" };
    },
    alertError: async () => { },
    now: () => baseTs,
  });

  await poller.tick();

  assert.equal(maxInFlight, 5);
  assert.equal(completedOrder[completedOrder.length - 1], "1");
  assert.deepEqual(tailBatches, [["6", "7"]]);
  assert.equal(store.alertRows.length, 7);
});

test("previously filtered item dropping >=10% within watch price range re-triggers alert with priceDrop info", async () => {
  const seenMeta = new Map([
    ["m1", { itemId: "m1", price: 30000 }],
    ["m2", { itemId: "m2", price: 30000 }],
    ["m3", { itemId: "m3", price: 30000 }],
  ]);
  const alertHistory = new Map([
    ["m1", { hasSent: false, hasFiltered: true, lastFilteredPrice: 30000 }],
    ["m2", { hasSent: true, hasFiltered: false, lastFilteredPrice: 0 }],
    ["m3", { hasSent: false, hasFiltered: true, lastFilteredPrice: 30000 }],
  ]);
  const store = {
    ...fakeStore(),
    watches: [
      {
        id: 1,
        name: "ipad",
        url: "https://jp.mercari.com/search?keyword=ipad&price_min=10000&price_max=40000",
        paramsJson: JSON.stringify({ keyword: "ipad", priceMin: 10000, priceMax: 40000 }),
        enabled: true,
        intervalSec: 5,
        lastRunAt: new Date(1000).toISOString(),
        lastError: null,
        createdAt: new Date(1000).toISOString(),
      },
    ],
    async getSeenItems(ids) {
      const m = new Map();
      for (const id of ids) if (seenMeta.has(id)) m.set(id, seenMeta.get(id));
      return m;
    },
    async updateSeenPrice(id, price) {
      seenMeta.set(String(id), { itemId: String(id), price: Number(price) });
    },
    async getAlertHistoryByIds(ids) {
      const m = new Map();
      for (const id of ids) if (alertHistory.has(id)) m.set(id, alertHistory.get(id));
      return m;
    },
  };
  let ts = 10_000_000;
  const oldCreated = ts / 1000 - 3600;
  let currentItems = [
    { id: "m1", name: "iPad Air 5", price: "28500", created: oldCreated, thumbnails: [] },
    { id: "m2", name: "Already Sent iPad", price: "24000", created: oldCreated, thumbnails: [] },
    { id: "m3", name: "Still Too High", price: "26500", created: oldCreated, thumbnails: [] },
  ];
  const alerted = [];
  const poller = createPoller({
    store,
    searchMercari: async () => ({ items: currentItems, numFound: currentItems.length }),
    alert: async (_w, items) => {
      alerted.push(items[0]);
      if (items[0].id === "m3") return { ok: true, mode: "filtered", reason: "over_max_table" };
      alertHistory.set(items[0].id, { hasSent: true, hasFiltered: true, lastFilteredPrice: 30000 });
      return { ok: true, mode: "photo" };
    },
    alertError: async () => { },
    now: () => ts,
    random: () => 0,
  });

  await poller.tick();
  assert.deepEqual(alerted.map((x) => x.id), ["m3"]);
  assert.equal(alerted[0].priceDrop.dropPercent, 12);
  assert.equal(seenMeta.get("m3").price, 26500);

  ts += 10_000;
  currentItems = [
    { id: "m1", name: "iPad Air 5", price: "25500", created: oldCreated, thumbnails: [] },
    { id: "m2", name: "Already Sent iPad", price: "20000", created: oldCreated, thumbnails: [] },
    { id: "m3", name: "Still Too High", price: "26500", created: oldCreated, thumbnails: [] },
  ];
  await poller.tick();
  assert.deepEqual(alerted.map((x) => x.id), ["m3", "m1"]);
  assert.deepEqual(alerted[1].priceDrop, { oldPrice: 30000, newPrice: 25500, dropPercent: 15 });
  assert.equal(seenMeta.get("m1").price, 25500);

  ts += 10_000;
  await poller.tick();
  assert.equal(alerted.length, 2);
});

test("per-watch custom pollMinSec/pollMaxSec overrides global interval and prioritizes faster watches", async () => {
  const store = fakeStore();
  store.watches = [
    {
      id: 1,
      name: "mk",
      url: "https://jp.mercari.com/search?keyword=mk",
      paramsJson: JSON.stringify({ keyword: "mk" }),
      enabled: true,
      intervalSec: 5,
      lastRunAt: new Date(1000).toISOString(),
      lastError: null,
      createdAt: new Date(1000).toISOString(),
    },
    {
      id: 2,
      name: "aw",
      url: "https://jp.mercari.com/search?keyword=aw",
      paramsJson: JSON.stringify({ keyword: "aw" }),
      enabled: true,
      intervalSec: 5,
      lastRunAt: new Date(1000).toISOString(),
      lastError: null,
      createdAt: new Date(1000).toISOString(),
    },
  ];
  const pollOrder = [];
  let ts = 10_000_000;
  const poller = createPoller({
    store,
    searchMercari: async (cond) => {
      pollOrder.push(cond.keyword);
      return { items: [], numFound: 0 };
    },
    alert: async () => ({ ok: true, mode: "plain" }),
    alertError: async () => { },
    now: () => ts,
    random: () => 0.5,
    getBudgetPerMinute: () => 1,
    getPollMinSec: () => 5,
    getPollMaxSec: () => 15,
    getWatchPollRange: (id) => (id === 2 ? { pollMinSec: 1, pollMaxSec: 4 } : null),
  });

  await poller.tick();
  assert.deepEqual(pollOrder, ["aw"]);
  const awSnap = JSON.parse(store.statusRows.snapshot).watches.find((w) => w.id === 2);
  assert.equal(awSnap.intervalMs, 2500);
});

test("seen-only price drop updates seen price once and idle ticks avoid hammering listWatches or snapshot", async () => {
  const seenMeta = new Map([["m_seen_only", { itemId: "m_seen_only", price: 30000 }]]);
  let alertHistCalls = 0;
  let listWatchCalls = 0;
  let snapshotWrites = 0;
  const base = fakeStore();
  const store = {
    ...base,
    async listWatches() {
      listWatchCalls += 1;
      return base.watches;
    },
    async setStatus(k, v) {
      snapshotWrites += 1;
      base.statusRows[k] = v;
    },
    async getSeenItems(ids) {
      const m = new Map();
      for (const id of ids) if (seenMeta.has(id)) m.set(id, seenMeta.get(id));
      return m;
    },
    async updateSeenPrice(id, price) {
      seenMeta.set(String(id), { itemId: String(id), price: Number(price) });
    },
    async getAlertHistoryByIds() {
      alertHistCalls += 1;
      return new Map();
    },
  };
  let ts = 10_000_000;
  const oldCreated = ts / 1000 - 3600;
  const poller = createPoller({
    store,
    searchMercari: async () => ({
      items: [{ id: "m_seen_only", name: "Baseline iPad", price: "25000", created: oldCreated, thumbnails: [] }],
      numFound: 1,
    }),
    alert: async () => ({ ok: true, mode: "photo" }),
    alertError: async () => { },
    now: () => ts,
    random: () => 0,
  });

  await poller.tick();
  assert.equal(alertHistCalls, 1);
  assert.equal(seenMeta.get("m_seen_only").price, 25000);
  assert.equal(listWatchCalls, 1);
  assert.equal(snapshotWrites, 1);

  for (let i = 0; i < 6; i += 1) {
    ts += 500;
    await poller.tick();
  }
  assert.equal(listWatchCalls, 1);
  assert.equal(snapshotWrites, 1);

  ts += 10_000;
  await poller.tick();
  assert.equal(alertHistCalls, 1);
});

test("due watches poll concurrently and alert starts before slow insertSeenMany completes", async () => {
  const base = fakeStore();
  base.watches = [
    { ...base.watches[0], id: 1, name: "mk", paramsJson: JSON.stringify({ keyword: "mk" }) },
    { ...base.watches[0], id: 2, name: "aw", paramsJson: JSON.stringify({ keyword: "aw" }) },
  ];
  const events = [];
  const store = {
    ...base,
    async insertSeenMany(rows) {
      events.push("insertSeen_start");
      await new Promise((r) => setTimeout(r, 60));
      for (const r of rows) base.seen.add(String(r.itemId));
      events.push("insertSeen_end");
    },
  };
  const baseTs = 10_000_000;
  let searchInFlight = 0;
  let maxSearchInFlight = 0;
  const poller = createPoller({
    store,
    searchMercari: async (cond) => {
      searchInFlight += 1;
      if (searchInFlight > maxSearchInFlight) maxSearchInFlight = searchInFlight;
      await new Promise((r) => setTimeout(r, 25));
      searchInFlight -= 1;
      return cond.keyword === "aw"
        ? { items: [freshItem(901, baseTs / 1000 - 5)], numFound: 1 }
        : { items: [], numFound: 0 };
    },
    alert: async () => {
      events.push("alert_start");
      return { ok: true, mode: "photo" };
    },
    alertError: async () => { },
    now: () => baseTs,
  });

  await poller.tick();
  assert.equal(maxSearchInFlight, 2);
  assert.ok(events.indexOf("alert_start") < events.indexOf("insertSeen_end"), `expected alert before insertSeen finished: ${events.join(",")}`);
});

test("concurrent overlapping watches dedupe alerts and waitAlerts false never blocks or re-enters inFlight", async () => {
  const base = fakeStore();
  base.watches = [
    { ...base.watches[0], id: 1, name: "ipad", paramsJson: JSON.stringify({ keyword: "ipad" }) },
    { ...base.watches[0], id: 2, name: "ipad-pro", paramsJson: JSON.stringify({ keyword: "ipad-pro" }) },
  ];
  let ts = 10_000_000;
  let searchCalls = 0;
  let releaseSlow;
  const slowGate = new Promise((r) => { releaseSlow = r; });
  const alerted = [];
  const poller = createPoller({
    store: base,
    searchMercari: async (cond) => {
      searchCalls += 1;
      if (cond.keyword === "ipad-pro") await slowGate;
      return { items: [freshItem(902, ts / 1000 - 5)], numFound: 1 };
    },
    alert: async (_w, items) => {
      alerted.push(...items.map((it) => it.id));
      return { ok: true, mode: "photo" };
    },
    alertError: async () => { },
    now: () => ts,
  });

  await poller.tick({ waitAlerts: false });
  ts += 500;
  await poller.tick({ waitAlerts: false });
  assert.equal(searchCalls, 2);
  releaseSlow();
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(alerted, ["902"]);
});
