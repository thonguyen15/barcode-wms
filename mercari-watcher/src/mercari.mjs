import { webcrypto as crypto } from "node:crypto";

const SEARCH_URL = "https://api.mercari.jp/v2/entities:search";
const ITEM_DETAIL_URL = "https://api.mercari.jp/items/get";
const SERVICE_FROM = "suruga";
const SESSION_TTL_MS = 30 * 60 * 1000;

const b64u = (buf) => Buffer.from(buf).toString("base64url");

export { parseMercariSearchUrl } from "./search_condition.mjs";

const keyPairPromise = crypto.subtle.generateKey(
  { name: "ECDSA", namedCurve: "P-256" },
  true,
  ["sign", "verify"],
);

const { alg: _alg, ext: _ext, key_ops: _keyOps, ...dpopJwk } = await crypto.subtle.exportKey(
  "jwk",
  (await keyPairPromise).publicKey,
);

const deviceUuid = crypto.randomUUID();
const cookieJar = new Map();

let searchSessionId = crypto.randomUUID();
let sessionStartedAt = Date.now();

const dpopJwkJson = JSON.stringify(dpopJwk);

async function buildDpopProof(htu, htm, nowMs) {
  const header = b64u(Buffer.from(JSON.stringify({ typ: "dpop+jwt", alg: "ES256", jwk: dpopJwk })));
  const payload = b64u(
    Buffer.from(
      JSON.stringify({
        iat: Math.floor(nowMs / 1000),
        jti: crypto.randomUUID(),
        htu,
        htm,
        uuid: deviceUuid,
      }),
    ),
  );
  const signingInput = `${header}.${payload}`;
  const signature = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    (await keyPairPromise).privateKey,
    Buffer.from(signingInput),
  );
  return `${signingInput}.${b64u(signature)}`;
}

function captureCookies(res) {
  const setCookies = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
  for (const sc of setCookies) {
    const [kv] = sc.split(";");
    const eq = kv.indexOf("=");
    if (eq > 0) cookieJar.set(kv.slice(0, eq).trim(), kv.slice(eq + 1).trim());
  }
}

export function rotateSessionIfNeeded(nowMs = Date.now()) {
  if (nowMs - sessionStartedAt > SESSION_TTL_MS) {
    searchSessionId = crypto.randomUUID();
    sessionStartedAt = nowMs;
  }
}

export function buildSearchBody(condition, { pageSize = 60, pageToken = "" } = {}) {
  return JSON.stringify({
    userId: "",
    config: { responseToggles: ["QUERY_SUGGESTION_WEB_1"] },
    pageSize,
    pageToken: String(pageToken || ""),
    searchSessionId,
    source: "BaseSerp",
    indexRouting: "INDEX_ROUTING_UNSPECIFIED",
    thumbnailTypes: [],
    searchCondition: {
      ...condition,
      sort: condition.sort === "SORT_DEFAULT" ? "SORT_SCORE" : condition.sort,
    },
    serviceFrom: SERVICE_FROM,
    withItemBrand: true,
    withItemSize: false,
    withItemPromotions: true,
    withItemSizes: true,
    withShopname: false,
    useDynamicAttribute: true,
    withSuggestedItems: true,
    withOfferPricePromotion: true,
    withProductSuggest: true,
    withParentProducts: false,
    withProductArticles: true,
    withSearchConditionId: false,
    withAuction: true,
    laplaceDeviceUuid: deviceUuid,
  });
}

export async function searchMercari(
  condition,
  { pageSize = 60, pageToken = "", fetchImpl = fetch, countryCode, includeAuctions = false } = {},
) {
  rotateSessionIfNeeded();
  const nowMs = Date.now();
  const dpop = await buildDpopProof(SEARCH_URL, "POST", nowMs);
  const headers = {
    "content-type": "application/json",
    accept: "application/json, text/plain, */*",
    "X-Platform": "web",
    "X-Country-Code": countryCode || process.env.MERCARI_COUNTRY_CODE || "VN",
    DPoP: dpop,
    origin: "https://jp.mercari.com",
    referer: "https://jp.mercari.com/",
    "user-agent":
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36",
    "accept-language": "ja",
    ...(cookieJar.size ? { cookie: [...cookieJar].map(([k, v]) => `${k}=${v}`).join("; ") } : {}),
  };
  const res = await fetchImpl(SEARCH_URL, {
    method: "POST",
    headers,
    body: buildSearchBody(condition, { pageSize, pageToken }),
    signal: AbortSignal.timeout(10000),
  });
  captureCookies(res);
  const status = res.status;
  const text = await res.text();
  if (status !== 200) {
    const err = new Error(`Mercari HTTP ${status}: ${text.slice(0, 200)}`);
    err.status = status;
    throw err;
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    const err = new Error("Mercari trả về JSON không hợp lệ");
    err.status = 200;
    throw err;
  }
  const rawItems = Array.isArray(parsed.items) ? parsed.items : [];
  const items = includeAuctions ? rawItems : rawItems.filter((it) => !it?.auction);
  const nextPageToken = String(parsed.meta?.nextPageToken || "");
  return { items, numFound: Number(parsed.meta?.numFound ?? items.length), nextPageToken };
}

/** Fetch an item's description and UI attributes from Mercari item detail API. */
export async function fetchItemDetail(itemId, { fetchImpl = fetch, countryCode } = {}) {
  if (!itemId || !/^m\d{5,}$/i.test(String(itemId))) return { description: "", attributes: [] };
  const nowMs = Date.now();
  const dpop = await buildDpopProof(ITEM_DETAIL_URL, "GET", nowMs);
  const headers = {
    accept: "application/json, text/plain, */*",
    "X-Platform": "web",
    "X-Country-Code": countryCode || process.env.MERCARI_COUNTRY_CODE || "VN",
    DPoP: dpop,
    origin: "https://jp.mercari.com",
    referer: `https://jp.mercari.com/item/${encodeURIComponent(itemId)}`,
    "user-agent":
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36",
    "accept-language": "ja",
    ...(cookieJar.size ? { cookie: [...cookieJar].map(([k, v]) => `${k}=${v}`).join("; ") } : {}),
  };
  const url = `${ITEM_DETAIL_URL}?id=${encodeURIComponent(itemId)}&include_item_attributes=true`;
  const res = await fetchImpl(url, {
    method: "GET",
    headers,
    signal: AbortSignal.timeout(2500),
  });
  captureCookies(res);
  if (res.status !== 200) return { description: "", attributes: [] };
  try {
    const parsed = JSON.parse(await res.text());
    const description = String(parsed?.data?.description ?? "").trim();
    const rawAttrs = Array.isArray(parsed?.data?.item_attributes) ? parsed.data.item_attributes : [];
    const attributes = [];
    for (const a of rawAttrs) {
      if (!a || a.show_on_ui === false || !a.text) continue;
      const vals = Array.isArray(a.values)
        ? a.values.map((v) => String(v?.text ?? "").trim()).filter(Boolean)
        : [];
      if (vals.length) attributes.push({ name: String(a.text).trim(), value: vals.join(", ") });
    }
    return { description, attributes };
  } catch {
    return { description: "", attributes: [] };
  }
}

/** Fetch an item's description from Mercari item detail API. */
export async function fetchItemDescription(itemId, opts = {}) {
  const { description } = await fetchItemDetail(itemId, opts);
  return description;
}

/** Fetch an item's live price, listing status, and transaction status from Mercari. */
export async function fetchItemStatus(itemId, { fetchImpl = fetch, countryCode } = {}) {
  const id = String(itemId || "").trim();
  if (!id || !/^m\d{5,}$/i.test(id)) {
    return { ok: false, httpStatus: 0, id, name: "", price: 0, status: "", txStatus: null, shippingFee: 0, shippingName: null };
  }
  const nowMs = Date.now();
  const dpop = await buildDpopProof(ITEM_DETAIL_URL, "GET", nowMs);
  const headers = {
    accept: "application/json, text/plain, */*",
    "X-Platform": "web",
    "X-Country-Code": countryCode || process.env.MERCARI_COUNTRY_CODE || "VN",
    DPoP: dpop,
    origin: "https://jp.mercari.com",
    referer: `https://jp.mercari.com/item/${encodeURIComponent(id)}`,
    "user-agent":
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36",
    "accept-language": "ja",
    ...(cookieJar.size ? { cookie: [...cookieJar].map(([k, v]) => `${k}=${v}`).join("; ") } : {}),
  };
  const url = `${ITEM_DETAIL_URL}?id=${encodeURIComponent(id)}&include_item_attributes=true`;
  const res = await fetchImpl(url, {
    method: "GET",
    headers,
    signal: AbortSignal.timeout(5000),
  });
  captureCookies(res);
  if (res.status !== 200) {
    return { ok: false, httpStatus: res.status, id, name: "", price: 0, status: "", sellerId: "", description: "", attributes: [], txStatus: null, shippingFee: 0, shippingName: null };
  }
  try {
    const parsed = JSON.parse(await res.text());
    const d = parsed?.data || {};
    const rawAttrs = Array.isArray(d.item_attributes) ? d.item_attributes : [];
    const attributes = [];
    for (const a of rawAttrs) {
      if (!a || a.show_on_ui === false || !a.text) continue;
      const vals = Array.isArray(a.values) ? a.values.map((v) => String(v?.text ?? "").trim()).filter(Boolean) : [];
      if (vals.length) attributes.push({ name: String(a.text).trim(), value: vals.join(", ") });
    }
    return {
      ok: true,
      httpStatus: 200,
      id,
      name: String(d.name || "").trim(),
      price: Number(d.price || 0),
      status: String(d.status || "").trim(),
      sellerId: String(d.seller?.id || "").trim(),
      created: Number(d.created || 0),
      updated: Number(d.updated || 0),
      description: String(d.description || "").trim(),
      attributes,
      txStatus: d.transaction_evidence?.status ? String(d.transaction_evidence.status) : null,
      shippingFee: Number(d.shipping_class?.total_fee || 0),
      shippingName: d.shipping_class?.name ? String(d.shipping_class.name) : null,
    };
  } catch {
    return { ok: false, httpStatus: 200, id, name: "", price: 0, status: "", sellerId: "", description: "", attributes: [], txStatus: null, shippingFee: 0, shippingName: null };
  }
}
