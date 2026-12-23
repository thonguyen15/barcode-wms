import test from "node:test";
import assert from "node:assert/strict";
import { buildGetListingButton, formatMercariListingText, formatMercariTitle } from "../src/listing_template.mjs";

test("formatMercariListingText produces exact Mercari listing format for iPad mini 6th gen", () => {
  const out = formatMercariListingText({
    name: "iPad mini (6th generation) Wi-Fi 64GB",
    serial_clean: "DL21677NGC",
    condition: "美品です。一応写真参考お願い致します。",
    battery: "BT83%",
    coverage: "購入日：2021/09",
  });
  assert.equal(
    out,
    [
      "超美品iPad mini 第6世代 64GB BT83%",
      "美品です。一応写真参考お願い致します。",
      "DL21677NGC、バッテリー最大容量 83%",
      "購入日：2021/09",
      "画像に写っているものがすべてです（ご確認ください）\n撮影用のスタンドはつきません",
    ].join("\n\n"),
  );
});

test("formatMercariListingText omits empty battery and coverage for accessories", () => {
  const out = formatMercariListingText({
    name: "42mmケース用ナチュラルミラネーゼループ",
    serial_clean: "2112224916",
    condition: "美品です。一応写真参考お願い致します。",
    battery: "",
    coverage: "",
  });
  assert.equal(
    out,
    [
      "超美品42mmナチュラルミラネーゼループ",
      "美品です。一応写真参考お願い致します。",
      "2112224916",
      "画像に写っているものがすべてです（ご確認ください）\n撮影用のスタンドはつきません",
    ].join("\n\n"),
  );
});

test("buildGetListingButton uses native Telegram copy_text when <= 256 chars and falls back otherwise", () => {
  const shortBtn = buildGetListingButton({
    id: 852,
    name: "iPad mini (6th generation) Wi-Fi 64GB",
    serial_clean: "DL21677NGC",
    condition: "美品です。一応写真参考お願い致します。",
    battery: "BT83%",
    coverage: "購入日：2021/09",
  });
  assert.equal(shortBtn.text, "📋 GET");
  assert.ok(shortBtn.copy_text && shortBtn.copy_text.text.includes("超美品iPad mini 第6世代 64GB BT83%"));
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
  assert.equal(kbTitle, "美品Magic Keyboard iPad Pro 11インチ");
  assert.ok(kbTitle.length <= 40);

  const customTitle = formatMercariTitle(
    { name: "Apple Pencil Pro", condition: "美品です。" },
    [{ from: "Apple Pencil Pro", to: "アップルペンシル プロ" }],
  );
  assert.equal(customTitle, "超美品アップルペンシル プロ");

  const veryLongTitle = formatMercariTitle({
    name: "MacBook Pro 16-inch M3 Max Space Black 64GB Unified Memory 2TB SSD",
    condition: "美品です。",
    battery: "BT98%",
  });
  assert.ok(veryLongTitle.length <= 40);
  assert.ok(veryLongTitle.endsWith("BT98%"));

  assert.equal(
    formatMercariTitle({ name: 'Magic Keyboard for iPad Air 11" Black', condition: "美品です。" }),
    "超美品Magic Keyboard iPad Air 11インチ ブラック",
  );
  assert.equal(
    formatMercariTitle({ name: "iPad Pro, 11-inch, 3rd Gen, Wi-Fi 256GB", condition: "美品です。", battery: "BT85%" }),
    "超美品iPad Pro 11インチ 第3世代 256GB BT85%",
  );
  assert.ok(
    formatMercariTitle({ name: "46mmケース用Black Unityスポーツループ", condition: "美品です。" }).includes("Black Unity"),
  );
});
