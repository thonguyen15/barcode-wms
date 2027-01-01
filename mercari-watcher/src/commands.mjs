import { detectAppleModelCode } from "./apple_model_codes.mjs";
import { parseMercariSearchUrl } from "./mercari.mjs";
import { extractItemInfo, shortenTitle } from "./description_filter.mjs";

const CONDITION_NAMES = {
  1: "新品・未使用",
  2: "目立った傷や汚れなし",
  3: "やや傷や汚れあり",
  4: "傷や汚れあり",
};

const escapeHtml = (s) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export { escapeHtml };

export function conditionName(itemConditionId) {
  const key = Number(itemConditionId);
  return CONDITION_NAMES[key] || String(itemConditionId);
}

const MAX_DESCRIPTION_LEN = 400;
const DEFAULT_APP_LINK_BASE = "https://barcode-wms.quocdat029x.workers.dev/m";

/** Build the Worker deep-link URL for a Mercari item or Mercari Shops product. */
export function itemDeepLink(itemId, base = process.env.MERCARI_APP_LINK_BASE || DEFAULT_APP_LINK_BASE) {
  const id = String(itemId || "").trim();
  return `${String(base).replace(/\/+$/, "")}/${id}`;
}

export function formatAlert(item, watchName, { defectsText, isVip = false, titleAbbreviations, summary = "" } = {}) {
  const price = `¥${Number(item.price || 0).toLocaleString("ja-JP")}`;
  const ageMin = Math.max(0, Math.round((Date.now() / 1000 - Number(item.created)) / 60));
  const cond = conditionName(item.itemConditionId);
  const itemUrl = itemDeepLink(item.id);
  const rawDesc = String(item.description || "").trim();
  const attrs = Array.isArray(item.attributes) ? item.attributes : [];
  const attrsAllText = attrs.map((a) => `${a.name}: ${a.value}`).join("\n");
  const attrsForDefect = attrs
    .filter((a) => a.value !== "なし")
    .map((a) => `${a.name}: ${a.value}`)
    .join("\n");
  const info = extractItemInfo(`${item.name || ""}\n${rawDesc}\n${attrsForDefect}`, { defectsText });
  const codeInfo = detectAppleModelCode(`${item.name || ""}\n${rawDesc}\n${attrsAllText}`);
  const storageInfo =
    info.storage ||
    extractItemInfo(attrsAllText, { defectsText }).storage ||
    (codeInfo?.gb ? `${codeInfo.gb}GB` : null);
  const shortName =
    titleAbbreviations !== undefined
      ? shortenTitle(item.name || "", titleAbbreviations, { stripBattery: info.batteryPercent !== null })
      : String(item.name || "");
  const name = escapeHtml(shortName);

  const topParts = [];
  if (isVip || item.isVip) topParts.push("⭐VIP");
  if (item.priceDrop && Number(item.priceDrop.oldPrice) > 0) {
    const oldFmt = `¥${Number(item.priceDrop.oldPrice).toLocaleString("ja-JP")}`;
    topParts.push(`📉 -${Number(item.priceDrop.dropPercent || 0)}% (${oldFmt}→<b>${price}</b>)`);
  } else {
    topParts.push(`<b>${price}</b>`);
  }
  if (info.batteryPercent !== null) {
    topParts.push(`🔋${info.batteryUnder ? "<" : ""}${info.batteryPercent}%`);
  }
  if (storageInfo) topParts.push(`💾${storageInfo}`);
  if (info.defects.length > 0) topParts.push(`⚠️${info.defects.map((d) => d.label).join(", ")}`);
  if (name) topParts.push(name);
  const topLine = topParts.join(" | ");

  const cleanSummary = String(summary || "").trim();
  const clippedDesc =
    rawDesc.length > MAX_DESCRIPTION_LEN ? `${rawDesc.slice(0, MAX_DESCRIPTION_LEN)}…` : rawDesc;
  const descBlock = cleanSummary
    ? `\n🤖 ${escapeHtml(cleanSummary)}\n`
    : clippedDesc
      ? `\n📝 ${escapeHtml(clippedDesc)}\n`
      : "\n";
  const codePart = codeInfo ? ` | 🔎${escapeHtml(codeInfo.code)} (${escapeHtml(codeInfo.label)})` : "";
  return (
    `${topLine}\n` +
    `🏷 ${cond} | ⏱ ${ageMin}p${codePart}` +
    descBlock +
    itemUrl
  );
}

export const BTN_START = "🔔 Start";
export const BTN_STOP = "🔕 Stop";
export const BTN_CHECK_PROFILE = "📋 Check Profile";

/** Build persistent reply keyboard with Start/Stop toggle and Check Profile buttons. */
export function buildMenuKeyboard({ subscribed }) {
  return {
    keyboard: [[{ text: subscribed ? BTN_STOP : BTN_START }, { text: BTN_CHECK_PROFILE }]],
    resize_keyboard: true,
    is_persistent: true,
  };
}

export function alertKeyboard(item) {
  return [[{ text: "📱 Mở trên Mercari", url: `https://jp.mercari.com/item/${item.id}` }]];
}

/** Extract Mercari user/shop seller IDs from profile URLs in free text. */
export function extractSellerIdsFromText(text) {
  const found = new Set();
  const raw = String(text || "");
  for (const m of raw.matchAll(/jp\.mercari\.com\/user\/profile\/(\d{4,20})/gi)) {
    found.add(m[1]);
  }
  for (const m of raw.matchAll(/jp\.mercari\.com\/shops\/profile\/([A-Za-z0-9_-]{6,40})/gi)) {
    found.add(m[1]);
  }
  return [...found];
}

/** Build inline keyboard with Block Seller and Report Item buttons. */
export function blockSellerKeyboard(item) {
  const sellerId = String(item?.sellerId || item?.shopId || "").trim().slice(0, 40);
  const maxItemLen = Math.max(0, 64 - 14 - sellerId.length);
  const itemId = String(item?.id || "").trim().slice(0, Math.min(22, maxItemLen));
  const row = [];
  if (sellerId) {
    row.push({ text: "🚫 Block người bán", callback_data: itemId ? `block_seller:${sellerId}:${itemId}` : `block_seller:${sellerId}` });
  }
  const fullItemId = String(item?.id || "").trim().slice(0, 40);
  if (fullItemId) {
    row.push({ text: "🚩 Report SP", callback_data: `report_item:${fullItemId}` });
  }
  return row.length ? [row] : undefined;
}

export function buildAuthorizedChecker(authorizedIdsEnv) {
  const allowed = new Set(
    (authorizedIdsEnv || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
  );
  return (userId) => allowed.has(String(userId));
}

export async function handleCommand({ text, userId, store, searchMercari, pollerStatus = null }) {
  const parts = (text || "").trim().split(/\s+/);
  const cmd = parts[0];
  if (cmd === "/watch") {
    const url = parts[1];
    if (!url) return { reply: "Cú pháp: /watch <url tìm kiếm Mercari>" };
    let condition;
    try {
      condition = parseMercariSearchUrl(url);
    } catch (err) {
      return { reply: `URL không hợp lệ: ${err.message}` };
    }
    if (!condition.keyword) {
      return { reply: "URL tìm kiếm Mercari phải có ?keyword=..." };
    }
    let result;
    try {
      result = await searchMercari(condition);
    } catch (err) {
      return { reply: `Mercari API lỗi: ${err.message}` };
    }
    if (!result.items.length) {
      return { reply: "Search hợp lệ nhưng trả về 0 item — không tạo watch." };
    }
    const created = await store.createWatch({
      name: condition.keyword,
      url,
      paramsJson: JSON.stringify(condition),
    });
    if (!created.created) {
      return { reply: `Watch này đã tồn tại (id ${created.id}).` };
    }
    return {
      reply: `✅ Đã thêm watch #${created.id}: ${condition.keyword} (numFound ${result.numFound}). Lần chạy đầu là baseline, sau đó sẽ alert item mới.`,
    };
  }
  if (cmd === "/watches") {
    const watches = await store.listWatches();
    if (!watches.length) return { reply: "Chưa có watch nào. Thêm bằng /watch <url>." };
    const lines = watches.map(
      (w) =>
        `#${w.id} "${w.name}" ${w.enabled ? "ON" : "OFF"} every ${w.intervalSec}s | last run ${w.lastRunAt || "chưa chạy"}${w.lastError ? ` | lỗi: ${w.lastError}` : ""}`,
    );
    return { reply: lines.join("\n") };
  }
  if (cmd === "/unwatch") {
    const id = Number(parts[1]);
    if (!Number.isInteger(id)) return { reply: "Cú pháp: /unwatch <id>" };
    const ok = await store.disableWatch(id);
    return { reply: ok ? `Đã tắt watch #${id}.` : `Không tìm thấy watch #${id}.` };
  }
  if (cmd === "/status") {
    const watches = await store.listWatches();
    const alertedToday = pollerStatus ? pollerStatus.alertedToday : await store.countSeenToday();
    const lines = [`Đã alert hôm nay: ${alertedToday}`];
    for (const w of watches) {
      const live = pollerStatus ? pollerStatus.watches.find((s) => s.id === w.id) || {} : {};
      const paused = live.pausedUntil ? ` | PAUSED tới ${live.pausedUntil}` : "";
      const empty = live.consecutiveEmpty ? ` | empty x${live.consecutiveEmpty}` : "";
      lines.push(
        `#${w.id} "${w.name}" ${w.enabled ? "ON" : "OFF"} | interval ${w.intervalSec}s | last poll ${w.lastRunAt || "chưa chạy"}${empty}${paused}${w.lastError ? ` | last error: ${w.lastError}` : ""}`,
      );
    }
    return { reply: lines.join("\n") };
  }
  return { reply: "Lệnh hỗ trợ: /watch <url>, /watches, /unwatch <id>, /status" };
}
