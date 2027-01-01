import test from "node:test";
import assert from "node:assert/strict";
import { parseTaskInput } from "../src/telegram_messages.mjs";
import { parsePayload } from "../src/item_utils.mjs";
import { ensureNotionColumns } from "../src/notion_sync.mjs";
import { blockSellerKeyboard } from "../../mercari-watcher/src/commands.mjs";
import { sendAlertMessage } from "../../mercari-watcher/src/telegram.mjs";
import { createSettings } from "../../mercari-watcher/src/settings.mjs";

test("parseTaskInput parses 1h30p as relative +90m instead of clock 01:30", () => {
  const before = Date.now();
  const res = parseTaskInput("Gọi khách 1h30p");
  const after = Date.now();
  assert.equal(res.title, "Gọi khách");
  assert.ok(res.dueMs >= before + 90 * 60000 - 100 && res.dueMs <= after + 90 * 60000 + 100);

  const clock = parseTaskInput("Meeting 14:30");
  assert.equal(clock.title, "Meeting");
  assert.ok(Number.isFinite(clock.dueMs) && clock.dueMs > before);
});

test("parsePayload handles numeric JSON fields and rejects non-object roots", () => {
  const parsed = parsePayload(JSON.stringify({ name: "iPhone", serial: 12345678, mvd: 623526515931, battery: 95 }));
  assert.equal(parsed.serial_clean, "12345678");
  assert.equal(parsed.mvd, "623526515931");
  assert.equal(parsed.battery, "95");
  assert.throws(() => parsePayload("null"));
  assert.throws(() => parsePayload("[1,2]"));
});

test("ensureNotionColumns runs ALTER TABLE only once per DB client", async () => {
  let count = 0;
  const db = {
    async execute() {
      count += 1;
      return { rows: [] };
    },
  };
  await ensureNotionColumns(db);
  await ensureNotionColumns(db);
  assert.equal(count, 1);
});

test("blockSellerKeyboard preserves 40-char Mercari Shop IDs within 64-byte callback_data", () => {
  const shopId = "shop_" + "a".repeat(35);
  const kb = blockSellerKeyboard({ shopId, id: "m12345678901" });
  const blockData = kb[0][0].callback_data;
  assert.ok(blockData.startsWith(`block_seller:${shopId}`));
  assert.ok(Buffer.byteLength(blockData, "utf8") <= 64);
});

test("sendAlertMessage returns failed result cleanly when telegram client is null", async () => {
  const res = await sendAlertMessage(null, { chatId: "123", text: "hi" });
  assert.equal(res.ok, false);
  assert.equal(res.mode, "failed");
});

test("settings.refresh hot-reloads dynamic watch_filter keys without restart", async () => {
  let dbSettings = { "watch_filter:1": JSON.stringify({ pollMinSec: 5, pollMaxSec: 10 }) };
  const store = {
    async getAllSettings() {
      return { ...dbSettings };
    },
    async setSetting(k, v) {
      dbSettings[k] = v;
    },
  };
  const settings = createSettings({ store, env: {} });
  await settings.load();
  assert.equal(JSON.parse(settings.get("watch_filter:1")).pollMinSec, 5);

  dbSettings["watch_filter:1"] = JSON.stringify({ pollMinSec: 1, pollMaxSec: 3 });
  dbSettings["watch_filter:2"] = JSON.stringify({ pollMinSec: 2, pollMaxSec: 4 });
  await settings.refresh();
  assert.equal(JSON.parse(settings.get("watch_filter:1")).pollMinSec, 1);
  assert.equal(JSON.parse(settings.get("watch_filter:2")).pollMinSec, 2);
});
