import { detectAppleModelCode } from "./apple_model_codes.mjs";
import { extractItemInfo, normalizeJapaneseProductText, shortenTitle } from "./description_filter.mjs";
import {
  CURRENT_PRESET_VERSION,
  DEFAULT_APPLE_WATCH_ROWS,
  DEFAULT_IPAD_ROWS,
  DEFAULT_MAGIC_KEYBOARD_ROWS,
  DEFAULT_MODIFIERS,
  MODEL_VALID_STORAGE_GB,
} from "./max_price_presets.mjs";

export {
  CURRENT_PRESET_VERSION,
  DEFAULT_APPLE_WATCH_ROWS,
  DEFAULT_IPAD_ROWS,
  DEFAULT_MAGIC_KEYBOARD_ROWS,
  DEFAULT_MODIFIERS,
};

const CELLULAR_RE = /(?:セルラー|cellular|sim\s*フリー|sim\s*free|\blte\b|wi-?fi\s*\+\s*cellular)/i;
const WIFI_ONLY_RE = /wi-?fiモデル|wifiモデル|wi-?fiのみ|gpsモデル/i;
const MAGIC_KEYBOARD_RE = /(?:magic\s*keyboard|マジックキーボード|\bmk\b)/i;
const IPAD_BUNDLE_RE = /(?:セット|本体付き|本体と|ipad本体|キーボード付き|とmagic|とマジック)/i;
const BLOCK_CEILING_THRESHOLD = 300;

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

function findRefinementRows(rows, titleHit, opts) {
  if (!titleHit) return [];
  const out = [];
  for (const row of rows) {
    if (row.id === titleHit.row.id) continue;
    const variants = row.keywords.split("|").map((s) => s.trim()).filter(Boolean);
    const matches = variants.some((variant) => {
      const shortVar = shortenTitle(variant, opts.titleAbbreviations);
      const normVar = normalizeJapaneseProductText(shortVar, { aliasesText: opts.aliasesText, glueNumbers: false });
      const tokens = normVar.split(" ").filter(Boolean);
      return tokens.length > 0 && isMoreSpecificRefinement(titleHit, { row, score: tokens.length, len: normVar.length, tokens });
    });
    if (matches) out.push(row);
  }
  return out;
}

/** Conservative title-only max-price check to skip items/get when price exceeds every valid config ceiling. */
export function evaluateMaxPriceTableEarly({
  name = "",
  price = 0,
  tableRaw,
  aliasesText,
  titleAbbreviations,
} = {}) {
  const table = parseMaxPriceTable(tableRaw);
  if (!table.rows.some((r) => r.maxPrice > 0)) return { matched: true, reason: null };
  if (detectProductInfoConflict({ name, description: "", tableRaw: table, aliasesText, titleAbbreviations })) {
    return { matched: true, reason: "title_conflict" };
  }
  const mkListing = isMagicKeyboardListing(name);
  const candidateRows = mkListing ? table.rows.filter(isMagicKeyboardRow) : table.rows;
  const opts = { aliasesText, titleAbbreviations };
  const titlePadded = buildPaddedText(name, opts);
  const titleHit = findBestMatchingHit(candidateRows, titlePadded, opts);
  const codeInfo = detectAppleModelCode(name);
  let bestRow = titleHit ? titleHit.row : null;
  if (codeInfo) {
    const codeRow = candidateRows.find((r) => r.id === codeInfo.rowId) || null;
    if (!bestRow || (bestRow.id === "aw-ultra-1" && (codeInfo.rowId === "aw-ultra-2" || codeInfo.rowId === "aw-ultra-3"))) {
      bestRow = codeRow;
    }
  }
  if (!bestRow) return { matched: true, reason: "no_model_match" };
  const possibleRows = [bestRow, ...findRefinementRows(candidateRows, titleHit, opts)];
  if (possibleRows.some((r) => r.maxPrice <= 0)) {
    return { matched: true, reason: `no_ceiling:${bestRow.id}`, row: bestRow, modelCode: codeInfo };
  }
  const titleGb = detectStorageGb(name) ?? codeInfo?.gb ?? null;
  const titleConn = detectConnectivity(name);
  let maxCeiling = 0;
  for (const r of possibleRows) {
    if (r.maxPrice < BLOCK_CEILING_THRESHOLD) {
      maxCeiling = Math.max(maxCeiling, r.maxPrice);
      continue;
    }
    const validGbs = validStorageForRow(r);
    const maxGb = r.baseGb > 0 ? (titleGb ?? (validGbs ? Math.max(...validGbs) : 1024)) : 0;
    const celBonus = isMagicKeyboardRow(r) || titleConn === "wifi" ? 0 : table.modifiers.cellular;
    maxCeiling = Math.max(maxCeiling, r.maxPrice + storageBonus(maxGb, r.baseGb, table.modifiers) + celBonus);
  }
  const numPrice = Number(price || 0);
  if (numPrice > maxCeiling) {
    return { matched: false, reason: `over_max_table:${bestRow.id}:${numPrice}>${maxCeiling}`, ceiling: maxCeiling, row: bestRow, modelCode: codeInfo, early: true };
  }
  return { matched: true, reason: null, ceiling: maxCeiling, row: bestRow, modelCode: codeInfo };
}
