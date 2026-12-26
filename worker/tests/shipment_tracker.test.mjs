import test from "node:test";
import assert from "node:assert/strict";
import {
  parseEcoMercariHtml,
  parseJapanPostHtml,
  parseYamatoHtml,
  parseSagawaHtml,
  parseTrackingInput,
  classifyShippingStage,
  shouldNotifyShippingStage,
  checkTrackingStatus,
  isJapanQuietHour,
  normalizeSellerInput,
} from "../src/shipment_parsers.mjs";
import { checkDeliveredShipments } from "../src/shipment_tracker.mjs";

test("parseJapanPostHtml detects delivered and not-found states", () => {
  const deliveredHtml = `
    <table class="tableType01"><tr><td>7255-3392-4813</td></tr></table>
    <table class="tableType01">
      <tr><td>2026/12/05 17:14</td><td>引受</td></tr>
      <tr><td>2026/12/06 15:14</td><td>お届け先にお届け済み</td></tr>
    </table>
  `;
  const res = parseJapanPostHtml(deliveredHtml);
  assert.equal(res.found, true);
  assert.equal(res.delivered, true);
  assert.equal(res.latestDate, "2026/12/06 15:14");

  const missing = parseJapanPostHtml("お問い合わせ番号が見つかりません");
  assert.equal(missing.found, false);
  assert.equal(missing.delivered, false);
});

test("parseYamatoHtml detects delivered vs in-transit states", () => {
  const delivered = parseYamatoHtml(
    `<h4 class="tracking-invoice-block-state-title">配達完了</h4><div class="date">12月07日 11:20</div>`,
  );
  assert.equal(delivered.found, true);
  assert.equal(delivered.delivered, true);
  assert.equal(delivered.latestDate, "12月07日 11:20");

  const transit = parseYamatoHtml(
    `<h4 class="tracking-invoice-block-state-title">配達中</h4><div class="date">12月07日 08:28</div>`,
  );
  assert.equal(transit.found, true);
  assert.equal(transit.delivered, false);
});

test("parseTrackingInput handles URLs and bare 12-digit codes", () => {
  assert.equal(
    parseTrackingInput("https://trackings.post.japanpost.jp/services/srv/search/direct?locale=ja&reqCodeNo1=725533924813").carrierHint,
    "japanpost",
  );
  assert.equal(
    parseTrackingInput("https://toi.kuronekoyamato.co.jp/cgi-bin/tneko?type=1&no01=623524697902").carrierHint,
    "yamato",
  );
  const auto = parseTrackingInput("6235-2469-7902");
  assert.equal(auto.carrierHint, "auto");
  assert.equal(auto.code, "623524697902");
});

test("checkTrackingStatus falls back from Japan Post not-found to Yamato delivered", async () => {
  const urls = [];
  const res = await checkTrackingStatus("623524697902", {
    fetchImpl: async (url) => {
      urls.push(url);
      if (url.includes("japanpost")) {
        return { ok: true, text: async () => "お問い合わせ番号が見つかりません" };
      }
      return {
        ok: true,
        text: async () => `<h4 class="tracking-invoice-block-state-title">配達完了</h4><div class="date">12月07日 11:20</div>`,
      };
    },
  });
  assert.equal(urls.length, 2);
  assert.equal(res.carrier, "Yamato");
  assert.equal(res.delivered, true);
});

test("isJapanQuietHour returns true for 00:00-06:59 JST and false at 09:00 JST", () => {
  assert.equal(isJapanQuietHour(Date.parse("2026-12-06T18:00:00Z")), true);
  assert.equal(isJapanQuietHour(Date.parse("2026-12-07T00:00:00Z")), false);
});

test("normalizeSellerInput extracts IDs from raw values and Mercari profile URLs", () => {
  assert.equal(normalizeSellerInput("https://jp.mercari.com/user/profile/558578894?utm_source=ios"), "558578894");
  assert.equal(normalizeSellerInput("https://jp.mercari.com/shops/profile/abcShop_123"), "abcShop_123");
  assert.equal(normalizeSellerInput("558578894"), "558578894");
  assert.equal(normalizeSellerInput("not a valid url!!"), "");
});

test("parseSagawaHtml and checkTrackingStatus support Sagawa Express and classify stages", async () => {
  const sagawaTransit = parseSagawaHtml(`
    <span class="state">輸送中</span>
    <table class="table_okurijo_detail2">
      <tr><td>↓集荷</td><td>12/13 18:10</td><td>東京営業所</td></tr>
      <tr><td>↓輸送中</td><td>12/14 06:20</td><td>神奈川中継センター</td></tr>
    </table>
  `);
  assert.equal(sagawaTransit.found, true);
  assert.equal(sagawaTransit.delivered, false);
  assert.equal(sagawaTransit.statusText, "輸送中");
  assert.equal(sagawaTransit.latestDate, "12/14 06:20");
  assert.equal(classifyShippingStage(sagawaTransit.statusText, sagawaTransit.delivered).stage, "in_transit");

  const sagawaDone = parseSagawaHtml(`<span class="state">配達完了</span>`);
  assert.equal(sagawaDone.found, true);
  assert.equal(sagawaDone.delivered, true);
  assert.equal(classifyShippingStage("ご不在", false).stage, "absent");
  assert.equal(classifyShippingStage("配達中", false).stage, "out_for_delivery");

  assert.equal(
    parseTrackingInput("https://k2k.sagawa-exp.co.jp/p/web/okurijosearch.do?okurijoNo=401234567890").carrierHint,
    "sagawa",
  );

  const fallbackRes = await checkTrackingStatus("401234567890", {
    fetchImpl: async (url) => {
      if (url.includes("japanpost")) return { ok: true, text: async () => "お問い合わせ番号が見つかりません" };
      if (url.includes("kuronekoyamato")) return { ok: true, text: async () => "伝票番号未登録" };
      return { ok: true, text: async () => `<span class="state">配達中</span>` };
    },
  });
  assert.equal(fallbackRes.carrier, "Sagawa");
  assert.equal(fallbackRes.found, true);
  assert.equal(fallbackRes.statusText, "配達中");
});

test("shouldNotifyShippingStage alerts only on abnormal, absent, or delivered statuses", () => {
  assert.equal(shouldNotifyShippingStage(classifyShippingStage("配達完了", true)), true);
  assert.equal(shouldNotifyShippingStage(classifyShippingStage("お届け先にお届け済み", false)), true);
  assert.equal(shouldNotifyShippingStage(classifyShippingStage("ご不在のため持ち戻り", false)), true);
  assert.equal(shouldNotifyShippingStage(classifyShippingStage("配達中止", false)), true);
  assert.equal(shouldNotifyShippingStage(classifyShippingStage("差出人に返送", false)), true);
  assert.equal(shouldNotifyShippingStage(classifyShippingStage("宛先不明", false)), true);

  assert.equal(shouldNotifyShippingStage(classifyShippingStage("引受", false)), false);
  assert.equal(shouldNotifyShippingStage(classifyShippingStage("輸送中", false)), false);
  assert.equal(shouldNotifyShippingStage(classifyShippingStage("配達中", false)), false);
  assert.equal(shouldNotifyShippingStage(classifyShippingStage("再配達受付", false)), false);
});

test("checkDeliveredShipments silently saves normal transit states and alerts Telegram only on abnormal or delivered", async () => {
  const rows = [
    {
      id: 1,
      package_id: "PKG1",
      name: "Aw S10",
      mvd: "https://toi.kuronekoyamato.co.jp/cgi-bin/tneko?type=1&no01=623524697902",
      link: "https://jp.mercari.com/item/m36215641421?utm_medium=share&source_location=share&utm_source=ios",
      tracking_carrier: null,
      tracking_status: null,
      tracking_notified_status: null,
    },
  ];
  const batches = [];
  const mockDb = {
    execute: async (q) => (typeof q === "string" ? { rows: [] } : { rows }),
    batch: async (stmts) => {
      batches.push(stmts);
    },
  };
  const env = { __DB_CLIENT: mockDb, TELEGRAM_BOT_TOKEN: "tok" };
  const sent = [];
  const sendTelegram = async (_e, _m, body) => {
    sent.push(body);
    return { ok: true };
  };
  const daytimeMs = Date.parse("2026-12-18T02:00:00Z");

  const r1 = await checkDeliveredShipments(env, () => true, {
    nowMs: daytimeMs,
    sendTelegram,
    fetchImpl: async () => ({
      ok: true,
      text: async () => `<h4 class="tracking-invoice-block-state-title">配達中</h4><div class="date">12/18 09:00</div>`,
    }),
  });
  assert.equal(r1.changed, 0);
  assert.equal(sent.length, 0);
  assert.ok(batches[0].some((s) => s.sql.includes("tracking_status = ?") && s.args.includes("配達中")));

  rows[0].tracking_status = "配達中";
  const r2 = await checkDeliveredShipments(env, () => true, {
    nowMs: daytimeMs,
    sendTelegram,
    fetchImpl: async () => ({
      ok: true,
      text: async () => `<h4 class="tracking-invoice-block-state-title">配達中止</h4><div class="date">12/18 11:00</div>`,
    }),
  });
  assert.equal(r2.changed, 1);
  assert.equal(r2.delivered, 0);
  assert.equal(sent.length, 1);
  assert.ok(sent[0].text.includes("配達中止"));
  assert.ok(sent[0].text.includes("623524697902"));

  rows[0].tracking_status = "配達中止";
  rows[0].tracking_notified_status = "配達中止";
  const r3 = await checkDeliveredShipments(env, () => true, {
    nowMs: daytimeMs,
    sendTelegram,
    fetchImpl: async () => ({
      ok: true,
      text: async () => `<h4 class="tracking-invoice-block-state-title">配達中止</h4><div class="date">12/18 11:00</div>`,
    }),
  });
  assert.equal(r3.changed, 0);
  assert.equal(sent.length, 1);

  const r4 = await checkDeliveredShipments(env, () => true, {
    nowMs: daytimeMs,
    sendTelegram,
    fetchImpl: async () => ({
      ok: true,
      text: async () => `<h4 class="tracking-invoice-block-state-title">配達完了</h4><div class="date">12/18 15:00</div>`,
    }),
  });
  assert.equal(r4.changed, 1);
  assert.equal(r4.delivered, 1);
  assert.equal(sent.length, 2);
  assert.ok(sent[1].text.startsWith("📦 配達中止 → <b>配達完了</b> (12/18 15:00)"));
  assert.ok(sent[1].text.includes("🏷 <b>Aw S10</b>"));
  assert.ok(sent[1].text.includes(`🚚 MVD: <a href="https://toi.kuronekoyamato.co.jp/cgi-bin/tneko?type=1&amp;no01=623524697902">623524697902</a>`));
  assert.ok(sent[1].text.includes(`🔗 <a href="https://jp.mercari.com/item/m36215641421">Mercari · m36215641421</a>`));
  assert.equal(sent[1].text.includes("utm_medium"), false);
});

test("parseEcoMercariHtml and checkTrackingStatus support Eco Mercari Bin (SBS / saqura-web.com)", async () => {
  const notFound = parseEcoMercariHtml(
    `<input name="txtNewtype" type="text" value="該当する番号が見つかりません。" readonly="readonly" id="txtNewtype" />`,
  );
  assert.equal(notFound.found, false);
  assert.equal(notFound.carrier, "Eco Mercari");

  const delivered = parseEcoMercariHtml(`
    <input name="txtNewtype" type="text" value="置き配完了" id="txtNewtype" />
    <input name="txtShudate" type="text" value="2026/12/18 14:00" id="txtShudate" />
    <input name="txtHaidate" type="text" value="2026/12/19 11:30" id="txtHaidate" />
  `);
  assert.equal(delivered.found, true);
  assert.equal(delivered.delivered, true);
  assert.equal(delivered.statusText, "置き配完了");
  assert.equal(delivered.latestDate, "2026/12/19 11:30");
  assert.equal(classifyShippingStage(delivered.statusText, delivered.delivered).stage, "delivered");

  const parsedUrl = parseTrackingInput("https://www.saqura-web.com/SBS_LTRC/KF_5020.aspx?numberms=0518754027293");
  assert.equal(parsedUrl.carrierHint, "ecomercari");
  assert.equal(parsedUrl.code, "0518754027293");

  const fallbackRes = await checkTrackingStatus("0518754027293", {
    fetchImpl: async (url) => {
      if (url.includes("japanpost")) return { ok: true, text: async () => "お問い合わせ番号が見つかりません" };
      if (url.includes("kuronekoyamato")) return { ok: true, text: async () => "伝票番号未登録" };
      if (url.includes("sagawa")) return { ok: true, text: async () => "お荷物データが登録されておりません" };
      return {
        ok: true,
        text: async () => `<input name="txtNewtype" type="text" value="配達中" id="txtNewtype" /><input name="txtShudate" type="text" value="2026/12/19 09:00" id="txtShudate" />`,
      };
    },
  });
  assert.equal(fallbackRes.carrier, "Eco Mercari");
  assert.equal(fallbackRes.found, true);
  assert.equal(fallbackRes.statusText, "配達中");
});
