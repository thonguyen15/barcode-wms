import test from "node:test";
import assert from "node:assert/strict";
import { classifyItemType, createSellerSpamTracker } from "../src/seller_spam_detector.mjs";

test("classifyItemType distinguishes Magic Keyboard from iPad and falls back to watch name", () => {
  assert.equal(classifyItemType({ name: "iPad Pro 11 Magic Keyboard" }, "ipad").key, "magic_keyboard");
  assert.equal(classifyItemType({ name: "Apple Watch SE3 40mm" }, "aw").key, "apple_watch");
  assert.equal(classifyItemType({ name: "iPad Air 第5世代 64GB" }, "ipad").key, "ipad");
  assert.equal(classifyItemType({ name: "MacBook Air M2" }, "mac").key, "macbook");
  assert.equal(classifyItemType({ name: "Apple Pencil 第2世代" }, "ipad").key, "apple_pencil");
  assert.equal(classifyItemType({ name: "美品 本体のみ" }, "Sony Headphone").label, "Sony Headphone");
});

test("createSellerSpamTracker flags seller with >=3 same-type items in 15m and ignores mixed, old, VIP, or blocked sellers", () => {
  const tracker = createSellerSpamTracker({ windowMs: 15 * 60 * 1000, threshold: 3 });
  const nowMs = 1_800_000_000_000;
  const nowSec = Math.floor(nowMs / 1000);
  const blockedSellers = new Set(["blocked-1"]);
  const vipSellers = new Set(["vip-1"]);

  const mixed = tracker.recordItems(
    [
      { id: "m1", sellerId: "seller-mix", name: "iPad 9 64GB", price: 25000, created: nowSec - 60 },
      { id: "m2", sellerId: "seller-mix", name: "iPad Pro 11 Magic Keyboard", price: 18000, created: nowSec - 50 },
      { id: "m3", sellerId: "seller-mix", name: "Apple Watch SE2", price: 20000, created: nowSec - 40 },
    ],
    { watchName: "ipad", nowMs, blockedSellers, vipSellers },
  );
  assert.equal(mixed.length, 0);

  const oldIncluded = tracker.recordItems(
    [
      { id: "m10", sellerId: "seller-old", name: "iPad 9", price: 20000, created: nowSec - 1200 },
      { id: "m11", sellerId: "seller-old", name: "iPad 10", price: 30000, created: nowSec - 300 },
      { id: "m12", sellerId: "seller-old", name: "iPad Air 5", price: 45000, created: nowSec - 60 },
    ],
    { watchName: "ipad", nowMs, blockedSellers, vipSellers },
  );
  assert.equal(oldIncluded.length, 0);

  const vipOrBlocked = tracker.recordItems(
    [
      { id: "m20", sellerId: "vip-1", name: "iPad 9", price: 20000, created: nowSec - 30 },
      { id: "m21", sellerId: "vip-1", name: "iPad 10", price: 30000, created: nowSec - 20 },
      { id: "m22", sellerId: "vip-1", name: "iPad 11", price: 40000, created: nowSec - 10 },
      { id: "m23", sellerId: "blocked-1", name: "iPad 9", price: 20000, created: nowSec - 30 },
      { id: "m24", sellerId: "blocked-1", name: "iPad 10", price: 30000, created: nowSec - 20 },
      { id: "m25", sellerId: "blocked-1", name: "iPad 11", price: 40000, created: nowSec - 10 },
    ],
    { watchName: "ipad", nowMs, blockedSellers, vipSellers },
  );
  assert.equal(vipOrBlocked.length, 0);

  const burst1 = tracker.recordItems(
    [
      { id: "m31", sellerId: "spammer-1", name: "Apple Watch S9 41mm", price: 30000, created: nowSec - 300 },
      { id: "m32", sellerId: "spammer-1", name: "Apple Watch SE3 40mm", price: 28000, created: nowSec - 120 },
      { id: "m33", sellerId: "spammer-1", name: "Apple Watch S10 42mm", price: 45000, created: nowSec - 10 },
    ],
    { watchName: "apple watch", nowMs, blockedSellers, vipSellers },
  );
  assert.equal(burst1.length, 1);
  assert.equal(burst1[0].sellerId, "spammer-1");
  assert.equal(burst1[0].itemType, "Apple Watch");
  assert.equal(burst1[0].itemCount, 3);

  const duplicatePoll = tracker.recordItems(
    [
      { id: "m31", sellerId: "spammer-1", name: "Apple Watch S9 41mm", price: 30000, created: nowSec - 300 },
      { id: "m32", sellerId: "spammer-1", name: "Apple Watch SE3 40mm", price: 28000, created: nowSec - 120 },
      { id: "m33", sellerId: "spammer-1", name: "Apple Watch S10 42mm", price: 45000, created: nowSec - 10 },
    ],
    { watchName: "apple watch", nowMs: nowMs + 5000, blockedSellers, vipSellers },
  );
  assert.equal(duplicatePoll.length, 0);
});
