import test from "node:test";
import assert from "node:assert/strict";
import { clipHtmlCaption, createTelegram, prefetchPhoto, sendAlertMessage } from "../src/telegram.mjs";

test("prefetchPhoto downloads image bytes and rejects non-image responses", async () => {
  const sample = new Uint8Array([0xff, 0xd8, 0xff, 0xe0]);
  const ok = await prefetchPhoto("https://static.mercdn.net/c!/w=240/thumb/photos/m1_1.jpg", {
    fetchImpl: async () => new Response(sample, { status: 200, headers: { "content-type": "image/jpeg" } }),
  });
  assert.ok(ok);
  assert.equal(ok.contentType, "image/jpeg");
  assert.equal(ok.filename, "item.jpg");
  assert.deepEqual(Array.from(ok.bytes), [0xff, 0xd8, 0xff, 0xe0]);

  const html = await prefetchPhoto("https://static.mercdn.net/bad.jpg", {
    fetchImpl: async () => new Response("<html>err</html>", { status: 200, headers: { "content-type": "text/html" } }),
  });
  assert.equal(html, null);
});

test("createTelegram.sendPhoto uploads FormData when photo is a binary buffer", async () => {
  let captured = null;
  const tg = createTelegram("TOKEN123", {
    fetchImpl: async (url, init) => {
      captured = { url, init };
      return new Response(JSON.stringify({ ok: true, result: { message_id: 77 } }), { status: 200 });
    },
  });
  const res = await tg.sendPhoto({
    chat_id: "7818712996",
    photo: { bytes: new Uint8Array([1, 2, 3]), contentType: "image/jpeg", filename: "item.jpg" },
    caption: "<b>iPad</b>",
    parse_mode: "HTML",
    reply_markup: { inline_keyboard: [[{ text: "Open", url: "https://jp.mercari.com/item/m1" }]] },
  });
  assert.equal(res.ok, true);
  assert.equal(res.result.message_id, 77);
  assert.equal(captured.url, "https://api.telegram.org/botTOKEN123/sendPhoto");
  assert.ok(captured.init.body instanceof FormData);
  assert.equal(captured.init.body.get("chat_id"), "7818712996");
  assert.equal(captured.init.body.get("caption"), "<b>iPad</b>");
  assert.equal(captured.init.body.get("parse_mode"), "HTML");
  assert.ok(captured.init.body.get("photo") instanceof Blob);
});

test("sendAlertMessage uses photoBuffer first and falls back to photoUrl on failure", async () => {
  const calls = [];
  const telegram = {
    async sendPhoto(payload) {
      calls.push(payload.photo);
      if (payload.photo && payload.photo.bytes) return { ok: false, description: "upload failed" };
      return { ok: true, result: { message_id: 99 } };
    },
    async sendMessage() {
      return { ok: true, result: { message_id: 100 } };
    },
  };
  const res = await sendAlertMessage(telegram, {
    chatId: "7818712996",
    text: "hello",
    photoBuffer: { bytes: new Uint8Array([9, 8]), contentType: "image/jpeg", filename: "item.jpg" },
    photoUrl: "https://static.mercdn.net/m1.jpg",
  });
  assert.equal(res.ok, true);
  assert.equal(res.mode, "photo");
  assert.equal(res.messageId, 99);
  assert.equal(calls.length, 2);
  assert.ok(calls[0].bytes instanceof Uint8Array);
  assert.equal(calls[1], "https://static.mercdn.net/m1.jpg");
});

test("clipHtmlCaption preserves valid HTML tags and strips partial entities within maxLen", () => {
  const longHtml = `<b>¥50,000</b> | <code>${"A".repeat(980)}&amp;B</code>`;
  const clipped = clipHtmlCaption(longHtml, 1000);
  assert.ok(clipped.length <= 1000);
  assert.ok(clipped.endsWith("</code>"));
  assert.doesNotMatch(clipped, /&[a-z]{1,3}…/i);
});
