import { escapeHtml, itemDeepLink } from "./commands.mjs";

const CHECK_INTERVAL_MS = 60 * 1000;

function localDateAndHour(nowMs, timeZone) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    hour12: false,
  }).formatToParts(new Date(nowMs));
  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  const dateKey = `${map.year}-${map.month}-${map.day}`;
  const hour = Number(map.hour) % 24;
  return { dateKey, hour };
}

function buildSellerCondition(sellerId, status) {
  const clean = String(sellerId || "").trim();
  const isNumeric = /^\d+$/.test(clean);
  return {
    keyword: "",
    excludeKeyword: "",
    sort: "SORT_CREATED_TIME",
    order: "ORDER_DESC",
    status: [status],
    sizeId: [],
    categoryId: [],
    brandId: [],
    sellerId: isNumeric ? [clean] : [],
    priceMin: 0,
    priceMax: 0,
    itemConditionId: [],
    shippingPayerId: [],
    shippingFromArea: [],
    shippingMethod: [],
    colorId: [],
    hasCoupon: false,
    createdAfterDate: undefined,
    attributes: [],
    itemTypes: isNumeric ? [] : ["ITEM_TYPE_BEYOND"],
    skuIds: [],
    shopIds: isNumeric ? [] : [clean],
    excludeShippingMethodIds: [],
  };
}

/** Check a single seller profile for on-sale, sold, and unshipped trading items. */
export async function checkSellerProfile(sellerId, { searchMercari, fetchItemStatus }) {
  const [onSale, trading, soldOut] = await Promise.all([
    searchMercari(buildSellerCondition(sellerId, "STATUS_ON_SALE"), { pageSize: 120 }),
    searchMercari(buildSellerCondition(sellerId, "STATUS_TRADING"), { pageSize: 120 }),
    searchMercari(buildSellerCondition(sellerId, "STATUS_SOLD_OUT"), { pageSize: 120 }),
  ]);
  const unshipped = [];
  const waitReview = [];
  for (const it of trading.items) {
    const info = await fetchItemStatus(it.id);
    const entry = {
      id: it.id,
      name: info.name || it.name || it.id,
      price: info.price || Number(it.price || 0),
      txStatus: info.txStatus,
    };
    if (info.txStatus === "wait_shipping") unshipped.push(entry);
    else if (info.txStatus === "wait_review") waitReview.push(entry);
  }
  return {
    sellerId,
    onSaleCount: onSale.numFound,
    tradingCount: trading.numFound,
    soldOutCount: soldOut.numFound,
    totalSoldCount: trading.numFound + soldOut.numFound,
    unshipped,
    waitReview,
  };
}

/** Format a daily Telegram HTML summary report for checked seller profiles. */
export function formatProfileReport(results, dateKey) {
  const blocks = results.map((r) => {
    const header =
      `👤 <b>Profile ${escapeHtml(r.sellerId)}</b>\n` +
      `• Đang bán: <b>${r.onSaleCount}</b> | Đã bán: <b>${r.totalSoldCount}</b> (đang GD: ${r.tradingCount})\n` +
      `• Chưa ship: <b>${r.unshipped.length}</b> | Đã ship chờ đánh giá: <b>${r.waitReview.length}</b>`;
    if (!r.unshipped.length) return header;
    const lines = r.unshipped.map((it) => {
      const price = `¥${Number(it.price || 0).toLocaleString("ja-JP")}`;
      return `  ⏳ <b>${price}</b> | ${escapeHtml(it.name)}\n  ${itemDeepLink(it.id)}`;
    });
    return `${header}\n${lines.join("\n")}`;
  });
  return `📋 <b>Báo cáo Profile hàng ngày (${escapeHtml(dateKey)})</b>\n\n${blocks.join("\n\n")}`;
}

/** Create the daily profile ship checker running once per day at the configured hour. */
export function createProfileChecker({
  store,
  searchMercari,
  fetchItemStatus,
  sendReport,
  getSellerIds = () => [],
  getTargetHour = () => 9,
  getTimeZone = () => "Asia/Ho_Chi_Minh",
  log = () => {},
  now = () => Date.now(),
}) {
  async function tick() {
    const sellerIds = getSellerIds().map((s) => String(s || "").trim()).filter(Boolean);
    if (!sellerIds.length) return { ran: false, reason: "no_sellers" };
    const ts = now();
    const { dateKey, hour } = localDateAndHour(ts, getTimeZone());
    const targetHour = Number(getTargetHour());
    if (hour < (Number.isInteger(targetHour) ? targetHour : 9)) {
      return { ran: false, reason: "before_hour" };
    }
    const lastDate = await store.getSetting("profile_check_last_date");
    if (lastDate === dateKey) {
      return { ran: false, reason: "already_ran" };
    }
    const results = [];
    for (const sellerId of sellerIds) {
      results.push(await checkSellerProfile(sellerId, { searchMercari, fetchItemStatus }));
    }
    const text = formatProfileReport(results, dateKey);
    await sendReport(text);
    await store.setSetting("profile_check_last_date", dateKey, "profile-checker");
    log({ level: "info", msg: "profile_check_sent", dateKey, sellers: sellerIds.length });
    return { ran: true, dateKey, results };
  }

  async function loop(signal) {
    while (!signal?.aborted) {
      try {
        await tick();
      } catch (err) {
        log({ level: "warn", msg: "profile_check_error", err: err.message });
      }
      await new Promise((r) => setTimeout(r, CHECK_INTERVAL_MS));
    }
  }

  return { tick, loop };
}
