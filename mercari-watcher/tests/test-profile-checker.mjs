import test from "node:test";
import assert from "node:assert/strict";
import { createProfileChecker, formatProfileReport } from "../src/profile_checker.mjs";

function fakeSettingStore() {
  const map = new Map();
  return {
    map,
    async getSetting(k) {
      return map.has(k) ? map.get(k) : null;
    },
    async setSetting(k, v) {
      map.set(k, String(v));
    },
  };
}

test("profile checker skips before target hour and runs once per day after target hour", async () => {
  const store = fakeSettingStore();
  const reports = [];
  let currentNow = Date.parse("2026-12-07T01:30:00Z");

  const checker = createProfileChecker({
    store,
    searchMercari: async (cond) => {
      const st = cond.status[0];
      if (st === "STATUS_ON_SALE") return { numFound: 12, items: [] };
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
    sendReport: async (text) => reports.push(text),
    getSellerIds: () => ["558578894"],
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
  assert.match(reports[0], /558578894/);
  assert.match(reports[0], /Đang bán: <b>12<\/b>/);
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
