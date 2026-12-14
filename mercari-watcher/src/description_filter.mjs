const KANJI_NUMS = {
  一: "1",
  二: "2",
  三: "3",
  四: "4",
  五: "5",
  六: "6",
  七: "7",
  八: "8",
  九: "9",
  十: "10",
};

export const DEFAULT_ALIASES_TEXT = [
  "アップルウォッチ=apple watch",
  "マックブック=macbook",
  "アイパッド=ipad",
  "アイフォーン=iphone",
  "アイフォン=iphone",
  "エアポッズ=airpods",
  "アップルペンシル=apple pencil",
].join("\n");

export const DEFAULT_DEFECTS_TEXT = [
  "ジャンク=ジャンク/Junk",
  "junk=ジャンク/Junk",
  "部品取り=ジャンク/Junk",
  "液晶割れ=Nứt/vỡ màn",
  "画面割れ=Nứt/vỡ màn",
  "ガラス割れ=Nứt/vỡ màn",
  "ひび割れ=Nứt/vỡ màn",
  "ヒビ割れ=Nứt/vỡ màn",
  "アクティベーションロック=Khóa iCloud/Lock",
  "ロック解除不可=Khóa iCloud/Lock",
  "パスコード不明=Khóa iCloud/Lock",
  "水没=Vào nước",
  "電源が入らない=Không lên nguồn",
  "電源入らない=Không lên nguồn",
  "起動しない=Không lên nguồn",
  "通電しない=Không lên nguồn",
  "不動品=Không lên nguồn",
].join("\n");

export const DEFAULT_TITLE_ABBREVIATIONS_TEXT = [
  "apple watch=AW",
  "アップルウォッチ=AW",
  "macbook pro=MBP",
  "macbook air=MBA",
  "macbook=MB",
  "マックブック=MB",
  "アイパッド=iPad",
  "アイフォーン=iPhone",
  "アイフォン=iPhone",
  "apple pencil=Pencil",
  "アップルペンシル=Pencil",
  "magic keyboard=MK",
  "マジックキーボード=MK",
  "airpods pro=APP",
  "airpods=AP",
  "エアポッズ=AP",
  "series=S",
  "シリーズ=S",
  "第1世代=1",
  "第2世代=2",
  "第3世代=3",
  "第4世代=4",
  "第5世代=5",
  "第6世代=6",
  "第7世代=7",
  "第8世代=8",
  "第9世代=9",
  "第10世代=10",
  "第11世代=11",
  "セルラー=Cel",
  "cellular=Cel",
  "gpsモデル=GPS",
  "アルミニウムケース=",
  "アルミニウム=",
  "aluminum=",
  "ミッドナイト=",
  "midnight=",
  "スターライト=",
  "starlight=",
  "スペースグレイ=",
  "スペースグレー=",
  "space gray=",
  "space grey=",
  "スペースブラック=",
  "space black=",
  "ジェットブラック=",
  "jet black=",
  "ナチュラルチタニウム=",
  "ブラックチタニウム=",
  "ホワイトチタニウム=",
  "デザートチタニウム=",
  "ブルーチタニウム=",
  "ローズゴールド=",
  "rose gold=",
  "グラファイト=",
  "graphite=",
  "シルバー=",
  "silver=",
  "ゴールド=",
  "gold=",
  "ブラック=",
  "black=",
  "ホワイト=",
  "white=",
  "ピンク=",
  "pink=",
  "ブルー=",
  "blue=",
  "グリーン=",
  "green=",
  "レッド=",
  "red=",
  "パープル=",
  "purple=",
  "イエロー=",
  "yellow=",
  "オレンジ=",
  "orange=",
].join("\n");

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Shorten a product title for compact Telegram display using newline `from=to` rules. */
export function shortenTitle(title, abbreviationsText, { stripBattery = false } = {}) {
  let s = String(title ?? "").normalize("NFKC").trim();
  if (!s) return "";
  if (stripBattery) {
    s = s.replace(/(?:バッテリー|電池)(?:最大容量|容量|残量|状態)?\s*[:：]?\s*\d{2,3}\s*%(?:\s*未満)?/gi, " ");
    s = s.replace(/\bbattery(?:\s+health)?\s*[:：]?\s*\d{2,3}\s*%/gi, " ");
  }
  const raw = typeof abbreviationsText === "string" ? abbreviationsText : DEFAULT_TITLE_ABBREVIATIONS_TEXT;
  const rules = [];
  for (const line of raw.split(/\r?\n/)) {
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const from = line.slice(0, eq).normalize("NFKC").trim();
    const to = line.slice(eq + 1).normalize("NFKC").trim();
    if (!from) continue;
    rules.push({ from, to });
  }
  rules.sort((a, b) => b.from.length - a.from.length);
  for (const { from, to } of rules) {
    s = s.replace(new RegExp(escapeRegExp(from), "gi"), to);
  }
  s = s.replace(/(^|[\s|/])S\s+(\d{1,2})\b/g, "$1S$2");
  s = s.replace(/[\(\[【「（]\s*[\)\]】」）]/g, " ");
  return s.replace(/\s+/g, " ").trim();
}

/** Parse newline-separated `from=to` alias rules into regex pairs (longest match first). */
export function parseAliasesText(text) {
  const raw = typeof text === "string" ? text : DEFAULT_ALIASES_TEXT;
  const entries = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const from = trimmed.slice(0, eq).trim().normalize("NFKC").toLowerCase();
    const to = trimmed.slice(eq + 1).trim().normalize("NFKC").toLowerCase();
    if (!from) continue;
    entries.push({ from, to });
  }
  entries.sort((a, b) => b.from.length - a.from.length);
  return entries.map(({ from, to }) => [new RegExp(escapeRegExp(from), "g"), to ? ` ${to} ` : " "]);
}

/** Parse newline-separated `keyword=label` defect rules. */
export function parseDefectsText(text) {
  const raw = typeof text === "string" ? text : DEFAULT_DEFECTS_TEXT;
  const rules = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf("=");
    const kw = (eq > 0 ? trimmed.slice(0, eq) : trimmed).trim().normalize("NFKC");
    const label = (eq > 0 ? trimmed.slice(eq + 1) : kw).trim();
    if (!kw) continue;
    rules.push({ key: kw.toLowerCase(), label: label || kw, re: new RegExp(escapeRegExp(kw), "i") });
  }
  return rules;
}

/** Normalize Japanese/English product text so generation and full-width variants match. */
export function normalizeJapaneseProductText(input, { aliasesText, glueNumbers = true } = {}) {
  let s = String(input ?? "").normalize("NFKC").toLowerCase();
  const aliases = parseAliasesText(aliasesText);
  for (const [re, replacement] of aliases) {
    s = s.replace(re, replacement);
  }
  s = s.replace(/第([一二三四五六七八九十])世代?/g, (_, k) => ` ${KANJI_NUMS[k] || k} `);
  s = s.replace(/第?\s*(\d{1,2})\s*世代/g, " $1 ");
  s = s.replace(/第\s*(\d{1,2})\b/g, " $1 ");
  s = s.replace(/(\d{1,2}(?:\.\d)?)\s*インチ/g, " $1 ");
  s = s.replace(/(\d{1,2})\s*(?:st|nd|rd|th)(?:\s*gen(?:eration)?)?/g, " $1 ");
  s = s.replace(/gen(?:eration)?\s*(\d{1,2})/g, " $1 ");
  s = s.replace(/[()[\]{}（）【】「」『』/／・,、。:：\-_"'”’+&×★☆◆◇■□●○◎♪!?~〜|｜]+/g, " ");
  s = s.replace(/([a-z0-9])([^\x00-\x7f])/g, "$1 $2");
  s = s.replace(/([^\x00-\x7f])([a-z0-9])/g, "$1 $2");
  s = s.replace(/\s+/g, " ").trim();
  if (glueNumbers) {
    s = s.replace(/\b([a-z]+)\s+(\d{1,2})\b/g, "$1$2");
  }
  return s;
}

export const DEFAULT_MIN_BATTERY = 80;

const BATTERY_GAP = "(?:[^\\d%<\\n。！？!?]{0,18}?|\\s*[:：】\\]」）]?\\s*\\n\\s*(?:約\\s*)?)";
const BATTERY_VALUE =
  "(<|under\\s+)?(\\d{2,3})(?:\\s*[~〜\\-]\\s*(\\d{2,3}))?\\s*(?:%|パーセント)(?!\\s*(?:off|オフ|引き|引|割引|値下げ|値引|クーポン|(?:まで)?充電(?:でき|可能|済み|し)))(\\s*(?:未満|を切))?";
const BATTERY_PRIMARY_RE = new RegExp(
  `(?:(?:バッテリー|電池)(?:の)?(?:最大容量|容量|状態|パフォーマンス)|最大容量|battery\\s*(?:health|max(?:imum)?\\s*capacity))${BATTERY_GAP}${BATTERY_VALUE}`,
  "gi",
);
const BATTERY_FALLBACK_RE = new RegExp(
  `(?:(?:バッテリー|電池(?:残量)?|battery)${BATTERY_GAP}|\\bBT\\s*[:：]?\\s*)${BATTERY_VALUE}`,
  "gi",
);

function matchBatteryRegex(nfkc, re) {
  for (const m of nfkc.matchAll(re)) {
    const val = Number(m[2]);
    if (!Number.isInteger(val) || val < 1 || val > 100) continue;
    if (m[3] !== undefined) {
      const upper = Number(m[3]);
      if (!Number.isInteger(upper) || upper < val || upper > 100) continue;
    }
    return { batteryPercent: val, batteryUnder: Boolean(m[1] || m[4]) };
  }
  return null;
}

/** Parse minimum battery threshold (0 disables filtering; empty/unset uses fallback). */
export function parseMinBattery(raw, fallback = DEFAULT_MIN_BATTERY) {
  if (raw === undefined || raw === null || String(raw).trim() === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(100, Math.floor(n));
}

/** Check whether extracted item battery info falls below the configured minimum threshold. */
export function isBatteryBelowMin(info, minBattery) {
  const min = Number(minBattery);
  if (!Number.isFinite(min) || min <= 0) return false;
  if (!info || info.batteryPercent === null || info.batteryPercent === undefined) return false;
  return info.batteryPercent < min || (Boolean(info.batteryUnder) && info.batteryPercent <= min);
}

/** Extract structured battery percentage and defect flags from item text. */
export function extractItemInfo(input, { defectsText } = {}) {
  const nfkc = String(input ?? "").normalize("NFKC");
  const bat = matchBatteryRegex(nfkc, BATTERY_PRIMARY_RE) || matchBatteryRegex(nfkc, BATTERY_FALLBACK_RE);
  const batteryPercent = bat ? bat.batteryPercent : null;
  const batteryUnder = bat ? bat.batteryUnder : false;
  let storage = null;
  const storageMatch = nfkc.match(/\b(16|32|64|128|256|512)\s*gb\b|\b([1248])\s*tb\b/i);
  if (storageMatch) {
    storage = storageMatch[1] ? `${storageMatch[1]}GB` : `${storageMatch[2]}TB`;
  }
  const seenLabels = new Set();
  const defects = [];
  for (const rule of parseDefectsText(defectsText)) {
    if (rule.re.test(nfkc) && !seenLabels.has(rule.label)) {
      seenLabels.add(rule.label);
      defects.push(rule);
    }
  }
  return { batteryPercent, batteryUnder, storage, defects };
}

/** Parse newline/semicolon-separated conditional price rules like `ipad 9 < 30000`. */
export function parsePriceRules(text, { aliasesText, titleAbbreviations } = {}) {
  const raw = String(text || "").trim();
  if (!raw) return [];
  const rules = [];
  for (const part of raw.split(/[\r\n;]+/)) {
    const line = part.trim();
    if (!line) continue;
    const m = line.match(/^(.+?)\s*(<=|<|=|:)\s*¥?\s*([\d,]+)\s*円?$/);
    if (!m) continue;
    const rawKw = m[1].trim();
    const op = m[2] === "<" ? "<" : "<=";
    const maxPrice = Number(m[3].replace(/,/g, ""));
    if (!Number.isFinite(maxPrice) || maxPrice <= 0) continue;
    if (rawKw === "*") {
      rules.push({ rawKw, normKw: "*", tokens: [], isWildcard: true, op, maxPrice });
      continue;
    }
    const shortenedKw = shortenTitle(rawKw, titleAbbreviations);
    const normKw = normalizeJapaneseProductText(shortenedKw, { aliasesText });
    const tokens = normKw.split(" ").filter(Boolean);
    if (!tokens.length) continue;
    rules.push({ rawKw, normKw, tokens, isWildcard: false, op, maxPrice });
  }
  return rules;
}

/** Check whether an item's price satisfies the most specific matching conditional price rule. */
export function matchesPriceRules({
  name = "",
  description = "",
  price = 0,
  priceRulesText = "",
  aliasesText,
  titleAbbreviations,
} = {}) {
  const rules = parsePriceRules(priceRulesText, { aliasesText, titleAbbreviations });
  if (!rules.length) return { matched: true, reason: null, rule: null };
  const shortenedCombined = `${shortenTitle(name, titleAbbreviations)}\n${shortenTitle(description, titleAbbreviations)}`;
  const normalized = normalizeJapaneseProductText(shortenedCombined, { aliasesText, glueNumbers: true });
  const unglued = normalizeJapaneseProductText(shortenedCombined, { aliasesText, glueNumbers: false });
  const padded = ` ${unglued} ${normalized} `;
  let best = null;
  for (const rule of rules) {
    const isMatch = rule.isWildcard || rule.tokens.every((t) => padded.includes(` ${t} `));
    if (!isMatch) continue;
    if (
      !best ||
      (!rule.isWildcard && best.isWildcard) ||
      rule.tokens.length > best.tokens.length ||
      (rule.tokens.length === best.tokens.length && rule.normKw.length > best.normKw.length)
    ) {
      best = rule;
    }
  }
  if (!best) return { matched: false, reason: "no_price_rule_match", rule: null };
  const numPrice = Number(price || 0);
  const ok = best.op === "<" ? numPrice < best.maxPrice : numPrice <= best.maxPrice;
  return ok
    ? { matched: true, reason: null, rule: best }
    : { matched: false, reason: `price_over_rule:${best.rawKw}${best.op}${best.maxPrice}`, rule: best };
}

/** Check whether an item's title and description match normalized filter criteria. */
export function matchesDescriptionFilter({
  name = "",
  description = "",
  price = 0,
  includeKeywords = [],
  excludeKeywords = [],
  priceRulesText = "",
  minBattery = null,
  excludeJunk = false,
  aliasesText,
  defectsText,
  titleAbbreviations,
} = {}) {
  const combinedRaw = `${name}\n${description}`;
  const normalized = normalizeJapaneseProductText(combinedRaw, { aliasesText });
  const info = extractItemInfo(combinedRaw, { defectsText });

  for (const kw of includeKeywords) {
    const normKw = normalizeJapaneseProductText(kw, { aliasesText });
    if (normKw && !normalized.includes(normKw)) {
      return { matched: false, reason: `missing_keyword:${kw}`, info };
    }
  }

  for (const kw of excludeKeywords) {
    const normKw = normalizeJapaneseProductText(kw, { aliasesText });
    if (normKw && normalized.includes(normKw)) {
      return { matched: false, reason: `excluded_keyword:${kw}`, info };
    }
  }

  if (priceRulesText && String(priceRulesText).trim()) {
    const priceCheck = matchesPriceRules({
      name,
      description,
      price,
      priceRulesText,
      aliasesText,
      titleAbbreviations,
    });
    if (!priceCheck.matched) {
      return { matched: false, reason: priceCheck.reason, info };
    }
  }

  if (excludeJunk && info.defects.length > 0) {
    return { matched: false, reason: `defect:${info.defects[0].key}`, info };
  }

  if (minBattery !== null && minBattery !== undefined && minBattery !== "" && isBatteryBelowMin(info, minBattery)) {
    const tag = info.batteryUnder ? `<${info.batteryPercent}` : String(info.batteryPercent);
    return { matched: false, reason: `low_battery:${tag}`, info };
  }

  return { matched: true, reason: null, info };
}
