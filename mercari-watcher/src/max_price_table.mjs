import { detectAppleModelCode } from "./apple_model_codes.mjs";
import { extractItemInfo, normalizeJapaneseProductText, shortenTitle } from "./description_filter.mjs";

const CELLULAR_RE = /(?:セルラー|cellular|sim\s*フリー|sim\s*free|\blte\b|wi-?fi\s*\+\s*cellular)/i;
const WIFI_ONLY_RE = /wi-?fiモデル|wifiモデル|wi-?fiのみ|gpsモデル/i;
const MAGIC_KEYBOARD_RE = /(?:magic\s*keyboard|マジックキーボード|\bmk\b)/i;
const IPAD_BUNDLE_RE = /(?:セット|本体付き|本体と|ipad本体|キーボード付き|とmagic|とマジック)/i;

const MODEL_VALID_STORAGE_GB = {
  "ipad-8": [32, 128],
  "ipad-9": [64, 256],
  "ipad-10": [64, 256],
  "ipad-11": [128, 256, 512],
  "ipad-mini-6": [64, 256],
  "ipad-mini-7": [128, 256, 512],
  "ipad-air-4": [64, 256],
  "ipad-air-5": [64, 256],
  "ipad-air-11-m2": [128, 256, 512, 1024],
  "ipad-air-13-m2": [128, 256, 512, 1024],
  "ipad-air-11-m3": [128, 256, 512, 1024],
  "ipad-air-13-m3": [128, 256, 512, 1024],
  "ipad-air-11-m4": [128, 256, 512, 1024],
  "ipad-air-13-m4": [128, 256, 512, 1024],
  "ipad-pro-11-g2": [128, 256, 512, 1024],
  "ipad-pro-129-g4": [128, 256, 512, 1024],
  "ipad-pro-11-m1": [128, 256, 512, 1024, 2048],
  "ipad-pro-129-m1": [128, 256, 512, 1024, 2048],
  "ipad-pro-11-m2": [128, 256, 512, 1024, 2048],
  "ipad-pro-129-m2": [128, 256, 512, 1024, 2048],
  "ipad-pro-11-m4": [256, 512, 1024, 2048],
  "ipad-pro-13-m4": [256, 512, 1024, 2048],
  "ipad-pro-11-m5": [256, 512, 1024, 2048],
  "ipad-pro-13-m5": [256, 512, 1024, 2048],
};

export const DEFAULT_MODIFIERS = {
  gb128: 3000,
  gb256: 5000,
  gb512: 10000,
  gb1024: 15000,
  cellular: 4000,
};

export const CURRENT_PRESET_VERSION = 4;
const BLOCK_CEILING_THRESHOLD = 300;

export const DEFAULT_APPLE_WATCH_ROWS = [
  { id: "aw-s1", label: "Apple Watch Series 1 / 初代", keywords: "aw s1 | apple watch series 1 | aw 初代 | apple watch 初代", baseGb: 0, maxPrice: 299 },
  { id: "aw-s2", label: "Apple Watch Series 2", keywords: "aw s2 | apple watch series 2", baseGb: 0, maxPrice: 299 },
  { id: "aw-s3", label: "Apple Watch Series 3", keywords: "aw s3 | apple watch series 3", baseGb: 0, maxPrice: 299 },
  { id: "aw-s4", label: "Apple Watch Series 4", keywords: "aw s4 | apple watch series 4", baseGb: 0, maxPrice: 299 },
  { id: "aw-s5", label: "Apple Watch Series 5", keywords: "aw s5 | apple watch series 5", baseGb: 0, maxPrice: 299 },
  { id: "aw-se-1", label: "Apple Watch SE 1 (第1世代)", keywords: "aw se1 | apple watch se1 | aw se 初代 | aw se 2020", baseGb: 0, maxPrice: 299 },
  { id: "aw-s6", label: "Apple Watch Series 6", keywords: "aw s6 | apple watch series 6", baseGb: 0, maxPrice: 0 },
  { id: "aw-s7", label: "Apple Watch Series 7", keywords: "aw s7 | apple watch series 7", baseGb: 0, maxPrice: 0 },
  { id: "aw-s8", label: "Apple Watch Series 8", keywords: "aw s8 | apple watch series 8", baseGb: 0, maxPrice: 0 },
  { id: "aw-s9", label: "Apple Watch Series 9", keywords: "aw s9 | apple watch series 9", baseGb: 0, maxPrice: 0 },
  { id: "aw-s10", label: "Apple Watch Series 10", keywords: "aw s10 | apple watch series 10", baseGb: 0, maxPrice: 0 },
  { id: "aw-s11", label: "Apple Watch Series 11", keywords: "aw s11 | apple watch series 11", baseGb: 0, maxPrice: 0 },
  { id: "aw-se-2", label: "Apple Watch SE 2 (第2世代)", keywords: "aw se2 | apple watch se2 | aw se 2022", baseGb: 0, maxPrice: 0 },
  { id: "aw-se-3", label: "Apple Watch SE 3 (第3世代)", keywords: "aw se3 | apple watch se3 | aw se 2025", baseGb: 0, maxPrice: 0 },
  { id: "aw-ultra-1", label: "Apple Watch Ultra 1", keywords: "aw ultra1 | aw ultra | apple watch ultra", baseGb: 0, maxPrice: 0 },
  { id: "aw-ultra-2", label: "Apple Watch Ultra 2", keywords: "aw ultra2 | apple watch ultra2", baseGb: 0, maxPrice: 0 },
  { id: "aw-ultra-3", label: "Apple Watch Ultra 3", keywords: "aw ultra3 | apple watch ultra3", baseGb: 0, maxPrice: 0 },
];

export const DEFAULT_MAGIC_KEYBOARD_ROWS = [
  { id: "mk-folio", label: "Magic Keyboard Folio (iPad 10 / A16)", keywords: "mk folio | magic keyboard folio | mk フォリオ | mk ipad 10 | mk a16 | magic keyboard 10", baseGb: 0, maxPrice: 0 },
  { id: "mk-11", label: "Magic Keyboard 11\" (Pro 1-4 / Air 4-5 / Air M2)", keywords: "mk 11 | magic keyboard 11 | mk air 4 | mk air 5 | mk air 11 m2", baseGb: 0, maxPrice: 0 },
  { id: "mk-11-air-m3", label: "Magic Keyboard 11\" iPad Air (M3/M4)", keywords: "mk 11 air m3 | mk air 11 m3 | mk air 11 m4 | magic keyboard air 11 m3 | magic keyboard air 11 m4", baseGb: 0, maxPrice: 0 },
  { id: "mk-11-m4", label: "Magic Keyboard 11\" iPad Pro (M4/M5)", keywords: "mk 11 m4 | magic keyboard 11 m4 | mk pro 11 m4 | mk 11 m5 | mk pro 11 m5", baseGb: 0, maxPrice: 0 },
  { id: "mk-129", label: "Magic Keyboard 12.9\" (Pro 3-6 / Air 13\" M2)", keywords: "mk 12.9 | magic keyboard 12.9 | mk air 13 m2", baseGb: 0, maxPrice: 0 },
  { id: "mk-13-air-m3", label: "Magic Keyboard 13\" iPad Air (M3/M4)", keywords: "mk 13 air | mk air 13 | mk air 13 m3 | mk air 13 m4 | magic keyboard air 13", baseGb: 0, maxPrice: 0 },
  { id: "mk-13", label: "Magic Keyboard 13\" iPad Pro (M4/M5)", keywords: "mk 13 | magic keyboard 13 | mk 13 m4 | mk pro 13 m4 | mk 13 m5 | mk pro 13 m5", baseGb: 0, maxPrice: 0 },
];

export const DEFAULT_IPAD_ROWS = [
  { id: "ipad-8", label: "iPad 8 (10.2\", 2020)", keywords: "ipad 8", baseGb: 32, maxPrice: 0 },
  { id: "ipad-9", label: "iPad 9 (10.2\", 2021)", keywords: "ipad 9", baseGb: 64, maxPrice: 0 },
  { id: "ipad-10", label: "iPad 10 (10.9\", 2022)", keywords: "ipad 10", baseGb: 64, maxPrice: 0 },
  { id: "ipad-11", label: "iPad 11 / A16 (2025)", keywords: "ipad 11 | ipad a16", baseGb: 128, maxPrice: 0 },
  { id: "ipad-mini-6", label: "iPad mini 6 (2021)", keywords: "ipad mini 6", baseGb: 64, maxPrice: 0 },
  { id: "ipad-mini-7", label: "iPad mini 7 / A17 Pro", keywords: "ipad mini 7 | ipad mini a17", baseGb: 128, maxPrice: 0 },
  { id: "ipad-air-4", label: "iPad Air 4 (10.9\", 2020)", keywords: "ipad air 4", baseGb: 64, maxPrice: 0 },
  { id: "ipad-air-5", label: "iPad Air 5 / M1 (2022)", keywords: "ipad air 5 | ipad air m1", baseGb: 64, maxPrice: 0 },
  { id: "ipad-air-11-m2", label: "iPad Air 11\" M2 (2024)", keywords: "ipad air 11 m2 | ipad air 6 11 | ipad air m2", baseGb: 128, maxPrice: 0 },
  { id: "ipad-air-13-m2", label: "iPad Air 13\" M2 (2024)", keywords: "ipad air 13 m2 | ipad air 6 13", baseGb: 128, maxPrice: 0 },
  { id: "ipad-air-11-m3", label: "iPad Air 11\" M3 (2025)", keywords: "ipad air 11 m3 | ipad air 7 11 | ipad air m3", baseGb: 128, maxPrice: 0 },
  { id: "ipad-air-13-m3", label: "iPad Air 13\" M3 (2025)", keywords: "ipad air 13 m3 | ipad air 7 13", baseGb: 128, maxPrice: 0 },
  { id: "ipad-air-11-m4", label: "iPad Air 11\" M4 (2026)", keywords: "ipad air 11 m4 | ipad air m4", baseGb: 128, maxPrice: 0 },
  { id: "ipad-air-13-m4", label: "iPad Air 13\" M4 (2026)", keywords: "ipad air 13 m4", baseGb: 128, maxPrice: 0 },
  { id: "ipad-pro-11-g2", label: "iPad Pro 11\" Gen 2 (2020)", keywords: "ipad pro 11 2 | ipad pro 11 2020", baseGb: 128, maxPrice: 0 },
  { id: "ipad-pro-129-g4", label: "iPad Pro 12.9\" Gen 4 (2020)", keywords: "ipad pro 12.9 4 | ipad pro 12.9 2020", baseGb: 128, maxPrice: 0 },
  { id: "ipad-pro-11-m1", label: "iPad Pro 11\" Gen 3 (M1)", keywords: "ipad pro 11 3 | ipad pro 11 m1", baseGb: 128, maxPrice: 0 },
  { id: "ipad-pro-129-m1", label: "iPad Pro 12.9\" Gen 5 (M1)", keywords: "ipad pro 12.9 5 | ipad pro 12.9 m1", baseGb: 128, maxPrice: 0 },
  { id: "ipad-pro-11-m2", label: "iPad Pro 11\" Gen 4 (M2)", keywords: "ipad pro 11 4 | ipad pro 11 m2", baseGb: 128, maxPrice: 0 },
  { id: "ipad-pro-129-m2", label: "iPad Pro 12.9\" Gen 6 (M2)", keywords: "ipad pro 12.9 6 | ipad pro 12.9 m2", baseGb: 128, maxPrice: 0 },
  { id: "ipad-pro-11-m4", label: "iPad Pro 11\" M4 (OLED)", keywords: "ipad pro 11 m4 | ipad pro 11 5", baseGb: 256, maxPrice: 0 },
  { id: "ipad-pro-13-m4", label: "iPad Pro 13\" M4 (OLED)", keywords: "ipad pro 13 m4 | ipad pro 13 7", baseGb: 256, maxPrice: 0 },
  { id: "ipad-pro-11-m5", label: "iPad Pro 11\" M5 (OLED)", keywords: "ipad pro 11 m5", baseGb: 256, maxPrice: 0 },
  { id: "ipad-pro-13-m5", label: "iPad Pro 13\" M5 (OLED)", keywords: "ipad pro 13 m5", baseGb: 256, maxPrice: 0 },
  ...DEFAULT_APPLE_WATCH_ROWS,
  ...DEFAULT_MAGIC_KEYBOARD_ROWS,
  { id: "mba-m1", label: "MacBook Air M1", keywords: "mba m1 | macbook air m1", baseGb: 256, maxPrice: 0 },
  { id: "mba-m2", label: "MacBook Air M2", keywords: "mba m2 | macbook air m2", baseGb: 256, maxPrice: 0 },
  { id: "mbp-m1", label: "MacBook Pro M1", keywords: "mbp m1 | macbook pro m1", baseGb: 256, maxPrice: 0 },
];

function firstKeyword(keywords) {
  return String(keywords || "").split("|")[0].trim().toLowerCase().replace(/\b(se|ultra)\s+(\d)\b/g, "$1$2");
}

function mergePresetGroup(rows, presetRows) {
  const presetByFirstKw = new Map(presetRows.map((p) => [firstKeyword(p.keywords), p]));
  const presetById = new Map(presetRows.map((p) => [p.id, p]));
  const matchedSaved = new Map();
  const kept = [];
  let insertAt = -1;

  for (const r of rows) {
    const preset = presetById.get(r.id) || presetByFirstKw.get(firstKeyword(r.keywords));
    if (preset) {
      if (insertAt === -1) insertAt = kept.length;
      if (!matchedSaved.has(preset.id)) matchedSaved.set(preset.id, r);
    } else {
      kept.push(r);
    }
  }

  const merged = presetRows.map((preset) => {
    const saved = matchedSaved.get(preset.id);
    if (!saved) return { ...preset };
    return {
      ...preset,
      maxPrice: saved.maxPrice > 0 ? saved.maxPrice : preset.maxPrice,
    };
  });

  if (insertAt === -1) return [...kept, ...merged];
  return [...kept.slice(0, insertAt), ...merged, ...kept.slice(insertAt)];
}

/** Parse raw JSON into a normalized Max Price Table object with defaults. */
export function parseMaxPriceTable(raw) {
  let parsed = null;
  if (raw && typeof raw === "object") parsed = raw;
  else if (typeof raw === "string" && raw.trim()) {
    try {
      parsed = JSON.parse(raw);
    } catch { }
  }
  const m = parsed?.modifiers || {};
  const modifiers = {
    gb128: Math.max(0, Number(m.gb128 ?? DEFAULT_MODIFIERS.gb128) || 0),
    gb256: Math.max(0, Number(m.gb256 ?? DEFAULT_MODIFIERS.gb256) || 0),
    gb512: Math.max(0, Number(m.gb512 ?? DEFAULT_MODIFIERS.gb512) || 0),
    gb1024: Math.max(0, Number(m.gb1024 ?? DEFAULT_MODIFIERS.gb1024) || 0),
    cellular: Math.max(0, Number(m.cellular ?? DEFAULT_MODIFIERS.cellular) || 0),
  };
  const hasSavedRows = Array.isArray(parsed?.rows) && parsed.rows.length > 0;
  const sourceRows = hasSavedRows ? parsed.rows : DEFAULT_IPAD_ROWS;
  let rows = sourceRows
    .map((r, idx) => ({
      id: String(r?.id || `row-${idx + 1}`).trim(),
      label: String(r?.label || "").trim(),
      keywords: String(r?.keywords || "").trim(),
      baseGb: Number(r?.baseGb) >= 0 ? Number(r.baseGb) : 64,
      maxPrice: Math.max(0, Math.round(Number(r?.maxPrice) || 0)),
    }))
    .filter((r) => r.keywords);
  const savedVersion = Number(parsed?.presetVersion) || 0;
  if (hasSavedRows && savedVersion < 3) {
    rows = mergePresetGroup(rows, DEFAULT_APPLE_WATCH_ROWS);
  }
  if (hasSavedRows && savedVersion < 4) {
    rows = mergePresetGroup(rows, DEFAULT_MAGIC_KEYBOARD_ROWS);
  }
  return { presetVersion: CURRENT_PRESET_VERSION, modifiers, rows };
}

/** Detect all distinct storage sizes in GB (e.g. 64, 128, 1024) mentioned in text. */
export function detectAllStorageGbs(input) {
  const nfkc = String(input || "").normalize("NFKC");
  const found = new Set();
  for (const m of nfkc.matchAll(/\b([12])\s*tb\b/gi)) {
    found.add(Number(m[1]) * 1024);
  }
  for (const m of nfkc.matchAll(/\b(32|64|128|256|512)\s*gb\b/gi)) {
    found.add(Number(m[1]));
  }
  return [...found];
}

/** Detect storage size in GB (e.g. 64, 256, 1024) from item text. */
export function detectStorageGb(input) {
  const all = detectAllStorageGbs(input);
  return all.length ? all[0] : null;
}

/** Detect explicit connectivity type ("cellular", "wifi", or null) from item text. */
export function detectConnectivity(input) {
  const nfkc = String(input || "").normalize("NFKC");
  if (CELLULAR_RE.test(nfkc)) return "cellular";
  if (WIFI_ONLY_RE.test(nfkc)) return "wifi";
  return null;
}

/** Detect whether an item is Cellular / SIM-free rather than Wi-Fi only. */
export function detectCellular(input) {
  return detectConnectivity(input) === "cellular";
}

function validStorageForRow(row) {
  if (!row) return null;
  if (MODEL_VALID_STORAGE_GB[row.id]) return MODEL_VALID_STORAGE_GB[row.id];
  const kw = firstKeyword(row.keywords);
  const preset = DEFAULT_IPAD_ROWS.find((p) => firstKeyword(p.keywords) === kw);
  return preset ? MODEL_VALID_STORAGE_GB[preset.id] || null : null;
}

function formatGbLabel(gb) {
  return gb >= 1024 ? `${gb / 1024}TB` : `${gb}GB`;
}

function buildPaddedText(text, { aliasesText, titleAbbreviations }) {
  const shortText = shortenTitle(text, titleAbbreviations);
  const glued = normalizeJapaneseProductText(shortText, { aliasesText, glueNumbers: true });
  const unglued = normalizeJapaneseProductText(shortText, { aliasesText, glueNumbers: false });
  return ` ${unglued} ${glued} `;
}

function isMagicKeyboardRow(row) {
  if (!row) return false;
  return String(row.id || "").startsWith("mk-") || MAGIC_KEYBOARD_RE.test(String(row.keywords || ""));
}

function isMagicKeyboardListing(name) {
  const nfkc = String(name || "").normalize("NFKC");
  if (!MAGIC_KEYBOARD_RE.test(nfkc)) return false;
  if (IPAD_BUNDLE_RE.test(nfkc)) return false;
  if (detectAllStorageGbs(nfkc).length > 0) return false;
  return true;
}

/** Detect inconsistent product info (invalid storage for model, or title vs description mismatch). */
export function detectProductInfoConflict({
  name = "",
  description = "",
  tableRaw = "",
  aliasesText,
  titleAbbreviations,
} = {}) {
  const table = parseMaxPriceTable(tableRaw);
  const mkListing = isMagicKeyboardListing(name);
  const candidateRows = mkListing ? table.rows.filter(isMagicKeyboardRow) : table.rows;
  const titlePadded = buildPaddedText(name, { aliasesText, titleAbbreviations });
  const descPadded = buildPaddedText(description, { aliasesText, titleAbbreviations });
  const combinedPadded = `${titlePadded}${descPadded}`;

  const titleHit = findBestMatchingHit(candidateRows, titlePadded, { aliasesText, titleAbbreviations });
  const descHit = description ? findBestMatchingHit(candidateRows, descPadded, { aliasesText, titleAbbreviations }) : null;
  const titleRow = titleHit ? titleHit.row : null;
  const descRow = descHit ? descHit.row : null;
  const descConfirmsTitle = Boolean(
    titleRow && description && findBestMatchingHit([titleRow], descPadded, { aliasesText, titleAbbreviations }),
  );
  const isRefinement = isMoreSpecificRefinement(titleHit, descHit) || isMoreSpecificRefinement(descHit, titleHit);
  if (titleRow && descRow && titleRow.id !== descRow.id && !descConfirmsTitle && !isRefinement) {
    return {
      reason: `conflict:model:${titleRow.id}_vs_${descRow.id}`,
      detail: `Tiêu đề ghi ${titleRow.label || titleRow.id} nhưng mô tả ghi ${descRow.label || descRow.id}`,
    };
  }

  const codeInfo = detectAppleModelCode(`${name}\n${description}`);
  if (mkListing) {
    const bestMkRow = resolveBestRow(candidateRows, titlePadded, combinedPadded, { aliasesText, titleAbbreviations });
    if (bestMkRow && codeInfo && String(codeInfo.rowId || "").startsWith("mk-") && bestMkRow.id !== codeInfo.rowId) {
      const codeRow = candidateRows.find((r) => r.id === codeInfo.rowId);
      if (codeRow) {
        return {
          reason: `conflict:model_code:${bestMkRow.id}_vs_${codeInfo.code}`,
          detail: `Tên ghi ${bestMkRow.label || bestMkRow.id} nhưng mã ${codeInfo.code} là ${codeInfo.label}`,
        };
      }
    }
    return null;
  }

  const titleGbs = detectAllStorageGbs(name);
  const descGbs = detectAllStorageGbs(description);
  const allGbs = [...new Set([...titleGbs, ...descGbs, ...(codeInfo?.gb ? [codeInfo.gb] : [])])];
  if (allGbs.length > 1) {
    return {
      reason: `conflict:storage:${allGbs.map(formatGbLabel).join("_vs_")}`,
      detail: `Dung lượng không thống nhất (${allGbs.map(formatGbLabel).join(" vs ")})`,
    };
  }

  const bestRow = resolveBestRow(candidateRows, titlePadded, combinedPadded, { aliasesText, titleAbbreviations });
  if (bestRow && codeInfo && bestRow.id !== codeInfo.rowId) {
    const codeRow = candidateRows.find((r) => r.id === codeInfo.rowId);
    const isCodeRefinement =
      bestRow.id === "aw-ultra-1" && (codeInfo.rowId === "aw-ultra-2" || codeInfo.rowId === "aw-ultra-3");
    if (codeRow && !isCodeRefinement) {
      return {
        reason: `conflict:model_code:${bestRow.id}_vs_${codeInfo.code}`,
        detail: `Tên ghi ${bestRow.label || bestRow.id} nhưng mã ${codeInfo.code} là ${codeInfo.label}`,
      };
    }
  }
  const effectiveRow = bestRow || (codeInfo ? candidateRows.find((r) => r.id === codeInfo.rowId) : null);
  const validGbs = validStorageForRow(effectiveRow);
  if (validGbs && allGbs.length === 1 && !validGbs.includes(allGbs[0])) {
    return {
      reason: `conflict:invalid_storage:${effectiveRow.id}:${formatGbLabel(allGbs[0])}`,
      detail: `${effectiveRow.label || effectiveRow.id} không có bản ${formatGbLabel(allGbs[0])}`,
    };
  }

  const titleConn = detectConnectivity(name);
  const descConn = detectConnectivity(description);
  if (titleConn && descConn && titleConn !== descConn) {
    return {
      reason: `conflict:connectivity:${titleConn}_vs_${descConn}`,
      detail: `Tiêu đề ghi ${titleConn.toUpperCase()} nhưng mô tả ghi ${descConn.toUpperCase()}`,
    };
  }

  const titleBat = extractItemInfo(name).batteryPercent;
  const descBat = description ? extractItemInfo(description).batteryPercent : null;
  if (titleBat !== null && descBat !== null && titleBat !== descBat) {
    return {
      reason: `conflict:battery:${titleBat}_vs_${descBat}`,
      detail: `Tiêu đề ghi pin ${titleBat}% nhưng mô tả ghi pin ${descBat}%`,
    };
  }

  return null;
}

function storageBonus(detectedGb, baseGb, modifiers) {
  if (!baseGb || !detectedGb || detectedGb <= baseGb) return 0;
  if (detectedGb >= 1024) return modifiers.gb1024;
  if (detectedGb >= 512) return modifiers.gb512;
  if (detectedGb >= 256) return modifiers.gb256;
  if (detectedGb >= 128) return modifiers.gb128;
  return 0;
}

function findBestMatchingHit(rows, padded, { aliasesText, titleAbbreviations }) {
  let best = null;

  for (const row of rows) {
    const variants = row.keywords.split("|").map((s) => s.trim()).filter(Boolean);
    for (const variant of variants) {
      const shortVar = shortenTitle(variant, titleAbbreviations);
      const normVar = normalizeJapaneseProductText(shortVar, { aliasesText, glueNumbers: false });
      const tokens = normVar.split(" ").filter(Boolean);
      if (!tokens.length) continue;
      if (!tokens.every((t) => padded.includes(` ${t} `))) continue;
      if (
        !best ||
        tokens.length > best.score ||
        (tokens.length === best.score && normVar.length > best.len)
      ) {
        best = { row, score: tokens.length, len: normVar.length, tokens };
      }
    }
  }
  return best;
}

function isMoreSpecificRefinement(baseHit, candidateHit) {
  if (!baseHit || !candidateHit) return false;
  const moreSpecific =
    candidateHit.score > baseHit.score ||
    (candidateHit.score === baseHit.score && candidateHit.len > baseHit.len);
  if (!moreSpecific) return false;
  return baseHit.tokens.every((bt) =>
    candidateHit.tokens.some((ct) => ct === bt || (/[a-z]$/.test(bt) && ct.startsWith(bt))),
  );
}

function resolveBestRow(rows, titlePadded, combinedPadded, opts) {
  const titleHit = findBestMatchingHit(rows, titlePadded, opts);
  const combinedHit = findBestMatchingHit(rows, combinedPadded, opts);
  if (!titleHit) return combinedHit ? combinedHit.row : null;
  if (combinedHit && isMoreSpecificRefinement(titleHit, combinedHit)) return combinedHit.row;
  return titleHit.row;
}

/** Evaluate an item against the structured Max Price Table (Base + Storage + Cellular). */
export function evaluateMaxPriceTable({
  name = "",
  description = "",
  price = 0,
  tableRaw,
  aliasesText,
  titleAbbreviations,
} = {}) {
  const table = parseMaxPriceTable(tableRaw);
  const hasAnyActive = table.rows.some((r) => r.maxPrice > 0);
  if (!hasAnyActive) return { matched: true, reason: null };

  const conflict = detectProductInfoConflict({
    name,
    description,
    tableRaw: table,
    aliasesText,
    titleAbbreviations,
  });
  if (conflict) return { matched: true, reason: conflict.reason, conflict };

  const mkListing = isMagicKeyboardListing(name);
  const candidateRows = mkListing ? table.rows.filter(isMagicKeyboardRow) : table.rows;
  const titlePadded = buildPaddedText(name, { aliasesText, titleAbbreviations });
  const padded = buildPaddedText(`${name}\n${description}`, { aliasesText, titleAbbreviations });
  const combinedRaw = `${name}\n${description}`;
  const codeInfo = detectAppleModelCode(combinedRaw);

  let bestRow = resolveBestRow(candidateRows, titlePadded, padded, { aliasesText, titleAbbreviations });
  if (codeInfo) {
    const codeRow = candidateRows.find((r) => r.id === codeInfo.rowId) || null;
    if (!bestRow || (bestRow.id === "aw-ultra-1" && (codeInfo.rowId === "aw-ultra-2" || codeInfo.rowId === "aw-ultra-3"))) {
      bestRow = codeRow;
    }
  }

  if (!bestRow) return { matched: true, reason: "no_model_match" };
  if (bestRow.maxPrice <= 0) return { matched: true, reason: `no_ceiling:${bestRow.id}`, row: bestRow, modelCode: codeInfo };

  const gb = detectStorageGb(combinedRaw) ?? codeInfo?.gb ?? null;
  if (bestRow.baseGb > 0 && gb === null && bestRow.maxPrice >= BLOCK_CEILING_THRESHOLD) {
    return { matched: true, reason: `missing_storage:${bestRow.id}`, row: bestRow, modelCode: codeInfo };
  }
  const explicitConn = detectConnectivity(combinedRaw);
  const isCel = isMagicKeyboardRow(bestRow)
    ? false
    : explicitConn === "cellular" || (explicitConn === null && Boolean(codeInfo?.cellular));
  const ceiling =
    bestRow.maxPrice < BLOCK_CEILING_THRESHOLD
      ? bestRow.maxPrice
      : bestRow.maxPrice +
        storageBonus(gb, bestRow.baseGb, table.modifiers) +
        (isCel ? table.modifiers.cellular : 0);

  const numPrice = Number(price || 0);
  if (numPrice > ceiling) {
    return { matched: false, reason: `over_max_table:${bestRow.id}:${numPrice}>${ceiling}`, ceiling, row: bestRow, modelCode: codeInfo };
  }
  return { matched: true, reason: null, ceiling, row: bestRow, detectedGb: gb, isCellular: isCel, modelCode: codeInfo };
}
