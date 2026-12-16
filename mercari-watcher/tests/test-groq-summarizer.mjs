import test from "node:test";
import assert from "node:assert/strict";
import { resetModelCooldowns, summarizeDescription, suggestExcludeKeywords } from "../src/groq_summarizer.mjs";
import { formatAlert } from "../src/commands.mjs";

test("summarizeDescription returns concise Vietnamese summary from Groq response", async () => {
  let calledUrl = "";
  const summary = await summarizeDescription({
    apiKey: "gsk_test_12345678901234567890",
    name: "Apple Watch Series 9",
    description: "数回使用のみの美品です。箱・充電ケーブル・純正バンド付き。動作確認済み、傷なし。",
    fetchImpl: async (url) => {
      calledUrl = url;
      return {
        ok: true,
        json: async () => ({
          choices: [{ message: { content: "Đẹp như mới, dùng vài lần, không trầy. Đủ hộp, cáp sạc, dây zin." } }],
        }),
      };
    },
  });
  assert.equal(calledUrl, "https://api.groq.com/openai/v1/chat/completions");
  assert.equal(summary, "Đẹp như mới, dùng vài lần, không trầy. Đủ hộp, cáp sạc, dây zin.");
});

test("summarizeDescription returns empty string when key missing, description short, or API errors", async () => {
  assert.equal(await summarizeDescription({ apiKey: "", description: "long enough description text here" }), "");
  assert.equal(await summarizeDescription({ apiKey: "gsk_123", description: "ngắn" }), "");
  assert.equal(
    await summarizeDescription({
      apiKey: "gsk_test_12345678901234567890",
      description: "数回使用のみの美品です。箱・充電ケーブル・純正バンド付き。",
      fetchImpl: async () => ({ ok: false, status: 429 }),
    }),
    "",
  );
  assert.equal(
    await summarizeDescription({
      apiKey: "gsk_test_12345678901234567890",
      description: "数回使用のみの美品です。箱・充電ケーブル・純正バンド付き。",
      fetchImpl: async () => {
        throw new Error("timeout");
      },
    }),
    "",
  );
});

test("formatAlert displays AI summary with 🤖 when available and falls back to raw description", () => {
  const base = {
    id: "m123456",
    name: "Apple Watch Series 9",
    price: 24000,
    created: Math.floor(Date.now() / 1000),
    itemConditionId: 2,
    description: "箱・充電ケーブル付き。",
  };
  const withAi = formatAlert(base, "w", { summary: "Đẹp, đủ hộp và cáp sạc." });
  assert.match(withAi, /🤖 Đẹp, đủ hộp và cáp sạc\./);
  assert.doesNotMatch(withAi, /📝/);

  const fallback = formatAlert(base, "w", { summary: "" });
  assert.match(fallback, /📝 箱・充電ケーブル付き。/);
});

import { createAlertDispatcher } from "../src/alert_dispatch.mjs";

test("alert dispatcher sends Telegram immediately without waiting for Groq, then edits caption asynchronously", async () => {
  const sent = [];
  const edited = [];
  let resolveGroq;
  const groqPromise = new Promise((r) => {
    resolveGroq = r;
  });

  const { alert } = createAlertDispatcher({
    store: { getAllSettings: async () => ({}) },
    settings: { get: (k) => (k === "alert_chat_id" ? "1001" : k === "groq_api_key" ? "gsk_test_12345678901234567890" : "") },
    getTelegram: () => ({
      sendPhoto: async (p) => {
        sent.push(p);
        return { ok: true, result: { message_id: 777 } };
      },
      editMessageCaption: async (p) => {
        edited.push(p);
        return { ok: true };
      },
    }),
    subscribers: new Set(),
    blockedSellers: new Set(),
    vipSellers: new Set(),
    fetchItemDetail: async () => ({ description: "数回使用のみの美品です。箱・充電ケーブル付き。", attributes: [] }),
    summarizeDescription: () => groqPromise,
  });

  const res = await alert({ id: 1, name: "w" }, [
    {
      id: "m999001",
      sellerId: "12345",
      name: "Apple Watch Series 9",
      price: 25000,
      created: Math.floor(Date.now() / 1000),
      itemConditionId: 2,
      thumbnails: ["https://static.mercdn.net/thumb/1.jpg"],
    },
  ]);

  assert.equal(res.ok, true);
  assert.equal(sent.length, 1);
  assert.equal(edited.length, 0);
  assert.match(sent[0].caption, /📝/);

  resolveGroq("Đẹp như mới, đủ hộp và cáp sạc.");
  await new Promise((r) => setTimeout(r, 15));

  assert.equal(edited.length, 1);
  assert.equal(edited[0].message_id, 777);
  assert.match(edited[0].caption, /🤖 Đẹp như mới, đủ hộp và cáp sạc\./);
  assert.equal(edited[0].reply_markup.inline_keyboard[0][0].text, "🚫 Block người bán");
});

test("suggestExcludeKeywords parses Groq JSON and filters out generic brand/model names", async () => {
  const res = await suggestExcludeKeywords({
    apiKey: "gsk_test_12345678901234567890",
    name: "iPad Pro 11 空箱のみ 互換ケース",
    description: "本体なし、空箱のみです",
    existingKeywords: ["箱のみ"],
    fetchImpl: async () => ({
      ok: true,
      json: async () => ({
        choices: [
          {
            message: {
              content: JSON.stringify([
                { keyword: "iPad", reason: "generic" },
                { keyword: "空箱", reason: "Hộp rỗng" },
                { keyword: "箱のみ", reason: "Duplicate" },
                { keyword: "互換ケース", reason: "Ốp bên thứ 3" },
              ]),
            },
          },
        ],
      }),
    }),
  });
  assert.deepEqual(
    res.map((r) => r.keyword),
    ["空箱", "互換ケース"],
  );

  const fallback = await suggestExcludeKeywords({
    apiKey: "",
    name: "Apple Watch バンドのみ 社外品",
    description: "",
  });
  assert.deepEqual(
    fallback.map((r) => r.keyword),
    ["バンドのみ", "社外品"],
  );

  const nonAppleTitle = await suggestExcludeKeywords({
    apiKey: "",
    name: "（説明準備中）HEADWOLF TITAN 1 タブレット 本体 純正カバー付",
    description: "HEADWOLFのゲーミングタブレット",
  });
  assert.deepEqual(
    nonAppleTitle.map((r) => r.keyword),
    ["HEADWOLF TITAN", "HEADWOLF"],
  );

  const unrelatedSpecificVsGeneric = await suggestExcludeKeywords({
    apiKey: "gsk_test_12345678901234567890",
    name: "キャンバス トートバッグ iPad収納可能",
    description: "",
    fetchImpl: async () => ({
      ok: true,
      json: async () => ({
        choices: [
          {
            message: {
              content: JSON.stringify([
                { keyword: "バッグ", reason: "too broad" },
                { keyword: "トートバッグ", reason: "Túi tote không phải đồ Apple" },
              ]),
            },
          },
        ],
      }),
    }),
  });
  assert.deepEqual(
    unrelatedSpecificVsGeneric.map((r) => r.keyword),
    ["トートバッグ"],
  );
});

test("summarizeDescription rotates Groq models on 429 and falls back to Gemini when Groq exhausted", async () => {
  resetModelCooldowns();
  const triedModels = [];
  const rotated = await summarizeDescription({
    apiKey: "gsk_test_12345678901234567890",
    description: "数回使用のみの美品です。箱・充電ケーブル・純正バンド付き。",
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(init.body);
      triedModels.push(body.model);
      if (body.model === "openai/gpt-oss-20b") {
        return { ok: false, status: 429, headers: new Headers({ "retry-after": "60" }) };
      }
      return {
        ok: true,
        json: async () => ({ choices: [{ message: { content: "Đẹp, đủ hộp và phụ kiện." } }] }),
      };
    },
  });
  assert.equal(rotated, "Đẹp, đủ hộp và phụ kiện.");
  assert.deepEqual(triedModels, ["openai/gpt-oss-20b", "openai/gpt-oss-120b"]);

  resetModelCooldowns();
  const gemOut = await summarizeDescription({
    apiKey: "gsk_test_12345678901234567890",
    geminiApiKey: "AIza_test_key",
    description: "数回使用のみの美品です。箱・充電ケーブル・純正バンド付き。",
    fetchImpl: async (url) => {
      if (String(url).includes("api.groq.com")) {
        return { ok: false, status: 429, headers: new Headers() };
      }
      return {
        ok: true,
        json: async () => ({
          candidates: [{ content: { parts: [{ text: "Tóm tắt từ Gemini dự phòng." }] } }],
        }),
      };
    },
  });
  assert.equal(gemOut, "Tóm tắt từ Gemini dự phòng.");
  resetModelCooldowns();
});
