import test from "node:test";
import assert from "node:assert/strict";
import { summarizeDescription } from "../src/groq_summarizer.mjs";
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
