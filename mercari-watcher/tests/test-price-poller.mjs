import test from "node:test";
import assert from "node:assert/strict";
import { createPricePoller, formatPriceDropAlert } from "../src/price_poller.mjs";

function fakePriceStore(initial = []) {
  const rows = new Map(initial.map((r) => [r.itemId, { ...r }]));
  return {
    rows,
    async listPriceWatches() {
      return [...rows.values()];
    },
    async updatePriceWatchPrice(itemId, newPrice) {
      const r = rows.get(itemId);
      if (r) r.lastPrice = newPrice;
    },
    async removePriceWatch(itemId) {
      return rows.delete(itemId);
    },
  };
}

test("price poller alerts on price drop and updates lastPrice", async () => {
  const store = fakePriceStore([
    { itemId: "m111111", name: "iPad Air", initialPrice: 30000, lastPrice: 30000 },
  ]);
  const alerts = [];
  const poller = createPricePoller({
    store,
    fetchItemStatus: async () => ({
      ok: true,
      httpStatus: 200,
      id: "m111111",
      name: "iPad Air",
      price: 27000,
      status: "on_sale",
    }),
    alertPriceDrop: async (info) => alerts.push(info),
    now: () => 100000,
  });

  await poller.tick();
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].oldPrice, 30000);
  assert.equal(alerts[0].newPrice, 27000);
  assert.equal(store.rows.get("m111111").lastPrice, 27000);

  const msg = formatPriceDropAlert(alerts[0]);
  assert.match(msg, /GIẢM GIÁ/);
  assert.match(msg, /30,000/);
  assert.match(msg, /27,000/);
  assert.match(msg, /m111111/);
});

test("price poller removes item when status changes from on_sale or returns 404", async () => {
  const store = fakePriceStore([
    { itemId: "m222222", name: "Sold Item", initialPrice: 10000, lastPrice: 10000 },
    { itemId: "m333333", name: "Deleted Item", initialPrice: 12000, lastPrice: 12000 },
  ]);
  const alerts = [];
  const poller = createPricePoller({
    store,
    fetchItemStatus: async (id) =>
      id === "m222222"
        ? { ok: true, httpStatus: 200, id, name: "Sold Item", price: 10000, status: "trading" }
        : { ok: false, httpStatus: 404, id, name: "", price: 0, status: "" },
    alertPriceDrop: async (info) => alerts.push(info),
    now: () => 100000,
  });

  await poller.tick();
  assert.equal(alerts.length, 0);
  assert.equal(store.rows.size, 0);
});

test("price poller skips during quiet hours", async () => {
  const store = fakePriceStore([
    { itemId: "m444444", name: "Quiet Item", initialPrice: 15000, lastPrice: 15000 },
  ]);
  let called = 0;
  const poller = createPricePoller({
    store,
    fetchItemStatus: async () => {
      called += 1;
      return { ok: true, httpStatus: 200, id: "m444444", name: "Quiet Item", price: 10000, status: "on_sale" };
    },
    alertPriceDrop: async () => {},
    isQuietHour: () => true,
    now: () => 100000,
  });

  await poller.tick();
  assert.equal(called, 0);
});
