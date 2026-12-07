import test from "node:test";
import assert from "node:assert/strict";
import { createProfileChecker, extractInventoryCodes, formatProfileReport } from "../src/profile_checker.mjs";

function fakeSettingStore(inventoryRows = []) {
  const map = new Map();
  const rows = inventoryRows.map((r) => ({ ...r }));
  return {
    map,
    rows,
    async getSetting(k) {
      return map.has(k) ? map.get(k) : null;
    },
    async setSetting(k, v) {
      map.set(k, String(v));
    },
    async markInventoryInStockByCodes(codes) {
      const set = new Set(codes.map((c) => String(c).toUpperCase()));
      const updated = [];
      const alreadyInStock = [];
      for (const r of rows) {
        const match = set.has(String(r.serialClean || "").toUpperCase()) || set.has(String(r.packageId || "").toUpperCase());
        if (!match) continue;
        if (r.inventoryStatus === "UNKNOWN") {
          r.inventoryStatus = "IN_STOCK";
          updated.push(r);
        } else if (r.inventoryStatus === "IN_STOCK") {
          alreadyInStock.push(r);
        }
      }
      return { matched: [...updated, ...alreadyInStock], updated, alreadyInStock };
    },
  };
}

test("extractInventoryCodes extracts Apple serials and numeric IDs from descriptions", () => {
  const codes = extractInventoryCodes("超美品\nシリアル: KWGK2LT1P4\n管理番号：0212223319\nバッテリー98%");
  assert.deepEqual(codes, ["KWGK2LT1P4", "0212223319"]);
});

test("profile checker syncs UNKNOWN inventory to IN_STOCK and runs once per day after target hour", async () => {
  const store = fakeSettingStore([
    { id: 1, packageId: "PKG-1", serialClean: "KWGK2LT1P4", name: "iPad Pro", inventoryStatus: "UNKNOWN" },
    { id: 2, packageId: "0212223319", serialClean: "", name: "Watch Band", inventoryStatus: "UNKNOWN" },
    { id: 3, packageId: "PKG-3", serialClean: "CTGDTP292L", name: "AW SE3", inventoryStatus: "IN_STOCK" },
    { id: 4, packageId: "PKG-4", serialClean: "WAITSHIP01", name: "iPad 10", inventoryStatus: "UNKNOWN" },
    { id: 5, packageId: "PKG-5", serialClean: "SHIPPED001", name: "iPad 9", inventoryStatus: "UNKNOWN" },
  ]);
  const reports = [];
  let currentNow = Date.parse("2026-12-07T01:30:00Z");

  const checker = createProfileChecker({
    store,
    searchMercari: async (cond) => {
      const st = cond.status[0];
      if (st === "STATUS_ON_SALE") {
        return {
          numFound: 3,
          items: [
            { id: "m200001", name: "iPad Pro" },
            { id: "m200002", name: "Watch Band" },
            { id: "m200003", name: "AW SE3" },
          ],
        };
      }
      if (st === "STATUS_TRADING") {
        return {
          numFound: 2,
          items: [
            { id: "m100001", name: "iPad 10", price: 20000 },
            { id: "m100002", name: "iPad 9", price: 15000 },
          ],
        };
      }
      return { numFound: 36, items: [] };
    },
    fetchItemStatus: async (id) => ({
      ok: true,
      httpStatus: 200,
      id,
      name: id === "m100001" ? "iPad 10" : "iPad 9",
      price: id === "m100001" ? 20000 : 15000,
      status: "trading",
      txStatus: id === "m100001" ? "wait_shipping" : "wait_review",
    }),
    fetchItemDetail: async (id) => {
      if (id === "m200001") return { description: "シリアル KWGK2LT1P4", attributes: [] };
      if (id === "m200002") return { description: "番号 0212223319", attributes: [] };
      if (id === "m100001") return { description: "シリアル WAITSHIP01", attributes: [] };
      if (id === "m100002") return { description: "シリアル SHIPPED001", attributes: [] };
      return { description: "CTGDTP292L", attributes: [] };
    },
    sendReport: async (text) => reports.push(text),
    getSellerIds: () => ["473333926"],
    getTargetHour: () => 9,
    getTimeZone: () => "Asia/Ho_Chi_Minh",
    now: () => currentNow,
  });

  const early = await checker.tick();
  assert.equal(early.ran, false);
  assert.equal(early.reason, "before_hour");
  assert.equal(reports.length, 0);

  currentNow = Date.parse("2026-12-07T02:05:00Z");
  const first = await checker.tick();
  assert.equal(first.ran, true);
  assert.equal(reports.length, 1);
  assert.equal(store.rows[0].inventoryStatus, "IN_STOCK");
  assert.equal(store.rows[1].inventoryStatus, "IN_STOCK");
  assert.equal(store.rows[2].inventoryStatus, "IN_STOCK");
  assert.equal(store.rows[3].inventoryStatus, "IN_STOCK");
  assert.equal(store.rows[4].inventoryStatus, "UNKNOWN");
  assert.match(reports[0], /473333926/);
  assert.match(reports[0], /UNKNOWN → IN_STOCK/);
  assert.match(reports[0], /KWGK2LT1P4/);
  assert.match(reports[0], /0212223319/);
  assert.match(reports[0], /WAITSHIP01/);
  assert.match(reports[0], /Chưa ship: <b>1<\/b>/);
  assert.match(reports[0], /iPad 10/);
  assert.doesNotMatch(reports[0], /iPad 9/);

  const second = await checker.tick();
  assert.equal(second.ran, false);
  assert.equal(second.reason, "already_ran");
  assert.equal(reports.length, 1);
});

test("formatProfileReport handles zero unshipped items cleanly", () => {
  const txt = formatProfileReport(
    [{ sellerId: "12345", onSaleCount: 5, tradingCount: 0, soldOutCount: 10, totalSoldCount: 10, unshipped: [], waitReview: [] }],
    "2026-12-07",
  );
  assert.match(txt, /Profile 12345/);
  assert.match(txt, /Chưa ship: <b>0<\/b>/);
});
