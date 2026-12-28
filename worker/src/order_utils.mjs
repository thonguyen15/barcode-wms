export const DEFAULT_SHIP_FEES = {
  aw: 210,
  ipad: 850,
  macbook: 1000,
  keyboard: 750,
  pencil: 210,
  else: 1000,
};

/** Parse stored JSON shipping fee map merged with defaults. */
export function parseShipFees(raw) {
  let obj = null;
  if (raw && typeof raw === "object") obj = raw;
  else if (typeof raw === "string" && raw.trim()) {
    try {
      obj = JSON.parse(raw);
    } catch {}
  }
  const out = { ...DEFAULT_SHIP_FEES };
  if (!obj) return out;
  for (const k of Object.keys(DEFAULT_SHIP_FEES)) {
    const v = Number(obj[k]);
    if (Number.isFinite(v) && v >= 0) out[k] = Math.round(v);
  }
  return out;
}

/** Ship fee heuristics by product name keywords, JPY. */
export function detectShipFee(name, fees = DEFAULT_SHIP_FEES) {
  const f = parseShipFees(fees);
  const n = String(name || "").normalize("NFKC").toLowerCase();
  if (/pencil|ペンシル/.test(n)) return f.pencil;
  if (/keyboard|キーボード|\bmk\b/.test(n)) return f.keyboard;
  if (/apple\s*watch|アップルウォッチ|\bwatch\b|\baw\b/.test(n)) return f.aw;
  if (/macbook|マックブック|\bmba\b|\bmbp\b/.test(n)) return f.macbook;
  if (/ipad|アイパッド/.test(n)) return f.ipad;
  return f.else;
}

/** Load configurable shipping fees from kv_store (fallback to defaults). */
export async function loadShipFees(db) {
  try {
    const { rows } = await db.execute({
      sql: "SELECT value FROM kv_store WHERE key = 'ship_fees_json' LIMIT 1",
      args: [],
    });
    return parseShipFees(rows[0]?.value);
  } catch {
    return { ...DEFAULT_SHIP_FEES };
  }
}

/** Resolve shipping fee for an item name using saved settings in kv_store. */
export async function resolveShipFee(db, name) {
  return detectShipFee(name, await loadShipFees(db));
}

function tokyoSvSeDate(d) {
  return d.toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" });
}

const HAS_TZ_RE = /(?:Z|[+-]\d{2}:?\d{2}|\b(?:GMT|UTC|JST|ICT)\b)\s*$/i;

function pad2(n) {
  return String(n).padStart(2, "0");
}

/** Normalize any date-ish input to a YYYY-MM-DD calendar day without double-shifting naive local times. */
export function parseAndNormalizeDate(input) {
  const fallback = tokyoSvSeDate(new Date());
  if (!input) return fallback;

  const cleaned = String(input).trim().replace(/\bat\b/gi, " ").replace(/\s+/g, " ");
  if (HAS_TZ_RE.test(cleaned)) {
    const withTz = new Date(cleaned);
    return isNaN(withTz.getTime()) ? fallback : tokyoSvSeDate(withTz);
  }

  const ymd = cleaned.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})\b/);
  if (ymd) return `${ymd[1]}-${pad2(ymd[2])}-${pad2(ymd[3])}`;

  const dmy = cleaned.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})\b/);
  if (dmy) return `${dmy[3]}-${pad2(dmy[2])}-${pad2(dmy[1])}`;

  const parsed = new Date(cleaned);
  if (isNaN(parsed.getTime())) return fallback;
  return `${parsed.getFullYear()}-${pad2(parsed.getMonth() + 1)}-${pad2(parsed.getDate())}`;
}

/** Extract product codes like m52146527465 / z123456789 from a code or URL. */
export function extractProductCode(input) {
  const s = String(input ?? "").trim();
  if (!s) return null;
  const match = s.match(/(?:^|[^a-z0-9])([mz]\d{5,})(?=$|[^a-z0-9])/i);
  return match ? match[1].toLowerCase() : null;
}

/** Convert a bare m.../z... item code into its Mercari or Yahoo Furima URL while repairing misrouted z-links. */
export function normalizeProductLink(input) {
  const s = String(input ?? "").trim();
  if (!s) return "";
  const badMercariZ = s.match(/^(?:https?:\/\/)?jp\.mercari\.com\/item\/(z\d{4,})(?:[/?#].*)?$/i);
  if (badMercariZ) return `https://paypayfleamarket.yahoo.co.jp/item/${badMercariZ[1].toLowerCase()}`;
  if (/^https?:\/\//i.test(s)) return s;
  if (/^m\d{4,}$/i.test(s)) return `https://jp.mercari.com/item/${s.toLowerCase()}`;
  if (/^z\d{4,}$/i.test(s)) return `https://paypayfleamarket.yahoo.co.jp/item/${s.toLowerCase()}`;
  return s;
}

/** Extract the clean tracking number from a raw MVD code or carrier tracking URL. */
export function extractTrackingCode(raw) {
  const s = String(raw || "").trim();
  if (!s) return "";
  if (/^https?:\/\//i.test(s)) {
    const m = s.match(/\d{10,14}/) || s.match(/\d+$/);
    return m ? m[0] : s;
  }
  return s;
}

/** Resolve a clickable carrier tracking URL for an MVD URL or 10+ digit tracking number. */
export function resolveTrackingHref(raw, carrier = "") {
  const s = String(raw || "").trim();
  if (!s) return "";
  if (/^https?:\/\//i.test(s)) return s;
  const digits = extractTrackingCode(s).replace(/[^0-9]/g, "");
  if (digits.length < 10) return "";
  const c = String(carrier || "").toLowerCase();
  if (c.includes("eco") || c.includes("sbs")) {
    return `https://www.saqura-web.com/SBS_LTRC/KF_5020.aspx?numberms=${encodeURIComponent(digits)}`;
  }
  if (c.includes("yamato")) return "https://toi.kuronekoyamato.co.jp/cgi-bin/tneko";
  if (c.includes("sagawa")) return `https://k2k.sagawa-exp.co.jp/p/web/okurijosearch.do?okurijoNo=${encodeURIComponent(digits)}`;
  return `https://trackings.post.japanpost.jp/services/srv/search/direct?locale=ja&reqCodeNo1=${encodeURIComponent(digits)}`;
}

function extractTrackingDigits(raw) {
  return extractTrackingCode(raw).toLowerCase();
}

/** Return true when two MVD strings refer to the same shipment code (exact or last 4 digits). */
export function isMvdMatch(a, b) {
  const n1 = extractTrackingDigits(a);
  const n2 = extractTrackingDigits(b);
  if (!n1 || !n2) return false;
  if (n1 === n2) return true;
  return n1.length >= 4 && n2.length >= 4 && n1.slice(-4) === n2.slice(-4);
}

/** Normalize a category string so aliases like aw/apple_watch compare equal. */
export function normCategoryKey(v) {
  const s = String(v || "").trim().toLowerCase().replace(/[\s_-]+/g, "");
  if (!s) return "";
  if (s === "aw" || s === "watch" || s === "applewatch") return "applewatch";
  if (s === "mk" || s === "magickeyboard" || s === "keyboard") return "keyboard";
  if (s === "pen" || s === "applepencil" || s === "pencil") return "pencil";
  if (s === "mba" || s === "mbp" || s === "mac" || s === "macbook") return "macbook";
  return s;
}

/** Return true when two categories can match (either side unspecified/else, or normalized keys match). */
export function isCategoryCompatible(catA, catB) {
  const a = normCategoryKey(catA);
  const b = normCategoryKey(catB);
  if (!a || !b || a === "else" || b === "else") return true;
  return a === b;
}

/** Find an active calendar order matching a warehouse item's MVD and category, returning its normalized link. */
export async function findMatchedOrderByMvd(db, mvd, { category = "", openOnly = true } = {}) {
  const cleanMvd = String(mvd || "").trim();
  if (!cleanMvd) return { matched: false, orderId: null, link: "" };
  try {
    const statusClause = openOnly ? " AND status = 'ORDERED'" : "";
    const { rows } = await db.execute(
      `SELECT id, mvd, link, category, status FROM items WHERE is_order = 1 AND is_deleted = 0${statusClause} AND mvd IS NOT NULL AND TRIM(mvd) != '' ORDER BY id DESC LIMIT 300`,
    );
    const mvdHits = rows.filter((o) => isMvdMatch(o.mvd, cleanMvd));
    if (!mvdHits.length) return { matched: false, orderId: null, link: "" };
    const itemCat = normCategoryKey(category);
    let hit = null;
    if (itemCat && itemCat !== "else") {
      hit =
        mvdHits.find((o) => normCategoryKey(o.category) === itemCat) ||
        mvdHits.find((o) => isCategoryCompatible(itemCat, o.category)) ||
        null;
    } else {
      hit = mvdHits[0];
    }
    if (!hit) return { matched: false, orderId: null, link: "" };
    return { matched: true, orderId: Number(hit.id), link: normalizeProductLink(hit.link || "") };
  } catch {
    return { matched: false, orderId: null, link: "" };
  }
}

function decodeBasicHtmlEntities(str) {
  return String(str ?? "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/g, "'")
    .replace(/&nbsp;/g, " ")
    .trim();
}

function cleanProductTitle(raw) {
  let title = decodeBasicHtmlEntities(raw);
  title = title
    .replace(/\s+(?:by|[-|｜])\s*メルカリ\s*$/i, "")
    .replace(/\s*(?:[-|｜])\s*(?:Yahoo!フリマ(?:（旧PayPayフリマ）)?|PayPayフリマ)\s*$/i, "")
    .trim();
  if (/^(?:メルカリ|Yahoo!フリマ(?:（旧PayPayフリマ）)?|PayPayフリマ)$/i.test(title)) {
    return null;
  }
  return title || null;
}

function parseJsonStringLiteral(raw) {
  try {
    return JSON.parse(`"${raw}"`);
  } catch {
    return raw;
  }
}

/** Best-effort scrape of product title and price from a marketplace listing URL. */
export async function fetchProductMetaFromLink(rawUrl) {
  const result = { title: null, price: null };
  let parsedUrl;
  try {
    parsedUrl = new URL(String(rawUrl || "").trim());
  } catch {
    return result;
  }
  if (!/^https?:$/i.test(parsedUrl.protocol)) return result;

  const host = parsedUrl.hostname.toLowerCase();
  if (
    host === "localhost" ||
    host === "::1" ||
    /^127\./.test(host) ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^169\.254\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host)
  ) {
    return result;
  }

  try {
    const resp = await fetch(parsedUrl.toString(), {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
        "Accept-Language": "ja,en;q=0.9",
      },
      redirect: "follow",
      signal: AbortSignal.timeout(8000),
    });
    if (!resp.ok) return result;

    const html = await resp.text();

    const nextDataMatch = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
    if (nextDataMatch) {
      try {
        const nd = JSON.parse(nextDataMatch[1]);
        const byId = nd?.props?.initialState?.itemsState?.items?.byId;
        const itemObj =
          (byId && typeof byId === "object" ? Object.values(byId)[0] : null) ||
          nd?.props?.pageProps?.item ||
          null;
        if (itemObj) {
          if (itemObj.title) result.title = cleanProductTitle(itemObj.title);
          if (itemObj.price !== undefined && itemObj.price !== null) {
            const p = parseFloat(itemObj.price);
            if (Number.isFinite(p) && p >= 0) result.price = p;
          }
        }
      } catch {}
    }

    if (!result.title) {
      const nextOgTitle = html.match(/"og:title"[^}]{0,200}?"content":"((?:\\.|[^"\\])+)"/);
      const nextTitle = html.match(/"title","0",\{"children":"((?:\\.|[^"\\])+)"\}/);
      const metaOgTitle =
        html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i) ||
        html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:title["']/i);
      const htmlTitle = html.match(/<title[^>]*>([^<]+)<\/title>/i);

      const rawTitle =
        (nextOgTitle && parseJsonStringLiteral(nextOgTitle[1])) ||
        (nextTitle && parseJsonStringLiteral(nextTitle[1])) ||
        (metaOgTitle && metaOgTitle[1]) ||
        (htmlTitle && htmlTitle[1]) ||
        null;

      if (rawTitle) {
        result.title = cleanProductTitle(rawTitle);
      }
    }

    if (result.price === null) {
      const nextPrice = html.match(/"product:price:amount"[^}]{0,200}?"content":"(\d+(?:\.\d+)?)"/);
      const metaPrice =
        html.match(/<meta[^>]+(?:name|property)=["']product:price:amount["'][^>]+content=["'](\d+(?:\.\d+)?)["']/i) ||
        html.match(/<meta[^>]+content=["'](\d+(?:\.\d+)?)["'][^>]+(?:name|property)=["']product:price:amount["']/i);
      const jsonPrice = html.match(/"price"\s*:\s*"?(\d{2,9})"?/);

      const rawPrice = (nextPrice && nextPrice[1]) || (metaPrice && metaPrice[1]) || (jsonPrice && jsonPrice[1]) || null;
      if (rawPrice !== null) {
        const num = parseFloat(rawPrice);
        if (Number.isFinite(num) && num >= 0) result.price = num;
      }
    }
  } catch (e) {
    console.warn("fetchProductMetaFromLink failed:", e.message);
  }

  return result;
}
