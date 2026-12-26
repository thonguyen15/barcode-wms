import test from "node:test";
import assert from "node:assert/strict";
import { evaluateMaxPriceTable, evaluateMaxPriceTableEarly, parseMaxPriceTable } from "../src/max_price_table.mjs";

function buildSampleTable() {
  const table = parseMaxPriceTable("");
  for (const row of table.rows) {
    if (row.id === "ipad-8") row.maxPrice = 18000;
    if (row.id === "ipad-9") row.maxPrice = 24000;
    if (row.id === "ipad-11") row.maxPrice = 42000;
    if (row.id === "ipad-air-5") row.maxPrice = 46000;
    if (row.id === "ipad-pro-11-m4") row.maxPrice = 110000;
    if (row.id === "ipad-pro-129-m1") row.maxPrice = 75000;
  }
  return table;
}

test("evaluateMaxPriceTable computes Base + Storage + Cellular ceiling and avoids over-adding on high-base models", () => {
  const table = buildSampleTable();

  const ipad9Base = evaluateMaxPriceTable({
    name: "Apple iPad 第9世代 64GB Wi-Fiモデル",
    price: 24000,
    tableRaw: table,
  });
  assert.equal(ipad9Base.matched, true);
  assert.equal(ipad9Base.ceiling, 24000);

  const ipad9Over = evaluateMaxPriceTable({
    name: "Apple iPad 第9世代 64GB",
    price: 25000,
    tableRaw: table,
  });
  assert.equal(ipad9Over.matched, false);

  const ipad9Upgraded = evaluateMaxPriceTable({
    name: "アイパッド 9世代 256GB セルラー SIMフリー",
    price: 33000,
    tableRaw: table,
  });
  assert.equal(ipad9Upgraded.matched, true);
  assert.equal(ipad9Upgraded.ceiling, 24000 + 5000 + 4000);

  const proM4Base256 = evaluateMaxPriceTable({
    name: "iPad Pro 11インチ M4 256GB Wi-Fi",
    price: 112000,
    tableRaw: table,
  });
  assert.equal(proM4Base256.matched, false);
  assert.equal(proM4Base256.ceiling, 110000);

  const proM4Up512 = evaluateMaxPriceTable({
    name: "iPad Pro 11インチ M4 512GB Wi-Fi",
    price: 118000,
    tableRaw: table,
  });
  assert.equal(proM4Up512.matched, true);
  assert.equal(proM4Up512.ceiling, 120000);

  const pro129M1 = evaluateMaxPriceTable({
    name: "美品 iPad Pro 12.9インチ 第5世代 128GB",
    price: 74000,
    tableRaw: table,
  });
  assert.equal(pro129M1.matched, true);
  assert.equal(pro129M1.row.id, "ipad-pro-129-m1");
});

test("evaluateMaxPriceTable passes through unmatched or unpriced models without blocking, and matches across title and description", () => {
  const table = buildSampleTable();

  const unpricedPro11M2 = evaluateMaxPriceTable({
    name: "iPad Pro 11インチ 第4世代 M2 128GB",
    price: 85000,
    tableRaw: table,
  });
  assert.equal(unpricedPro11M2.matched, true);
  assert.match(unpricedPro11M2.reason, /^no_ceiling:ipad-pro-11-m2/);

  const unmatchedModel = evaluateMaxPriceTable({
    name: "Sony WH-1000XM5 ヘッドホン",
    price: 45000,
    tableRaw: table,
  });
  assert.equal(unmatchedModel.matched, true);
  assert.equal(unmatchedModel.reason, "no_model_match");

  const inDescOnly = evaluateMaxPriceTable({
    name: "アップル タブレット 本体",
    description: "iPad 第9世代 64GB Wi-Fi",
    price: 22000,
    tableRaw: table,
  });
  assert.equal(inDescOnly.matched, true);
  assert.equal(inDescOnly.row.id, "ipad-9");
});

test("Apple Watch presets block Series 1-5 and SE 1 (<300 yen even for Cellular) and leave Series 6+ ready to fill", () => {
  const table = parseMaxPriceTable("");

  const blockedWatches = [
    ["Apple Watch Series 1 38mm", "", 300],
    ["Apple Watch 初代 42mm", "", 1500],
    ["Apple Watch Series 3 38mm セルラー", "GPS+Cellularモデル", 4000],
    ["Apple Watch Series 5 44mm GPS+Cellular", "Series 9に買い替えたため出品", 3500],
    ["Apple Watch SE 第1世代 40mm", "", 8000],
    ["Apple Watch SE1 44mm", "", 6000],
  ];
  for (const [name, description, price] of blockedWatches) {
    const res = evaluateMaxPriceTable({ name, description, price, tableRaw: table });
    assert.equal(res.matched, false, `expected block for ${name}`);
    assert.equal(res.ceiling, 299);
  }

  const unpricedWatches = [
    ["Apple Watch Series 6 44mm", "", 15000, "aw-s6"],
    ["Apple Watch Series 7 45mm", "", 22000, "aw-s7"],
    ["Apple Watch Series 9 41mm", "Series 5のバンド付き", 32000, "aw-s9"],
    ["Apple Watch SE3 40mm", "", 28000, "aw-se-3"],
    ["Apple Watch Ultra2 49mm", "", 85000, "aw-ultra-2"],
    ["Apple Watch Ultra 3 49mm", "", 100000, "aw-ultra-3"],
  ];
  for (const [name, description, price, expectedId] of unpricedWatches) {
    const res = evaluateMaxPriceTable({ name, description, price, tableRaw: table });
    assert.equal(res.matched, true, `expected pass for unpriced ${name}`);
    assert.equal(res.row.id, expectedId);
  }
});

test("parseMaxPriceTable upgrades legacy saved tables with Apple Watch presets while preserving saved iPad prices", () => {
  const legacySaved = JSON.stringify({
    modifiers: { gb128: 3000, gb256: 5000, gb512: 10000, gb1024: 15000, cellular: 4000 },
    rows: [
      { id: "row-1", label: "iPad 9", keywords: "ipad 9", baseGb: 64, maxPrice: 25000 },
      { id: "row-2", label: "Apple Watch S9", keywords: "aw s9 | apple watch series 9", baseGb: 0, maxPrice: 31000 },
      { id: "row-3", label: "Magic Keyboard 11\"", keywords: "mk 11 | magic keyboard 11", baseGb: 0, maxPrice: 0 },
    ],
  });

  const upgraded = parseMaxPriceTable(legacySaved);
  assert.equal(upgraded.presetVersion, 4);
  assert.equal(upgraded.rows.find((r) => r.keywords === "ipad 9")?.maxPrice, 25000);
  assert.equal(upgraded.rows.find((r) => r.id === "aw-s9")?.maxPrice, 31000);
  assert.equal(upgraded.rows.find((r) => r.id === "aw-s5")?.maxPrice, 299);
  assert.equal(upgraded.rows.find((r) => r.id === "aw-se-1")?.maxPrice, 299);
  assert.equal(upgraded.rows.find((r) => r.id === "aw-s6")?.maxPrice, 0);
  assert.equal(upgraded.rows.find((r) => r.id === "aw-ultra-3")?.maxPrice, 0);
  assert.equal(upgraded.rows.find((r) => r.id === "mk-folio")?.maxPrice, 0);
  assert.equal(upgraded.rows.find((r) => r.id === "mk-11-air-m3")?.maxPrice, 0);
  assert.equal(upgraded.rows.find((r) => r.id === "mk-13-air-m3")?.maxPrice, 0);

  const afterUserDelete = parseMaxPriceTable(
    JSON.stringify({
      presetVersion: 4,
      modifiers: upgraded.modifiers,
      rows: upgraded.rows.filter((r) => r.id !== "aw-s1"),
    }),
  );
  assert.equal(afterUserDelete.rows.some((r) => r.id === "aw-s1"), false);
});

test("inconsistent product info (impossible storage or title vs description mismatch) bypasses max price filter", () => {
  const table = buildSampleTable();
  for (const r of table.rows) {
    if (r.id === "ipad-10") r.maxPrice = 32000;
  }

  const ipad10Invalid128 = evaluateMaxPriceTable({
    name: "iPad 第10世代 128GB Wi-Fi",
    description: "美品です",
    price: 50000,
    tableRaw: table,
  });
  assert.equal(ipad10Invalid128.matched, true);
  assert.match(ipad10Invalid128.reason, /^conflict:invalid_storage:ipad-10:128GB/);

  const ipad10Valid64Over = evaluateMaxPriceTable({
    name: "iPad 第10世代 64GB Wi-Fi",
    description: "美品です",
    price: 45000,
    tableRaw: table,
  });
  assert.equal(ipad10Valid64Over.matched, false);

  const modelMismatch = evaluateMaxPriceTable({
    name: "iPad 第9世代 64GB Wi-Fi",
    description: "iPad 第10世代 64GB 本体のみ",
    price: 45000,
    tableRaw: table,
  });
  assert.equal(modelMismatch.matched, true);
  assert.match(modelMismatch.reason, /^conflict:model:ipad-9_vs_ipad-10/);

  const storageMismatch = evaluateMaxPriceTable({
    name: "iPad 第9世代 64GB Wi-Fi",
    description: "容量: 256GB 動作良好",
    price: 45000,
    tableRaw: table,
  });
  assert.equal(storageMismatch.matched, true);
  assert.match(storageMismatch.reason, /^conflict:storage:/);

  const connMismatch = evaluateMaxPriceTable({
    name: "iPad 第9世代 64GB Wi-Fiモデル",
    description: "セルラーモデル SIMフリー",
    price: 45000,
    tableRaw: table,
  });
  assert.equal(connMismatch.matched, true);
  assert.match(connMismatch.reason, /^conflict:connectivity:wifi_vs_cellular/);
});

test("specific model in attributes/description refines generic title like Apple Watch Ultra -> Ultra 3", () => {
  const table = parseMaxPriceTable("");
  for (const r of table.rows) {
    if (r.id === "aw-ultra-1") r.maxPrice = 50000;
    if (r.id === "aw-ultra-3") r.maxPrice = 90000;
  }

  const ultra3ViaAttr = evaluateMaxPriceTable({
    name: "Apple Watch Ultra 49mm ブラックチタニウム 本体",
    description: "機種：Apple Watch Ultra\nモデル名: Apple Watch Ultra 3",
    price: 75000,
    tableRaw: table,
  });
  assert.equal(ultra3ViaAttr.matched, true);
  assert.equal(ultra3ViaAttr.row.id, "aw-ultra-3");
  assert.equal(ultra3ViaAttr.ceiling, 90000);

  const s5NotHijackedByS10 = evaluateMaxPriceTable({
    name: "Apple Watch Series 5 44mm",
    description: "Apple Watch Series 10に買い替えたため出品",
    price: 5000,
    tableRaw: table,
  });
  assert.equal(s5NotHijackedByS10.matched, true);
  assert.match(s5NotHijackedByS10.reason, /^conflict:model:aw-s5_vs_aw-s10/);
});

test("storage-tiered models (iPad/MacBook) without stated GB pass through automatically while Apple Watch still enforces ceiling", () => {
  const table = buildSampleTable();
  for (const r of table.rows) {
    if (r.id === "aw-s9") r.maxPrice = 25000;
  }

  const ipadA16NoGb = evaluateMaxPriceTable({
    name: "Apple iPad A16 Wi-Fiモデル 美品",
    description: "本体と箱のみです",
    price: 60000,
    tableRaw: table,
  });
  assert.equal(ipadA16NoGb.matched, true);
  assert.equal(ipadA16NoGb.reason, "missing_storage:ipad-11");

  const ipadA16WithGbOver = evaluateMaxPriceTable({
    name: "Apple iPad A16 128GB Wi-Fi",
    price: 60000,
    tableRaw: table,
  });
  assert.equal(ipadA16WithGbOver.matched, false);

  const awS9Over = evaluateMaxPriceTable({
    name: "Apple Watch Series 9 41mm GPS",
    price: 35000,
    tableRaw: table,
  });
  assert.equal(awS9Over.matched, false);
});

test("Apple A-numbers and JP J/A part numbers identify models, GB, Cellular, and detect conflicts", () => {
  const table = buildSampleTable();
  for (const r of table.rows) {
    if (r.id === "aw-s8") r.maxPrice = 15000;
    if (r.id === "mk-11") r.maxPrice = 18000;
  }

  const awS8CelByCode = evaluateMaxPriceTable({
    name: "Apple Watch 本体 A2773",
    price: 18500,
    tableRaw: table,
  });
  assert.equal(awS8CelByCode.matched, true);
  assert.equal(awS8CelByCode.row.id, "aw-s8");
  assert.equal(awS8CelByCode.isCellular, true);
  assert.equal(awS8CelByCode.ceiling, 15000 + 4000);

  const ipad9ByJpPart = evaluateMaxPriceTable({
    name: "Apple タブレット MK2K3J/A",
    price: 23000,
    tableRaw: table,
  });
  assert.equal(ipad9ByJpPart.matched, true);
  assert.equal(ipad9ByJpPart.row.id, "ipad-9");
  assert.equal(ipad9ByJpPart.detectedGb, 64);

  const ipad9ByJpPartOver = evaluateMaxPriceTable({
    name: "Apple タブレット MK2K3J/A",
    price: 26000,
    tableRaw: table,
  });
  assert.equal(ipad9ByJpPartOver.matched, false);

  const mk11ByCode = evaluateMaxPriceTable({
    name: "Apple キーボード A2261",
    price: 22000,
    tableRaw: table,
  });
  assert.equal(mk11ByCode.matched, false);
  assert.equal(mk11ByCode.row.id, "mk-11");

  const codeConflict = evaluateMaxPriceTable({
    name: "iPad 第10世代 64GB",
    description: "モデル番号 A2602",
    price: 40000,
    tableRaw: table,
  });
  assert.equal(codeConflict.matched, true);
  assert.match(codeConflict.reason, /^conflict:model_code:ipad-10_vs_A2602/);

  for (const r of table.rows) {
    if (r.id === "aw-se-3") r.maxPrice = 32000;
  }
  const gluedPlusTitle = evaluateMaxPriceTable({
    name: "Apple Watch SE3+スポーツバンドステンレススチールピン",
    price: 40000,
    tableRaw: table,
  });
  assert.equal(gluedPlusTitle.matched, false);
  assert.equal(gluedPlusTitle.row.id, "aw-se-3");
});

test("Magic Keyboard for iPad presets match without being hijacked by compatible iPad models or Cellular bonus", () => {
  const table = buildSampleTable();
  for (const r of table.rows) {
    if (r.id === "mk-folio") r.maxPrice = 14000;
    if (r.id === "mk-11") r.maxPrice = 16000;
    if (r.id === "mk-11-air-m3") r.maxPrice = 24000;
    if (r.id === "mk-11-m4") r.maxPrice = 28000;
    if (r.id === "mk-129") r.maxPrice = 18000;
    if (r.id === "mk-13-air-m3") r.maxPrice = 26000;
    if (r.id === "mk-13") r.maxPrice = 32000;
  }

  const mk11WithCompatIpad = evaluateMaxPriceTable({
    name: "Apple Magic Keyboard iPad Pro 11インチ 第4世代 M2 用",
    description: "対応機種: iPad Air 第5世代 / iPad Pro 11インチ Wi-Fi + Cellularモデル対応",
    price: 18500,
    tableRaw: table,
  });
  assert.equal(mk11WithCompatIpad.matched, false);
  assert.equal(mk11WithCompatIpad.row.id, "mk-11");
  assert.equal(mk11WithCompatIpad.ceiling, 16000);

  const mk11PassNoCel = evaluateMaxPriceTable({
    name: "Apple Magic Keyboard iPad Pro 11インチ M2 用",
    description: "Wi-Fi + Cellular対応モデル用",
    price: 15500,
    tableRaw: table,
  });
  assert.equal(mk11PassNoCel.matched, true);
  assert.equal(mk11PassNoCel.row.id, "mk-11");
  assert.equal(mk11PassNoCel.ceiling, 16000);
  assert.equal(mk11PassNoCel.isCellular, false);

  const mkFolio = evaluateMaxPriceTable({
    name: "Magic Keyboard Folio iPad 第10世代 A16 用 MQDP3J/A",
    price: 13500,
    tableRaw: table,
  });
  assert.equal(mkFolio.matched, true);
  assert.equal(mkFolio.row.id, "mk-folio");

  const mkAir11M3 = evaluateMaxPriceTable({
    name: "11インチiPad Air M3用 Magic Keyboard MDFV4J/A",
    price: 25500,
    tableRaw: table,
  });
  assert.equal(mkAir11M3.matched, false);
  assert.equal(mkAir11M3.row.id, "mk-11-air-m3");

  const mkAir13M3 = evaluateMaxPriceTable({
    name: "Apple 13インチiPad Air M3用 Magic Keyboard",
    price: 25000,
    tableRaw: table,
  });
  assert.equal(mkAir13M3.matched, true);
  assert.equal(mkAir13M3.row.id, "mk-13-air-m3");

  const mkPro11M4 = evaluateMaxPriceTable({
    name: "Apple Magic Keyboard iPad Pro 11インチ M4用",
    price: 27000,
    tableRaw: table,
  });
  assert.equal(mkPro11M4.matched, true);
  assert.equal(mkPro11M4.row.id, "mk-11-m4");

  const ipadBundle = evaluateMaxPriceTable({
    name: "iPad Pro 11インチ M4 256GB + Magic Keyboard セット",
    price: 105000,
    tableRaw: table,
  });
  assert.equal(ipadBundle.matched, true);
  assert.equal(ipadBundle.row.id, "ipad-pro-11-m4");
});

test("evaluateMaxPriceTableEarly blocks obvious over-ceiling items while conservatively passing borderline or refinable titles", () => {
  const table = buildSampleTable();
  for (const r of table.rows) {
    if (r.id === "aw-ultra-1") r.maxPrice = 50000;
    if (r.id === "aw-ultra-2") r.maxPrice = 85000;
    if (r.id === "aw-ultra-3") r.maxPrice = 95000;
    if (r.id === "mk-11") r.maxPrice = 16000;
    if (r.id === "mk-11-air-m3") r.maxPrice = 24000;
    if (r.id === "mk-11-m4") r.maxPrice = 28000;
  }

  const blockedAw = evaluateMaxPriceTableEarly({ name: "Apple Watch Series 4 44mm GPS", price: 12000, tableRaw: table });
  assert.equal(blockedAw.matched, false);
  assert.equal(blockedAw.ceiling, 299);

  const overIpadExact = evaluateMaxPriceTableEarly({ name: "iPad 第9世代 64GB Wi-Fiモデル", price: 25000, tableRaw: table });
  assert.equal(overIpadExact.matched, false);
  assert.equal(overIpadExact.ceiling, 24000);

  const borderlineIpadCel = evaluateMaxPriceTableEarly({ name: "iPad 第9世代 64GB", price: 27000, tableRaw: table });
  assert.equal(borderlineIpadCel.matched, true);
  assert.equal(borderlineIpadCel.ceiling, 28000);

  const overIpadNoGb = evaluateMaxPriceTableEarly({ name: "iPad Air 第5世代 美品", price: 56000, tableRaw: table });
  assert.equal(overIpadNoGb.matched, false);
  assert.equal(overIpadNoGb.ceiling, 46000 + 5000 + 4000);

  const borderlineIpadNoGb = evaluateMaxPriceTableEarly({ name: "iPad Air 第5世代 美品", price: 52000, tableRaw: table });
  assert.equal(borderlineIpadNoGb.matched, true);

  const ambiguousUltra = evaluateMaxPriceTableEarly({ name: "Apple Watch Ultra 49mm", price: 82000, tableRaw: table });
  assert.equal(ambiguousUltra.matched, true);

  const overAllUltra = evaluateMaxPriceTableEarly({ name: "Apple Watch Ultra 49mm", price: 105000, tableRaw: table });
  assert.equal(overAllUltra.matched, false);
  assert.equal(overAllUltra.ceiling, 99000);

  const ambiguousMk = evaluateMaxPriceTableEarly({ name: "Magic Keyboard 11インチ", price: 25000, tableRaw: table });
  assert.equal(ambiguousMk.matched, true);

  const overAllMk = evaluateMaxPriceTableEarly({ name: "Magic Keyboard 11インチ", price: 32000, tableRaw: table });
  assert.equal(overAllMk.matched, false);
  assert.equal(overAllMk.ceiling, 28000);

  const titleConflict = evaluateMaxPriceTableEarly({ name: "iPad 第9世代 128GB Wi-Fiモデル", price: 50000, tableRaw: table });
  assert.equal(titleConflict.matched, true);
  assert.equal(titleConflict.reason, "title_conflict");
});
