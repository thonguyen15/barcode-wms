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

test("blockSellerKeyboard includes Block Seller and Report SP buttons", () => {
  const kb = blockSellerKeyboard({ id: "m75613210750", sellerId: "558578894" });
  assert.equal(kb.length, 1);
  assert.equal(kb[0].length, 2);
  assert.equal(kb[0][0].callback_data, "block_seller:558578894:m75613210750");
  assert.equal(kb[0][1].callback_data, "report_item:m75613210750");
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

test("handleCallback report_item runs AI keyword suggestion and stores pending suggestions", async () => {
  const savedSettings = {};
  const sent = [];
  const answered = [];
  const handlers = createTelegramHandlers({
    store: {
      getAllSettings: async () => ({ ...savedSettings }),
      setSetting: async (k, v) => {
        savedSettings[k] = v;
      },
    },
    settings: { get: () => "" },
    getTelegram: () => ({
      answerCallbackQuery: async (p) => answered.push(p),
      sendMessage: async (p) => sent.push(p),
    }),
    isAuthorizedUser: () => true,
    subscribers: new Set(["7818712996"]),
    blockedSellers: new Set(),
    vipSellers: new Set(),
    fetchItemStatus: async () => ({
      ok: true,
      name: "iPad Pro 11 空箱のみ 化粧箱",
      description: "本体は付属しません。空箱のみです。",
      attributes: [],
    }),
    suggestExcludeKeywords: async () => [
      { keyword: "空箱", reason: "Chỉ bán hộp rỗng" },
      { keyword: "箱のみ", reason: "Chỉ bán hộp" },
    ],
  });

  await handlers.handleCallback({
    id: "cb1",
    from: { id: 7818712996 },
    message: { chat: { id: 7818712996 } },
    data: "report_item:m555666777",
  });

  assert.equal(answered.length, 1);
  const pending = JSON.parse(savedSettings.reported_keyword_suggestions || "[]");
  assert.equal(pending.length, 2);
  assert.equal(pending[0].keyword, "空箱");
  assert.equal(pending[0].itemId, "m555666777");
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /空箱/);
});
