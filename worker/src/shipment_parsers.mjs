const JP_DELIVERED_RE = /お届け先にお届け済み|お届け済み|お届け済|窓口でお渡し/;
const YAMATO_DELIVERED_RE = /配達完了|投函完了|配達済/;
const SAGAWA_DELIVERED_RE = /配達完了|お届け完了|配達済/;
const ECO_DELIVERED_RE = /配達完了|お届け完了|置配完了|置き配完了|投函完了|配達済/;
const ABSENT_RE = /不在|持戻|持ち戻り|保管|お預かり/;
const ABNORMAL_RE =
  /配達中止|配送中止|中止|返送|返品|宛先不明|住所不明|転居|受取辞退|受領拒否|受け取り拒否|調査中|破損|紛失|遅延|遅れ|配達不可|お届けできません|引渡不可|確認中|異常/;

/** Classify a Japanese carrier status string into a normalized shipping stage. */
export function classifyShippingStage(statusText, delivered = false) {
  const s = String(statusText || "").trim();
  if (
    delivered ||
    JP_DELIVERED_RE.test(s) ||
    YAMATO_DELIVERED_RE.test(s) ||
    SAGAWA_DELIVERED_RE.test(s) ||
    ECO_DELIVERED_RE.test(s)
  ) {
    return { stage: "delivered", label: "Đã giao", icon: "📦" };
  }
  if (ABNORMAL_RE.test(s)) {
    return { stage: "abnormal", label: "Bất thường vận chuyển", icon: "🚨" };
  }
  if (ABSENT_RE.test(s)) {
    return { stage: "absent", label: "Vắng mặt / Giữ tại bưu cục", icon: "⚠️" };
  }
  if (/配達中|持ち出し中|持出中|配達に出発/.test(s)) {
    return { stage: "out_for_delivery", label: "Đang đi giao", icon: "🚚" };
  }
  if (/引受|発送|輸送中|通過|到着|集荷|荷物受付/.test(s)) {
    return { stage: "in_transit", label: "Đang vận chuyển", icon: "🚛" };
  }
  return { stage: "other", label: "Cập nhật vận chuyển", icon: "🔄" };
}

/** Return true only for delivered or abnormal/absent carrier statuses that should alert Telegram. */
export function shouldNotifyShippingStage(stage) {
  const key = typeof stage === "string" ? stage : stage?.stage;
  return key === "delivered" || key === "absent" || key === "abnormal";
}

/** Return true when Tokyo local time is between 00:00 and 06:59. */
export function isJapanQuietHour(nowMs = Date.now()) {
  const hourStr = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Tokyo",
    hour: "2-digit",
    hour12: false,
  }).format(new Date(nowMs));
  const hour = Number(hourStr) % 24;
  return hour >= 0 && hour < 7;
}

/** Parse a Japan Post tracking HTML response into carrier status. */
export function parseJapanPostHtml(html) {
  const text = String(html || "");
  if (!text || text.includes("お問い合わせ番号が見つかりません")) {
    return { found: false, delivered: false, carrier: "Japan Post", statusText: "", latestDate: "" };
  }
  const tables = [...text.matchAll(/<table[^>]*class="[^"]*tableType01[^"]*"[^>]*>([\s\S]*?)<\/table>/gi)];
  const historyHtml = tables[1]?.[1] || text;
  const rows = [...historyHtml.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)];
  let latestDate = "";
  let latestStatus = "";
  for (const r of rows) {
    const cells = [...r[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((c) =>
      c[1].replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim(),
    );
    if (cells.length >= 2 && /\d{4}\/\d{2}\/\d{2}/.test(cells[0])) {
      latestDate = cells[0];
      latestStatus = cells[1];
    }
  }
  const delivered = JP_DELIVERED_RE.test(latestStatus) || JP_DELIVERED_RE.test(historyHtml);
  return {
    found: Boolean(latestStatus || delivered),
    delivered,
    carrier: "Japan Post",
    statusText: latestStatus || (delivered ? "お届け済み" : ""),
    latestDate,
  };
}

/** Parse a Kuroneko Yamato tracking HTML response into carrier status. */
export function parseYamatoHtml(html) {
  const text = String(html || "");
  if (!text || text.includes("伝票番号未登録") || text.includes("伝票番号誤り")) {
    return { found: false, delivered: false, carrier: "Yamato", statusText: "", latestDate: "" };
  }
  const stateMatch = text.match(/tracking-invoice-block-state-title[^>]*>([^<]+)</);
  const statusText = stateMatch ? stateMatch[1].trim() : "";
  const dates = [...text.matchAll(/<div class="date">([^<]+)<\/div>/g)].map((m) => m[1].trim());
  const latestDate = dates.length ? dates[dates.length - 1] : "";
  const delivered = YAMATO_DELIVERED_RE.test(statusText);
  return {
    found: Boolean(statusText),
    delivered,
    carrier: "Yamato",
    statusText,
    latestDate,
  };
}

/** Parse a Sagawa Express tracking HTML response into carrier status. */
export function parseSagawaHtml(html) {
  const text = String(html || "");
  if (
    !text ||
    text.includes("お荷物データが登録されておりません") ||
    text.includes("お問い合わせNo.をお確かめ下さい") ||
    text.includes("該当なし")
  ) {
    return { found: false, delivered: false, carrier: "Sagawa", statusText: "", latestDate: "" };
  }
  const stateSpan = text.match(/class="[^"]*state[^"]*"[^>]*>([^<]+)</i);
  let statusText = stateSpan ? stateSpan[1].replace(/\s+/g, " ").trim() : "";
  let latestDate = "";

  const detailMatch = text.match(/<table[^>]*class="[^"]*table_okurijo_detail2[^"]*"[^>]*>([\s\S]*?)<\/table>/i);
  const detailHtml = detailMatch ? detailMatch[1] : text;
  const rows = [...detailHtml.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)];
  for (const r of rows) {
    const cells = [...r[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((c) =>
      c[1].replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim(),
    );
    if (cells.length >= 2 && /\d{2}\/\d{2}/.test(cells[1])) {
      statusText = cells[0].replace(/^[↓↑⇒\s]+/, "").trim() || statusText;
      latestDate = cells[1];
    }
  }
  const delivered = SAGAWA_DELIVERED_RE.test(statusText);
  return {
    found: Boolean(statusText),
    delivered,
    carrier: "Sagawa",
    statusText,
    latestDate,
  };
}

function extractInputValueById(html, id) {
  const tagRe = new RegExp(`<input\\b[^>]*\\bid=["']${id}["'][^>]*>`, "i");
  const tag = String(html || "").match(tagRe)?.[0] || "";
  if (!tag) return "";
  const val = tag.match(/\bvalue=["']([^"']*)["']/i)?.[1] || "";
  return val.replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
}

/** Parse an Eco Mercari Bin (SBS即配サポート / saqura-web.com) tracking HTML response. */
export function parseEcoMercariHtml(html) {
  const text = String(html || "");
  const statusText = extractInputValueById(text, "txtNewtype");
  if (!statusText || statusText.includes("該当する番号が見つかりません") || statusText.includes("見つかりません")) {
    return { found: false, delivered: false, carrier: "Eco Mercari", statusText: "", latestDate: "" };
  }
  const haidate = extractInputValueById(text, "txtHaidate");
  const shudate = extractInputValueById(text, "txtShudate");
  const latestDate = haidate || shudate || "";
  const delivered = ECO_DELIVERED_RE.test(statusText);
  return {
    found: true,
    delivered,
    carrier: "Eco Mercari",
    statusText,
    latestDate,
  };
}

/** Extract carrier hint and normalized tracking number from an mvd field. */
export function parseTrackingInput(rawMvd) {
  const raw = String(rawMvd || "").trim();
  if (!raw) return null;
  if (/trackings\.post\.japanpost\.jp/i.test(raw)) {
    const m = raw.match(/reqCodeNo1=(\d{11,13})/i);
    return { carrierHint: "japanpost", code: m ? m[1] : "", url: raw };
  }
  if (/kuronekoyamato\.co\.jp/i.test(raw)) {
    const m = raw.match(/no01=(\d{11,13})/i);
    return { carrierHint: "yamato", code: m ? m[1] : "", url: raw };
  }
  if (/sagawa-exp\.co\.jp/i.test(raw)) {
    const m = raw.match(/okurijoNo=(\d{10,13})/i);
    return { carrierHint: "sagawa", code: m ? m[1] : "", url: raw };
  }
  if (/saqura-web\.com/i.test(raw)) {
    const m = raw.match(/numberms=(\d{10,15})/i);
    return { carrierHint: "ecomercari", code: m ? m[1] : "", url: raw };
  }
  const digits = raw.replace(/[^0-9]/g, "");
  if (digits.length >= 10 && digits.length <= 14) {
    return { carrierHint: "auto", code: digits, url: "" };
  }
  return null;
}

async function readDecodedHtml(res) {
  const ct = String(res.headers?.get?.("content-type") || "").toLowerCase();
  if (typeof res.arrayBuffer === "function" && /shift_jis|sjis|ms932|windows-31j/.test(ct)) {
    try {
      return new TextDecoder("shift_jis").decode(await res.arrayBuffer());
    } catch {}
  }
  return res.text();
}

/** Query Japan Post, Kuroneko Yamato, and Sagawa Express for tracking status. */
export async function checkTrackingStatus(rawMvd, { fetchImpl = fetch } = {}) {
  const parsed = parseTrackingInput(rawMvd);
  if (!parsed) return { found: false, delivered: false, carrier: "", statusText: "", latestDate: "" };
  const ua = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

  async function queryJapanPost() {
    const url =
      parsed.url && parsed.carrierHint === "japanpost"
        ? parsed.url
        : `https://trackings.post.japanpost.jp/services/srv/search/direct?locale=ja&reqCodeNo1=${encodeURIComponent(parsed.code)}`;
    const res = await fetchImpl(url, { headers: { "user-agent": ua } });
    if (!res.ok) return { found: false, delivered: false, carrier: "Japan Post", statusText: "", latestDate: "" };
    return parseJapanPostHtml(await readDecodedHtml(res));
  }

  async function queryYamato() {
    if (parsed.url && parsed.carrierHint === "yamato") {
      const res = await fetchImpl(parsed.url, { headers: { "user-agent": ua } });
      if (!res.ok) return { found: false, delivered: false, carrier: "Yamato", statusText: "", latestDate: "" };
      return parseYamatoHtml(await readDecodedHtml(res));
    }
    const res = await fetchImpl("https://toi.kuronekoyamato.co.jp/cgi-bin/tneko", {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        "user-agent": ua,
      },
      body: `number00=1&number01=${encodeURIComponent(parsed.code)}&sch=%E3%81%8A%E5%95%8F%E3%81%84%E5%90%88%E3%82%8F%E3%81%9B%E9%96%8B%E5%A7%8B`,
    });
    if (!res.ok) return { found: false, delivered: false, carrier: "Yamato", statusText: "", latestDate: "" };
    return parseYamatoHtml(await readDecodedHtml(res));
  }

  async function querySagawa() {
    const url =
      parsed.url && parsed.carrierHint === "sagawa"
        ? parsed.url
        : `https://k2k.sagawa-exp.co.jp/p/web/okurijosearch.do?okurijoNo=${encodeURIComponent(parsed.code)}`;
    const res = await fetchImpl(url, { headers: { "user-agent": ua } });
    if (!res.ok) return { found: false, delivered: false, carrier: "Sagawa", statusText: "", latestDate: "" };
    return parseSagawaHtml(await readDecodedHtml(res));
  }

  async function queryEcoMercari() {
    const url =
      parsed.url && parsed.carrierHint === "ecomercari"
        ? parsed.url
        : `https://www.saqura-web.com/SBS_LTRC/KF_5020.aspx?numberms=${encodeURIComponent(parsed.code)}`;
    const res = await fetchImpl(url, { headers: { "user-agent": ua } });
    if (!res.ok) return { found: false, delivered: false, carrier: "Eco Mercari", statusText: "", latestDate: "" };
    return parseEcoMercariHtml(await readDecodedHtml(res));
  }

  if (parsed.carrierHint === "japanpost") return queryJapanPost();
  if (parsed.carrierHint === "yamato") return queryYamato();
  if (parsed.carrierHint === "sagawa") return querySagawa();
  if (parsed.carrierHint === "ecomercari") return queryEcoMercari();

  const jp = await queryJapanPost();
  if (jp.found) return jp;
  const ym = await queryYamato();
  if (ym.found) return ym;
  const sg = await querySagawa();
  if (sg.found) return sg;
  return queryEcoMercari();
}

/** Extract a clean Mercari seller or shop ID from a raw ID or profile URL. */
export function normalizeSellerInput(raw) {
  const text = String(raw || "").trim();
  if (!text) return "";
  const userMatch = text.match(/jp\.mercari\.com\/user\/profile\/(\d{4,20})/i);
  if (userMatch) return userMatch[1];
  const shopMatch = text.match(/jp\.mercari\.com\/shops\/profile\/([A-Za-z0-9_-]{6,40})/i);
  if (shopMatch) return shopMatch[1];
  if (/^[A-Za-z0-9_-]{4,40}$/.test(text)) return text;
  return "";
}
