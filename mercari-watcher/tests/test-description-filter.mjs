import { test } from "node:test";
import assert from "node:assert/strict";
import {
  normalizeJapaneseProductText,
  extractItemInfo,
  matchesDescriptionFilter,
  shortenTitle,
} from "../src/description_filter.mjs";
import { formatAlert } from "../src/commands.mjs";

test("normalizeJapaneseProductText unifies Japanese generation and full-width variants", () => {
  const variants = [
    "Apple Watch SE3 40mm",
    "Apple Watch SE 第三世代 GPS",
    "Apple Watch SE (第3世代)",
    "Apple Watch SE 3rd gen",
    "アップルウォッチ ＳＥ３",
  ];
  const query = normalizeJapaneseProductText("apple watch se3");
  assert.equal(query, "apple watch se3");
  for (const v of variants) {
    const norm = normalizeJapaneseProductText(v);
    assert.ok(norm.includes(query), `expected "${norm}" to include "${query}" (from "${v}")`);
  }
});

test("extractItemInfo parses battery percent and defect flags", () => {
  const good = extractItemInfo("バッテリー最大容量 94％ 美品");
  assert.equal(good.batteryPercent, 94);
  assert.equal(good.defects.length, 0);

  const bad = extractItemInfo("ジャンク品 液晶割れ 最大容量: 78%");
  assert.equal(bad.batteryPercent, 78);
  assert.deepEqual(
    bad.defects.map((d) => d.key),
    ["ジャンク", "液晶割れ"],
  );
  assert.deepEqual(
    bad.defects.map((d) => d.label),
    ["ジャンク/Junk", "Nứt/vỡ màn"],
  );
});

test("custom aliasesText and defectsText override defaults", () => {
  const norm = normalizeJapaneseProductText("マック エアー M3", {
    aliasesText: "マック エアー=macbook air",
  });
  assert.equal(norm, "macbook air m3");

  const info = extractItemInfo("背面割れ あり", {
    defectsText: "背面割れ=Vỡ mặt lưng",
  });
  assert.deepEqual(
    info.defects.map((d) => d.label),
    ["Vỡ mặt lưng"],
  );
});

test("matchesDescriptionFilter enforces include, exclude, battery, and junk rules", () => {
  const pass = matchesDescriptionFilter({
    name: "アップルウォッチ SE 第三世代",
    description: "バッテリー最大容量92% 動作良好",
    includeKeywords: ["apple watch se3"],
    excludeKeywords: ["44mm"],
    minBattery: 85,
    excludeJunk: true,
  });
  assert.equal(pass.matched, true);

  const lowBat = matchesDescriptionFilter({
    name: "Apple Watch SE 第3世代",
    description: "最大容量 79%",
    includeKeywords: ["apple watch se3"],
    minBattery: 85,
  });
  assert.equal(lowBat.matched, false);
  assert.equal(lowBat.reason, "low_battery:79");

  const junk = matchesDescriptionFilter({
    name: "Apple Watch SE3",
    description: "ジャンク 電源が入らない",
    includeKeywords: ["apple watch se3"],
    excludeJunk: true,
  });
  assert.equal(junk.matched, false);
  assert.equal(junk.reason, "defect:ジャンク");
});

test("shortenTitle applies default and custom abbreviations, removes colors, series variants, and redundant battery", () => {
  assert.equal(shortenTitle("Apple Watch Series 9 GPSモデル 41mm ミッドナイト"), "AW S9 GPS 41mm");
  assert.equal(shortenTitle("Apple Watch Series1 series1 SERIES10"), "AW S1 S1 S10");
  assert.equal(shortenTitle("超美品 MacBook Pro 14インチ スペースグレイ"), "超美品 MBP 14インチ");
  assert.equal(
    shortenTitle("Apple Watch Series 9 41mm バッテリー98% (Midnight)", undefined, { stripBattery: true }),
    "AW S9 41mm",
  );
  assert.equal(
    shortenTitle("超美品 Apple Watch SE 第2世代", "超美品=\napple watch=aw\n第2世代=2"),
    "aw SE 2",
  );
  const alertText = formatAlert(
    {
      id: "m123456",
      name: "Apple Watch Series9 41mm ミッドナイト バッテリー95%",
      price: 32000,
      created: Math.floor(Date.now() / 1000),
      itemConditionId: 2,
    },
    "watch",
    { titleAbbreviations: "apple watch=AW\nseries=S\nミッドナイト=" },
  );
  assert.ok(alertText.startsWith("<b>¥32,000</b> | 🔋95% | AW S9 41mm"));
});

test("matchesDescriptionFilter enforces per-model conditional price rules on a single watch", () => {
  const rules = "ipad 9 < 30000\nipad 8 < 20000\nipad pro 11 <= 70000";

  assert.equal(
    matchesDescriptionFilter({ name: "iPad 第9世代 64GB", price: 28000, priceRulesText: rules }).matched,
    true,
  );
  assert.equal(
    matchesDescriptionFilter({ name: "iPad 第9世代 64GB", price: 30000, priceRulesText: rules }).matched,
    false,
  );
  assert.equal(
    matchesDescriptionFilter({ name: "アイパッド 8世代 Wi-Fi", price: 19500, priceRulesText: rules }).matched,
    true,
  );
  assert.equal(
    matchesDescriptionFilter({ name: "アイパッド 8世代 Wi-Fi", price: 25000, priceRulesText: rules }).matched,
    false,
  );
  assert.equal(
    matchesDescriptionFilter({ name: "iPad Pro 11インチ M2", price: 70000, priceRulesText: rules }).matched,
    true,
  );
  assert.equal(
    matchesDescriptionFilter({ name: "iPad Air 5 64GB", price: 15000, priceRulesText: rules }).matched,
    false,
  );
  assert.equal(
    matchesDescriptionFilter({ name: "iPad Air 5 64GB", price: 15000, priceRulesText: `${rules}\n* <= 15000` }).matched,
    true,
  );
});

test("matchesDescriptionFilter applies titleAbbreviations before price rules and matches non-adjacent tokens across title/description/tags", () => {
  const rules = "MK M4 < 30000\nAW S9 < 25000";

  assert.equal(
    matchesDescriptionFilter({
      name: '超美品Magic Keyboard 11" M4',
      description: "",
      price: 28000,
      priceRulesText: rules,
    }).matched,
    true,
  );
  assert.equal(
    matchesDescriptionFilter({
      name: "マジックキーボード 11インチ",
      description: "対応機種: iPad Pro M4モデル",
      price: 29500,
      priceRulesText: rules,
    }).matched,
    true,
  );
  assert.equal(
    matchesDescriptionFilter({
      name: "マジックキーボード 11インチ",
      description: "対応機種: iPad Pro M4モデル",
      price: 31000,
      priceRulesText: rules,
    }).matched,
    false,
  );
  assert.equal(
    matchesDescriptionFilter({
      name: "Apple Watch Series9 41mm",
      description: "モデル: GPS",
      price: 24000,
      priceRulesText: rules,
    }).matched,
    true,
  );
});

test("extractItemInfo and matchesDescriptionFilter detect <80% battery variants without false positives", () => {
  const blockedCases = [
    ["iPhone 13 128GB", "バッテリー最大容量 79%"],
    ["iPad 第9世代", "最大容量：\n75％"],
    ["Apple Watch S8", "バッテリー最大容量: 79%以下"],
    ["Apple Watch S8", "バッテリー最大容量 80%未満"],
    ["iPhone 12", "バッテリーは80%を切っています"],
    ["iPhone 12", "バッテリー最大容量 75〜79%"],
    ["iPhone 12", "BT 78% 本体のみ"],
    ["iPhone 12", "battery under 80%"],
    ["iPhone 12", "バッテリー <80%"],
    ["iPhone 12", "バッテリーは100%まで充電できます。最大容量は76%です。"],
  ];
  for (const [name, description] of blockedCases) {
    const res = matchesDescriptionFilter({ name, description, minBattery: 80 });
    assert.equal(res.matched, false, `expected block for "${description}"`);
    assert.match(res.reason, /^low_battery:/);
  }

  const passCases = [
    ["iPhone 13 128GB", "バッテリー最大容量 80%"],
    ["iPhone 13 128GB", "バッテリー最大容量: 80~84%"],
    ["iPhone 13 128GB", "バッテリー最大容量 85%未満"],
    ["Magic Keyboard 11", "美品 箱付き 動作良好"],
    ["iPhone 13", "バッテリー良好。今だけ10%OFF！"],
    ["iPhone 13", "バッテリー交換済み 15%引き"],
    ["iPhone 13", "バッテリーは100%まで充電できます。"],
  ];
  for (const [name, description] of passCases) {
    const res = matchesDescriptionFilter({ name, description, minBattery: 80 });
    assert.equal(res.matched, true, `expected pass for "${description}", got ${res.reason}`);
  }
});
