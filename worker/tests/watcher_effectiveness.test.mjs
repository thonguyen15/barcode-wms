import test from "node:test";
import assert from "node:assert/strict";
import { computeWatcherEffectiveness, extractMercariId } from "../src/routes/watcher_effectiveness.mjs";
import { WATCHER_PAGE_HTML } from "../src/watcher_page.mjs";

test("extractMercariId extracts Mercari regular & Shops IDs and ignores Yahoo Furima", () => {
  assert.equal(extractMercariId("https://jp.mercari.com/item/m71647043389?utm_source=ios"), "m71647043389");
  assert.equal(extractMercariId("M1234567890"), "m1234567890");
  assert.equal(extractMercariId("https://jp.mercari.com/shops/product/2F3aBcDeFgHi"), "2F3aBcDeFgHi");
  assert.equal(extractMercariId("https://paypayfleamarket.yahoo.co.jp/item/z747195702"), "");
});

test("computeWatcherEffectiveness buckets sent, filtered, bare filtered, seenOnly, missed, and merges combos", () => {
  const watchMap = new Map([
    [9, "apple watch"],
    [17, "Ipad"],
  ]);
  const res = computeWatcherEffectiveness({
    firstAlertDate: "2026-12-10",
    watchMap,
    orders: [
      { id: 1, name: "Watch SE3", order_date: "2026-12-20", link: "https://jp.mercari.com/item/m11111111111", buy_price: 20000, profit: 5000, category: "apple_watch" },
      { id: 2, name: "Band Combo", order_date: "2026-12-20", link: "https://jp.mercari.com/item/m11111111111", buy_price: 2000, profit: 1000, category: "band" },
      { id: 3, name: "Watch SE3 Over", order_date: "2026-12-21", link: "m22222222222", buy_price: 30000, profit: 4000, category: "apple_watch" },
      { id: 8, name: "Watch Bare Filtered", order_date: "2026-12-21", link: "m66666666666", buy_price: 21000, profit: 2500, category: "apple_watch" },
      { id: 4, name: "iPad 9 Seen", order_date: "2026-12-22", link: "m33333333333", buy_price: 25000, profit: 3000, category: "ipad" },
      { id: 5, name: "iPad Missed", order_date: "2026-12-22", link: "m44444444444", buy_price: 40000, profit: 6000, category: "ipad" },
      { id: 6, name: "Yahoo Item", order_date: "2026-12-22", link: "z747195702", buy_price: 15000, profit: 2000, category: "apple_watch" },
      { id: 7, name: "Old Order", order_date: "2026-12-01", link: "m55555555555", buy_price: 10000, profit: 2000, category: "ipad" },
    ],
    alerts: [
      { watch_id: 9, item_id: "m11111111111", price: 22000, created_unix: 1798000000, sent_at: new Date(1798000015 * 1000).toISOString(), mode: "photo" },
      { watch_id: 9, item_id: "m22222222222", price: 33000, created_unix: 1798000000, sent_at: new Date(1798000010 * 1000).toISOString(), mode: "filtered:over_max_table:aw-se-3:33000>32000" },
      { watch_id: 9, item_id: "m66666666666", price: 21000, created_unix: 1798000000, sent_at: new Date(1798000012 * 1000).toISOString(), mode: "filtered" },
    ],
    seenRows: [
      { watch_id: 17, item_id: "m33333333333", price: 28000, first_seen_at: "2026-12-22T01:00:00Z" },
    ],
  });

  assert.equal(res.summary.totalMercari, 5);
  assert.equal(res.summary.yahooSkipped, 1);
  assert.equal(res.summary.beforeWatcherSkipped, 1);
  assert.equal(res.summary.sentCount, 1);
  assert.equal(res.summary.sentRate, 20);
  assert.equal(res.summary.sentProfit, 6000);
  assert.equal(res.summary.avgLagSec, 15);
  assert.equal(res.summary.filteredCount, 2);
  assert.equal(res.filtered.find((x) => x.code === "m66666666666")?.reason, "");
  assert.equal(res.summary.seenOnlyCount, 1);
  assert.equal(res.summary.missedCount, 1);
  assert.equal(res.summary.caughtAnyRate, 80);
  assert.equal(res.byWatch[0].watchName, "apple watch");
  assert.equal(res.byWatch[0].sentCount, 1);
  assert.equal(res.byWatch[0].filteredCount, 2);
});

test("WATCHER_PAGE_HTML contains effectiveness & pending-block DOM hooks and valid inline JS", () => {
  for (const id of [
    "effBox",
    "effMonth",
    "effAllBtn",
    "effRefreshBtn",
    "effMeta",
    "effCards",
    "effByWatchBody",
    "effTableBody",
    "pendingBlockBox",
    "pendingBlockCount",
    "pendingBlockBody",
  ]) {
    assert.ok(WATCHER_PAGE_HTML.includes(`id="${id}"`), `Missing #${id}`);
  }
  const m = WATCHER_PAGE_HTML.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(m, "Missing inline <script>");
  assert.doesNotThrow(() => new Function(m[1]));
});
