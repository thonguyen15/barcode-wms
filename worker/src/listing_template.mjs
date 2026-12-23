import { getDb } from "./db.mjs";

const RULES_KV_KEY = "title_shorten_rules_json";
const RULES_CACHE_TTL_MS = 5 * 60 * 1000;
const MERCARI_TITLE_MAX = 40;
let rulesCache = null;

export const DEFAULT_TITLE_RULES = [
  { from: "Magic Keyboard Folio for", to: "Magic Keyboard Folio" },
  { from: "Magic Keyboards for", to: "Magic Keyboard" },
  { from: "Magic Keyboard for", to: "Magic Keyboard" },
  { from: "Smart Keyboard Folio for", to: "Smart Keyboard Folio" },
  { from: "Wi-Fi + Cellular", to: "セルラー" },
  { from: "Wi-Fi + Cell", to: "セルラー" },
  { from: "Wifi + Cell", to: "セルラー" },
  { from: "Wi-Fi+Cell", to: "セルラー" },
  { from: "Wi-Fi, Cellular", to: "セルラー" },
  { from: "Wi-Fi", to: "" },
  { from: "Wifi", to: "" },
  { from: "GPS + Cellular", to: "GPS+セルラー" },
  { from: "GPS+Cell", to: "GPS+セルラー" },
  { from: "Cellular", to: "セルラー" },
  { from: "CELL", to: "セルラー" },
  { from: "cel", to: "セルラー" },
  { from: "Aluminum", to: "" },
  { from: "Alum", to: "" },
  { from: "アルミニウム", to: "" },
  { from: "Titanium", to: "チタン" },
  { from: "チタニウム", to: "チタン" },
  { from: "ステンレススチール", to: "ステンレス" },
  { from: "Stainless Steel", to: "ステンレス" },
  { from: "Stainless", to: "ステンレス" },
  { from: "ケース用", to: "" },
  { from: "Charcoal Gray", to: "チャコールグレイ" },
  { from: "Space Gray", to: "スペースグレイ" },
  { from: "Space Grey", to: "スペースグレイ" },
  { from: "Space Black", to: "スペースブラック" },
  { from: "Jet Black", to: "ジェットブラック" },
  { from: "Veiled Grey", to: "ベールドグレー" },
  { from: "Midnight", to: "ミッドナイト" },
  { from: "Starlight", to: "スターライト" },
  { from: "Silver", to: "シルバー" },
  { from: "Gold", to: "ゴールド" },
  { from: "Graphite", to: "グラファイト" },
  { from: "Natural", to: "ナチュラル" },
  { from: "Denim", to: "デニム" },
  { from: "Black", to: "ブラック" },
  { from: "White", to: "ホワイト" },
  { from: "Nike", to: "ナイキ" },
  { from: "スポーツロップ", to: "スポーツループ" },
  { from: "Sport Band", to: "スポーツバンド" },
  { from: "Sport Loop", to: "スポーツループ" },
  { from: "Milanese Loop", to: "ミラネーゼループ" },
  { from: "Braided Solo Loop", to: "ブレイデッドソロループ" },
  { from: "Solo Loop", to: "ソロループ" },
  { from: "Alpine Loop", to: "アルパインループ" },
  { from: "Trail Loop", to: "トレイルループ" },
  { from: "Ocean Band", to: "オーシャンバンド" },
];

function escapeRegex(s) {
  return String(s || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function normalizeRuleList(raw) {
  if (!Array.isArray(raw)) return DEFAULT_TITLE_RULES;
  const cleaned = [];
  for (const r of raw) {
    const from = String(r?.from ?? "").trim();
    if (!from) continue;
    cleaned.push({ from, to: String(r?.to ?? "").trim() });
  }
  return cleaned;
}

/** Load custom title shortening rules from kv_store (cached 5m, falls back to defaults). */
export async function loadTitleShortenRules(env, { force = false } = {}) {
  if (!force && rulesCache && Date.now() - rulesCache.loadedAt < RULES_CACHE_TTL_MS) {
    return rulesCache.rules;
  }
  try {
    if (!env) return DEFAULT_TITLE_RULES;
    const { rows } = await getDb(env).execute({
      sql: "SELECT value FROM kv_store WHERE key = ? LIMIT 1",
      args: [RULES_KV_KEY],
    });
    const rules = rows[0]?.value ? normalizeRuleList(JSON.parse(String(rows[0].value))) : DEFAULT_TITLE_RULES;
    rulesCache = { loadedAt: Date.now(), rules };
    return rules;
  } catch {
    return DEFAULT_TITLE_RULES;
  }
}

/** Persist custom title shortening rules to kv_store and invalidate cache. */
export async function saveTitleShortenRules(env, rawRules) {
  const rules = normalizeRuleList(rawRules);
  await getDb(env).execute({
    sql: "INSERT OR REPLACE INTO kv_store (key, value) VALUES (?, ?)",
    args: [RULES_KV_KEY, JSON.stringify(rules)],
  });
  rulesCache = { loadedAt: Date.now(), rules };
  return rules;
}

function extractBatteryPercent(battery) {
  const m = String(battery || "").match(/(\d{1,3})\s*%/);
  return m ? `${m[1]}%` : "";
}

const JUNK_PATTERN = /ジャンク|\bjunk\b|動作未確認|不具合|不良|電源が入らない|起動不可|画面割れ|液晶割れ|訳あり/i;
const APPLE_CARE_PATTERN = /アップルケア|アップルサービス|apple\s*care/i;
const NET_RESTRICT_NOTE_PATTERN = /network\s*restrict|利用制限|赤ロム|残債|[△▲×✕]/i;

function isJunkItem(item) {
  return JUNK_PATTERN.test(String(item?.condition || "")) || JUNK_PATTERN.test(String(item?.name || ""));
}

function hasAppleCare(coverage) {
  return APPLE_CARE_PATTERN.test(String(coverage || ""));
}

function formatCoverageLine(rawCoverage) {
  const raw = String(rawCoverage || "").trim();
  if (!raw || /^(?:none|no|1|-)$/i.test(raw) || /1978\/0?4/.test(raw)) return "";
  const untilMatch = raw.match(/(20\d{2}\/\d{1,2}\/\d{1,2})\s*まで保証/);
  if (hasAppleCare(raw)) {
    return untilMatch ? `【保証】アップルケア有り（${untilMatch[1]}まで）` : "【保証】アップルケア有り";
  }
  const clean = raw.replace(/^購入日[：:]\s*/, "").trim();
  const buyYm = clean.match(/^(20\d{2}\/\d{1,2})/);
  if (buyYm && untilMatch) {
    return `【購入日】${buyYm[1]}（保証 ${untilMatch[1]}まで）`;
  }
  const stripped = clean.replace(/[（(][^）)]*保証付きですので[^）)]*[）)]/g, "").trim();
  return stripped ? `【購入日】${stripped}` : "";
}

function resolveConditionPrefix(item) {
  if (isJunkItem(item)) {
    return /ジャンク/.test(String(item?.name || "")) ? "" : "【ジャンク】";
  }
  const c = String(item?.condition || "").trim();
  if (!c) return "";
  if (c.includes("新品") || c.includes("未使用")) return "新品同様 ";
  if ((c.includes("美品") && !c.includes("小傷")) || c.includes("目立った傷") || c.includes("綺麗")) return "美品 ";
  return "";
}

function applyCustomRules(text, rules) {
  const sorted = [...(rules || DEFAULT_TITLE_RULES)].sort((a, b) => b.from.length - a.from.length);
  let out = text;
  for (const rule of sorted) {
    if (!rule.from) continue;
    const asciiWord = /^[A-Za-z0-9]/.test(rule.from) && /[A-Za-z0-9]$/.test(rule.from);
    const pattern = asciiWord ? `\\b${escapeRegex(rule.from)}\\b` : escapeRegex(rule.from);
    out = out.replace(new RegExp(pattern, "gi"), rule.to);
  }
  return out;
}

function formatJapaneseProductName(rawName, rules = DEFAULT_TITLE_RULES) {
  let s = String(rawName || "").trim();
  if (!s) return "";
  s = s.replace(/\bIPad\b/g, "iPad");
  s = s.replace(/\(\s*(\d+)(?:st|nd|rd|th)\s+(?:generation|gen)\s*\)/gi, "第$1世代 ");
  s = s.replace(/\(\s*(\d+)(?:st|nd|rd|th)\s+gen\s*,\s*([^)]+)\)/gi, "第$1世代 $2 ");
  s = s.replace(/\b(\d+)(?:st|nd|rd|th)\s+(?:generation|gen)\b/gi, "第$1世代");
  s = s.replace(/\(\s*(GPS\s*\+\s*Cell(?:ular)?|GPS|Cellular|CELL)\s*\)/gi, " $1 ");
  s = s.replace(/,\s*(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+(\d{4})/gi, ", $1");
  s = s.replace(/(\d+(?:\.\d+)?)\s*(?:-?\s*inch|")/gi, "$1インチ");
  s = s.replace(/\bSize\s*(\d+)\b/gi, "サイズ$1");
  s = s.replace(/^(?:Watch|Aw)\s+/i, "Apple Watch ");
  s = s.replace(/^SE\s*(?=\(|第)/i, "Apple Watch SE ");
  s = s.replace(/^Ip\s+/i, "iPhone ");
  s = applyCustomRules(s, rules);
  s = s.replace(/ブラック\s+Unity/gi, "Black Unity");
  s = s.replace(/\b(\d{2})MM\b/g, "$1mm");
  s = s.replace(/\s*,\s*(?![^()]*\))/g, " ");
  s = s.replace(/\(\s*\)/g, "");
  s = s.replace(/\s+/g, " ").trim();
  return s;
}

function enforceMercariTitleLimit(prefix, body, tailTag) {
  const compose = (b) => {
    const head = `${prefix}${b}`.trim();
    return tailTag ? `${head} ${tailTag}`.trim() : head;
  };
  let cur = body;
  if (compose(cur).length <= MERCARI_TITLE_MAX) return compose(cur);
  cur = cur.replace(/GPS\+セルラー/g, "セルラー").replace(/\bGPS\b/gi, "").replace(/\s+/g, " ").trim();
  if (compose(cur).length <= MERCARI_TITLE_MAX) return compose(cur);
  cur = cur.replace(/^Apple Watch /i, "Watch ").replace(/インチ/g, "型").replace(/\s+/g, " ").trim();
  if (compose(cur).length <= MERCARI_TITLE_MAX) return compose(cur);
  cur = cur.replace(/\s+/g, "");
  if (compose(cur).length <= MERCARI_TITLE_MAX) return compose(cur);
  const reserve = prefix.length + (tailTag ? tailTag.length + 1 : 0);
  const maxBody = Math.max(1, MERCARI_TITLE_MAX - reserve);
  return compose(cur.slice(0, maxBody)).slice(0, MERCARI_TITLE_MAX);
}

/** Build a Japanese Mercari title capped at 40 characters using built-in and custom shortening rules. */
export function formatMercariTitle(item, rules = DEFAULT_TITLE_RULES) {
  const prefix = resolveConditionPrefix(item);
  const shortName = formatJapaneseProductName(item.name || item.package_id || "", rules);
  const batteryPct = extractBatteryPercent(item.battery);
  const careTag = !isJunkItem(item) && hasAppleCare(item.coverage) ? "アップルケア有り" : "";
  const tailTag = [careTag, batteryPct ? `BT${batteryPct}` : ""].filter(Boolean).join(" ");
  return enforceMercariTitleLimit(prefix, shortName, tailTag);
}

const LOCKABLE_CATEGORIES = new Set(["macbook", "iphone", "ipad", "apple_watch"]);
const BAND_CATEGORIES = new Set(["band", "apple_watch_band"]);

function shouldAppendSimFreeLine(item) {
  if (isJunkItem(item)) return false;
  if (NET_RESTRICT_NOTE_PATTERN.test(String(item?.note || ""))) return false;
  const cat = String(item?.category || "").trim().toLowerCase();
  const name = String(item?.name || "");
  if (/keyboard|pencil|folio|バンド|ループ|ブレスレット|ケース用/i.test(name)) return false;
  if (cat === "iphone" || /\biphone\b|^ip\s+/i.test(name)) return true;
  const isCellular = /\b(?:cellular|cell|cel)\b|セルラー/i.test(name);
  return isCellular && (cat === "ipad" || /\bipad\b/i.test(name));
}

function resolveVerificationLine(item, batteryPct) {
  if (isJunkItem(item)) return "";
  const cat = String(item.category || "").trim().toLowerCase();
  const nameLower = String(item.name || "").toLowerCase();
  const looksBand = /バンド|ループ|ブレスレット|ケース用|\bband\b|\bloop\b/i.test(nameLower);
  const looksAccessory = /keyboard|pencil|folio|mouse|trackpad/i.test(nameLower);
  if (BAND_CATEGORIES.has(cat) || (!cat && looksBand && !batteryPct)) return "";
  const simSuffix = shouldAppendSimFreeLine(item) ? "SIMフリー・残債なし。" : "";
  if (LOCKABLE_CATEGORIES.has(cat) && !looksAccessory && !looksBand) {
    return `動作確認済・初期化済・アクティベーションロック解除済。${simSuffix}`;
  }
  if (!cat && !looksAccessory && !looksBand && /\b(macbook|iphone|ipad|apple\s*watch|watch\s+(?:se|series|ultra))\b/i.test(nameLower)) {
    return `動作確認済・初期化済・アクティベーションロック解除済。${simSuffix}`;
  }
  return "動作確認済です。";
}

/** Format an item's fields into a ready-to-paste Japanese Mercari listing text. */
export function formatMercariListingText(item, rules = DEFAULT_TITLE_RULES) {
  const titleLine = formatMercariTitle(item, rules);
  const batteryPct = extractBatteryPercent(item.battery);
  const sections = [];
  if (titleLine) sections.push(titleLine);

  const specLines = [];
  const rawCond = String(item.condition || "").trim();
  if (rawCond) {
    const cleanCond = rawCond.replace(/一応写真参考お願い致します。?/g, "写真にてご確認ください。").trim();
    specLines.push(`【状態】${cleanCond}`);
  }
  const serial = String(item.serial_clean || item.serial_raw || item.serial || "").trim();
  if (serial) specLines.push(`【シリアル】${serial}`);
  if (batteryPct) specLines.push(`【バッテリー】最大容量 ${batteryPct}`);
  const covLine = formatCoverageLine(item.coverage);
  if (covLine) specLines.push(covLine);
  if (specLines.length) sections.push(specLines.join("\n"));

  const footerLines = [];
  const verifyLine = resolveVerificationLine(item, batteryPct);
  if (verifyLine) footerLines.push(verifyLine);
  footerLines.push("画像のものが全てです（スタンド除く）。即購入OK・丁寧に梱包し発送します。");
  footerLines.push(
    isJunkItem(item)
      ? "※ジャンク品のため動作保証なし・現状渡しとなります。ご理解いただける方のみご購入ください。"
      : "※中古品のため微細なスレ等はご容赦ください。完璧を求める方・神経質な方はご遠慮ください。",
  );
  sections.push(footerLines.join("\n"));
  let out = sections.join("\n\n");
  if (out.length > 256) {
    out = out.replace("・丁寧に梱包し発送します", "").replace("完璧を求める方・", "");
  }
  return out;
}

/** Build a Telegram inline button that copies the listing text directly to clipboard (falls back to callback if > 256 chars). */
export function buildGetListingButton(item, rules = DEFAULT_TITLE_RULES) {
  const text = formatMercariListingText(item, rules);
  if (text && text.length <= 256) {
    return { text: "📋 GET", copy_text: { text } };
  }
  return { text: "📋 GET", callback_data: `get_listing:${item.id}` };
}
