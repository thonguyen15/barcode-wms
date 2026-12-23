import test from "node:test";
import assert from "node:assert/strict";
import { buildGetListingButton, formatMercariListingText, formatMercariTitle } from "../src/listing_template.mjs";

test("formatMercariListingText includes activation lock + reset line for Apple devices (iPad/iPhone/MacBook/Watch)", () => {
  const out = formatMercariListingText({
    name: "iPad Air (5th Generation) Wi-Fi 256GB",
    category: "ipad",
    serial_clean: "F4N4JJ6WQM",
    condition: "美品です。一応写真参考お願い致します。",
    battery: "BT92%",
    coverage: "購入日：2023/02",
  });
  assert.equal(
    out,
    [
      "美品 iPad Air 第5世代 256GB BT92%",
      [
        "【状態】美品です。写真にてご確認ください。",
        "【シリアル】F4N4JJ6WQM",
        "【バッテリー】最大容量 92%",
        "【購入日】2023/02",
      ].join("\n"),
      [
        "動作確認済・初期化済・アクティベーションロック解除済。",
        "画像のものが全てです（スタンド除く）。即購入OK・丁寧に梱包し発送します。",
        "※中古品のため微細なスレ等はご容赦ください。完璧を求める方・神経質な方はご遠慮ください。",
      ].join("\n"),
    ].join("\n\n"),
  );
  assert.ok(out.length <= 256);
});

test("formatMercariListingText hides verification line for battery-less accessories and keeps 動作確認済 for else", () => {
  const bandOut = formatMercariListingText({
    name: "42mmケース用ナチュラルミラネーゼループ",
    category: "band",
    serial_clean: "2112224916",
    condition: "美品です。一応写真参考お願い致します。",
    battery: "",
    coverage: "",
  });
  assert.equal(bandOut.includes("動作確認済"), false);
  assert.equal(bandOut.includes("アクティベーションロック"), false);
  assert.ok(bandOut.includes("※中古品のため微細なスレ等はご容赦ください。"));

  const elseOut = formatMercariListingText({
    name: "Insta360 X5",
    category: "else",
    serial_clean: "SN123456",
    condition: "美品です。",
    battery: "",
    coverage: "",
  });
  assert.ok(elseOut.includes("動作確認済です。"));
  assert.equal(elseOut.includes("アクティベーションロック"), false);

  for (const sample of [
    { name: "Magic Keyboard for iPad Pro 11-inch", category: "keyboard" },
    { name: "Apple Pencil Pro", category: "pencil" },
    { name: "iPad mini Smart Folio Denim", category: "ipad" },
  ]) {
    const out = formatMercariListingText({ ...sample, condition: "美品です。" });
    assert.ok(out.includes("動作確認済です。"));
    assert.equal(out.includes("アクティベーションロック"), false);
  }
});

test("buildGetListingButton uses native Telegram copy_text when <= 256 chars and falls back otherwise", () => {
  const shortBtn = buildGetListingButton({
    id: 852,
    name: "iPad mini (6th generation) Wi-Fi 64GB",
    category: "ipad",
    serial_clean: "DL21677NGC",
    condition: "美品です。一応写真参考お願い致します。",
    battery: "BT83%",
    coverage: "購入日：2021/09",
  });
  assert.equal(shortBtn.text, "📋 GET");
  assert.ok(shortBtn.copy_text && shortBtn.copy_text.text.includes("美品 iPad mini 第6世代 64GB BT83%"));
  assert.equal("callback_data" in shortBtn, false);

  const longBtn = buildGetListingButton({
    id: 999,
    name: "iPad Pro",
    condition: "あ".repeat(260),
  });
  assert.equal(longBtn.callback_data, "get_listing:999");
});

test("formatMercariTitle translates English specs to Japanese, applies custom rules, and caps at 40 chars", () => {
  const watchTitle = formatMercariTitle({
    name: "Watch SE (3rd gen,GPS+Cell)Aluminum 40MM",
    condition: "美品です。",
    battery: "BT100%",
  });
  assert.ok(watchTitle.includes("Apple Watch SE 第3世代"));
  assert.ok(watchTitle.includes("40mm"));
  assert.ok(watchTitle.includes("BT100%"));
  assert.ok(watchTitle.length <= 40);

  const kbTitle = formatMercariTitle({
    name: "Magic Keyboards for iPad Pro 11-inch",
    condition: "目立った傷はございません。",
  });
  assert.equal(kbTitle, "美品 Magic Keyboard iPad Pro 11インチ");
  assert.ok(kbTitle.length <= 40);

  const customTitle = formatMercariTitle(
    { name: "Apple Pencil Pro", condition: "美品です。" },
    [{ from: "Apple Pencil Pro", to: "アップルペンシル プロ" }],
  );
  assert.equal(customTitle, "美品 アップルペンシル プロ");

  const veryLongTitle = formatMercariTitle({
    name: "MacBook Pro 16-inch M3 Max Space Black 64GB Unified Memory 2TB SSD",
    condition: "美品です。",
    battery: "BT98%",
  });
  assert.ok(veryLongTitle.length <= 40);
  assert.ok(veryLongTitle.endsWith("BT98%"));

  assert.equal(
    formatMercariTitle({ name: 'Magic Keyboard for iPad Air 11" Black', condition: "美品です。" }),
    "美品 Magic Keyboard iPad Air 11インチ ブラック",
  );
  assert.equal(
    formatMercariTitle({ name: "iPad Pro, 11-inch, 3rd Gen, Wi-Fi 256GB", condition: "美品です。", battery: "BT85%" }),
    "美品 iPad Pro 11インチ 第3世代 256GB BT85%",
  );
  assert.ok(
    formatMercariTitle({ name: "46mmケース用Black Unityスポーツループ", condition: "美品です。" }).includes("Black Unity"),
  );
});

test("formatMercariListingText marks Junk items with 【ジャンク】, omits 動作確認済, and uses junk disclaimer", () => {
  const out = formatMercariListingText({
    name: "iPad Air (5th Generation) Wi-Fi 256GB",
    category: "ipad",
    serial_clean: "F4N4JJ6WQM",
    condition: "ジャンク品（電源が入らない）",
    battery: "",
    coverage: "購入日：2023/02",
  });
  assert.ok(out.startsWith("【ジャンク】iPad Air 第5世代 256GB"));
  assert.equal(out.includes("動作確認済"), false);
  assert.equal(out.includes("美品"), false);
  assert.ok(out.includes("※ジャンク品のため動作保証なし・現状渡しとなります。"));
  assert.ok(out.length <= 256);
});

test("formatMercariListingText shortens AppleCare, adds アップルケア有り to title, and handles SIMフリー・残債なし", () => {
  const careWatch = formatMercariListingText({
    name: "Watch SE (3rd gen,GPS+Cell)Aluminum 40MM",
    category: "apple_watch",
    serial_clean: "DQY7Y4D20R",
    condition: "美品です。一応写真参考お願い致します。",
    battery: "BT100%",
    coverage: "購入日：アップルケアサービスが有り(2027/06/13まで保証付きですのでなんかあった時も安心です。）",
    note: "no",
  });
  const title = careWatch.split("\n")[0];
  assert.ok(title.includes("アップルケア有り"));
  assert.ok(title.length <= 40);
  assert.ok(careWatch.includes("【保証】アップルケア有り（2027/06/13まで）"));
  assert.ok(careWatch.length <= 256);

  const simFreeIpad = formatMercariListingText({
    name: "iPad (10th generation) Wifi + Cell 64GB",
    category: "ipad",
    serial_clean: "SN111",
    condition: "美品です。",
    battery: "BT100%",
    coverage: "購入日：2026/04 (2027/04/01まで保証付きですのでなんかあった時も安心です。）",
    note: "no",
  });
  assert.ok(simFreeIpad.includes("SIMフリー・残債なし。"));
  assert.ok(simFreeIpad.includes("【購入日】2026/04（保証 2027/04/01まで）"));
  assert.ok(simFreeIpad.length <= 256);

  const restrictedIphone = formatMercariListingText({
    name: "iPhone 15 128GB",
    category: "iphone",
    serial_clean: "SN222",
    condition: "美品です。",
    battery: "BT87%",
    note: "network restriction",
  });
  assert.equal(restrictedIphone.includes("SIMフリー・残債なし"), false);
});
