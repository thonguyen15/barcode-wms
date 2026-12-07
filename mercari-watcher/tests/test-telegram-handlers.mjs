import test from "node:test";
import assert from "node:assert/strict";
import { blockSellerKeyboard, extractSellerIdsFromText } from "../src/commands.mjs";
import { createTelegramHandlers } from "../src/telegram_handlers.mjs";

test("extractSellerIdsFromText parses Mercari user and shop profile links", () => {
  const ids = extractSellerIdsFromText(
    "check https://jp.mercari.com/user/profile/558578894?utm_source=ios and https://jp.mercari.com/shops/profile/abcShop_123",
  );
  assert.deepEqual(ids, ["558578894", "abcShop_123"]);
});

test("blockSellerKeyboard includes only Block Seller button", () => {
  const kb = blockSellerKeyboard({ id: "m75613210750", sellerId: "558578894" });
  assert.equal(kb.length, 1);
  assert.equal(kb[0].length, 1);
  assert.equal(kb[0][0].callback_data, "block_seller:558578894:m75613210750");
});

test("handleVipGroupMessage adds sellers posted to VIP group -5084425247", async () => {
  const added = [];
  const sent = [];
  const blockedSellers = new Set(["558578894"]);
  const vipSellers = new Set();
  const handlers = createTelegramHandlers({
    store: {
      addVipSeller: async (x) => added.push(x),
      unblockSeller: async () => true,
    },
    settings: { get: (k) => (k === "vip_group_chat_id" ? "-5084425247" : "") },
    getTelegram: () => ({ sendMessage: async (p) => sent.push(p) }),
    isAuthorizedUser: () => true,
    subscribers: new Set(),
    blockedSellers,
    vipSellers,
  });

  const handled = await handlers.handleVipGroupMessage({
    chat: { id: -5084425247 },
    from: { id: 7818712996 },
    text: "https://jp.mercari.com/user/profile/558578894?utm_source=ios",
  });
  assert.equal(handled, true);
  assert.equal(added.length, 1);
  assert.equal(added[0].sellerId, "558578894");
  assert.equal(vipSellers.has("558578894"), true);
  assert.equal(blockedSellers.has("558578894"), false);
  assert.equal(sent.length, 1);
});
