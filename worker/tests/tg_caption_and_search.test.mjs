import test from "node:test";
import assert from "node:assert/strict";
import { buildStatusCopySerialButton, formatItemTelegramCaption } from "../src/tg_sync.mjs";
import { buildItemQuery } from "../src/item_utils.mjs";
import { refreshOrderTracking } from "../src/shipment_tracker.mjs";

test("formatItemTelegramCaption keeps tap-to-copy JSON without extracted serial line, and buildStatusCopySerialButton uses copy_text", () => {
  const caption = formatItemTelegramCaption(
    {
      mvd: "626209511981",
      name: "Watch SE (3rd gen) 40MM",
      serial: "DHG93WJX6F",
      condition: "美品です",
      battery: "BT100%",
      coverage: "2027/10/30",
      note: "claim",
    },
    "https://jp.mercari.com/item/m71647043389",
    "Xem chi tiết trên Web",
  );

  assert.ok(caption.startsWith('<code>{"mvd":"626209511981"'));
  assert.ok(caption.includes('</code>\n\n🔗 <a href="https://jp.mercari.com/item/m71647043389">Xem chi tiết trên Web</a>'));
  assert.equal(caption.includes("🔢"), false);
  assert.ok(caption.length <= 1024);

  const noSerial = formatItemTelegramCaption({ mvd: "123", name: "Test", serial: "" }, "");
  assert.ok(noSerial.startsWith('<code>{"mvd":"123"'));
  assert.ok(noSerial.endsWith("</code>"));
  assert.equal(noSerial.includes("🔢"), false);

  const longCaption = formatItemTelegramCaption(
    {
      mvd: "626209511981",
      name: "iPad Pro",
      serial: "SN123456789",
      condition: "A".repeat(700),
      battery: "BT95%",
      coverage: "",
      note: "B".repeat(700),
    },
    "https://jp.mercari.com/item/m123456789",
  );
  assert.ok(longCaption.length <= 1024);
  assert.ok(longCaption.startsWith('<code>{"mvd":"626209511981"'));
  assert.equal(longCaption.includes("🔢"), false);
  assert.ok(longCaption.includes('</code>\n\n🔗 <a href="https://jp.mercari.com/item/m123456789">Xem chi tiết trên Web</a>'));

  assert.deepEqual(buildStatusCopySerialButton("CHECKED", "DHG93WJX6F"), {
    text: "✅ CHECKED",
    copy_text: { text: "DHG93WJX6F" },
  });
  assert.deepEqual(buildStatusCopySerialButton("SOLD", "ABC123"), {
    text: "🔵 SOLD",
    copy_text: { text: "ABC123" },
  });
  assert.deepEqual(buildStatusCopySerialButton("CREATED", ""), {
    text: "🟡 CREATED",
    callback_data: "none",
  });
});

test("buildItemQuery searches by numeric id, Mercari item id link, serial, mvd, and package_id", () => {
  const byCode = buildItemQuery({ q: "m71647043389" });
  assert.ok(byCode.where.some((w) => w.includes("mvd LIKE ?") && w.includes("link LIKE ?")));
  assert.ok(byCode.params.includes("%m71647043389%"));

  const byId = buildItemQuery({ q: "#723" });
  assert.ok(byId.where.some((w) => w.includes("id = ?")));
  assert.ok(byId.params.includes(723));
});

test("refreshOrderTracking persists parsed carrier delivery date into notified_delivered_at", async () => {
  const executed = [];
  const db = {
    async execute(stmt) {
      const sql = typeof stmt === "string" ? stmt : stmt.sql;
      const args = typeof stmt === "string" ? [] : stmt.args || [];
      executed.push({ sql, args });
      if (/PRAGMA table_info/i.test(sql)) {
        return {
          rows: [
            { name: "tracking_carrier" },
            { name: "tracking_status" },
            { name: "tracking_notified_status" },
            { name: "tracking_updated_at" },
            { name: "tracking_checked_at" },
            { name: "notified_delivered_at" },
          ],
        };
      }
      if (/SELECT id, mvd, tracking_carrier/i.test(sql)) {
        return {
          rows: [{ id: 88, mvd: "623524697902", tracking_carrier: null, tracking_status: null, tracking_updated_at: null, notified_delivered_at: null }],
        };
      }
      return { rows: [] };
    },
  };
  const env = { __DB_CLIENT: db };
  const nowMs = Date.parse("2026-12-30T08:00:00Z");
  const res = await refreshOrderTracking(env, 88, "", {
    nowMs,
    fetchImpl: async (url) => {
      if (url.includes("kuronekoyamato")) {
        return {
          ok: true,
          text: async () => `<h4 class="tracking-invoice-block-state-title">配達完了</h4><div class="date">12/26 12:18</div>`,
        };
      }
      return { ok: true, text: async () => "お問い合わせ番号が見つかりません" };
    },
  });

  assert.equal(res.ok, true);
  assert.equal(res.delivered, true);
  assert.equal(res.notified_delivered_at, "2026-12-26T12:18:00+09:00");
  const updateCall = executed.find((e) => /UPDATE items/i.test(e.sql));
  assert.ok(updateCall);
  assert.ok(updateCall.sql.includes("notified_delivered_at"));
  assert.ok(updateCall.args.includes("2026-12-26T12:18:00+09:00"));
});
