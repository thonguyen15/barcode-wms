const JP_DELIVERED_RE = /お届け先にお届け済み|お届け済み|窓口でお渡し/;
const YAMATO_DELIVERED_RE = /配達完了|投函完了/;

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

/** Extract carrier hint and normalized 12-digit tracking number from an mvd field. */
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
  const digits = raw.replace(/[^0-9]/g, "");
  if (digits.length >= 11 && digits.length <= 13) {
    return { carrierHint: "auto", code: digits, url: "" };
  }
  return null;
}

/** Query Japan Post and/or Kuroneko Yamato for delivery status of a tracking input. */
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
    return parseJapanPostHtml(await res.text());
  }

  async function queryYamato() {
    if (parsed.url && parsed.carrierHint === "yamato") {
      const res = await fetchImpl(parsed.url, { headers: { "user-agent": ua } });
      if (!res.ok) return { found: false, delivered: false, carrier: "Yamato", statusText: "", latestDate: "" };
      return parseYamatoHtml(await res.text());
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
    return parseYamatoHtml(await res.text());
  }

  if (parsed.carrierHint === "japanpost") return queryJapanPost();
  if (parsed.carrierHint === "yamato") return queryYamato();

  const jp = await queryJapanPost();
  if (jp.found) return jp;
  return queryYamato();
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
