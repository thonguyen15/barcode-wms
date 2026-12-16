import { escapeHtml, itemDeepLink } from "./commands.mjs";

const CHECK_INTERVAL_MS = 60 * 1000;
const DETAIL_BATCH_SIZE = 5;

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

/** Extract Apple-style serial numbers and numeric tracking/ID codes from an item description. */
export function extractInventoryCodes(description) {
  const norm = String(description || "").normalize("NFKC");
  const serials = (
    norm.match(/\b(?=[A-Za-z0-9]{10,12}\b)(?=[A-Za-z0-9]*[A-Za-z])(?=[A-Za-z0-9]*\d)[A-Za-z0-9]+\b/g) || []
  ).map((s) => s.toUpperCase());
  const numeric = norm.match(/\b\d{8,14}\b/g) || [];
  return [...new Set([...serials, ...numeric])];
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

async function searchPaginatedSellerItems(searchMercari, condition, maxPages = 5) {
  const seenIds = new Set();
  const items = [];
  let numFound = 0;
  let pageToken = "";
  for (let page = 0; page < maxPages; page++) {
    const res = await searchMercari(condition, pageToken ? { pageSize: 120, pageToken } : { pageSize: 120 });
    if (page === 0) numFound = Number(res.numFound ?? (res.items || []).length);
    for (const it of res.items || []) {
      const key = String(it?.id || "");
      if (key && !seenIds.has(key)) {
        seenIds.add(key);
        items.push(it);
      }
    }
    if (!res.nextPageToken || !(res.items || []).length) break;
    pageToken = res.nextPageToken;
  }
  return { items, numFound: Math.max(numFound, items.length) };
}

/** Check a seller profile for on-sale/sold/unshipped items and sync UNKNOWN inventory to IN_STOCK. */
export async function checkSellerProfile(
  sellerId,
  { searchMercari, fetchItemStatus, fetchItemDetail, store } = {},
) {
  const [onSale, trading, soldOut] = await Promise.all([
    searchPaginatedSellerItems(searchMercari, buildSellerCondition(sellerId, "STATUS_ON_SALE")),
    searchPaginatedSellerItems(searchMercari, buildSellerCondition(sellerId, "STATUS_TRADING")),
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

  let inventorySync = null;
  const itemsToSync = [...onSale.items, ...unshipped];
  if (fetchItemDetail && typeof store?.markInventoryInStockByCodes === "function" && itemsToSync.length) {
    const extracted = [];
    for (let i = 0; i < itemsToSync.length; i += DETAIL_BATCH_SIZE) {
      const batch = itemsToSync.slice(i, i + DETAIL_BATCH_SIZE);
      const details = await Promise.all(
        batch.map((it) => fetchItemDetail(it.id).catch(() => ({ description: "" }))),
      );
      for (const dt of details) {
        extracted.push(...extractInventoryCodes(dt?.description || ""));
      }
    }
    const uniqueCodes = [...new Set(extracted)];
    const synced = await store.markInventoryInStockByCodes(uniqueCodes);
    inventorySync = {
      codesFound: uniqueCodes.length,
      updated: synced.updated || [],
      alreadyInStockCount: (synced.alreadyInStock || []).length,
    };
  }

  return {
    sellerId,
    onSaleCount: onSale.numFound,
    tradingCount: trading.numFound,
    soldOutCount: soldOut.numFound,
    totalSoldCount: trading.numFound + soldOut.numFound,
    unshipped,
    waitReview,
    inventorySync,
  };
}

/** Format a daily Telegram HTML summary report for checked seller profiles. */
export function formatProfileReport(results, dateKey) {
  const blocks = results.map((r) => {
    const lines = [
      `👤 <b>Profile ${escapeHtml(r.sellerId)}</b>`,
      `• Đang bán: <b>${r.onSaleCount}</b> | Đã bán: <b>${r.totalSoldCount}</b> (đang GD: ${r.tradingCount})`,
      `• Chưa ship: <b>${r.unshipped.length}</b> | Đã ship chờ đánh giá: <b>${r.waitReview.length}</b>`,
    ];
    if (r.inventorySync) {
      lines.push(
        `• Kiểm kho DB: chuyển <b>${r.inventorySync.updated.length}</b> item <code>UNKNOWN → IN_STOCK</code> (đã IN_STOCK: ${r.inventorySync.alreadyInStockCount}, đọc ${r.inventorySync.codesFound} mã)`,
      );
      for (const u of r.inventorySync.updated.slice(0, 15)) {
        const code = u.serialClean || u.packageId;
        lines.push(`  ✅ <code>${escapeHtml(code)}</code> | ${escapeHtml(u.name)}`);
      }
    }
    for (const it of r.unshipped) {
      const price = `¥${Number(it.price || 0).toLocaleString("ja-JP")}`;
      lines.push(`  ⏳ <b>${price}</b> | ${escapeHtml(it.name)}\n  ${itemDeepLink(it.id)}`);
    }
    return lines.join("\n");
  });
  return `📋 <b>Báo cáo Profile hàng ngày (${escapeHtml(dateKey)})</b>\n\n${blocks.join("\n\n")}`;
}

/** Create the daily profile ship checker running once per day at the configured hour. */
export function createProfileChecker({
  store,
  searchMercari,
  fetchItemStatus,
  fetchItemDetail,
  sendReport,
  getSellerIds = () => [],
  getTargetHour = () => 9,
  getTimeZone = () => "Asia/Ho_Chi_Minh",
  log = () => {},
  now = () => Date.now(),
}) {
  let running = false;

  async function runCheck({ markDaily = false } = {}) {
    const sellerIds = getSellerIds().map((s) => String(s || "").trim()).filter(Boolean);
    if (!sellerIds.length) return { ran: false, reason: "no_sellers" };
    if (running) return { ran: false, reason: "already_running" };
    running = true;
    try {
      const ts = now();
      const { dateKey } = localDateAndHour(ts, getTimeZone());
      const results = [];
      for (const sellerId of sellerIds) {
        results.push(
          await checkSellerProfile(sellerId, { searchMercari, fetchItemStatus, fetchItemDetail, store }),
        );
      }
      const text = formatProfileReport(results, dateKey);
      await sendReport(text);
      if (markDaily) {
        await store.setSetting("profile_check_last_date", dateKey, "profile-checker");
      }
      log({ level: "info", msg: "profile_check_sent", dateKey, sellers: sellerIds.length, manual: !markDaily });
      return { ran: true, dateKey, results };
    } finally {
      running = false;
    }
  }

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
    return runCheck({ markDaily: true });
  }

  async function runNow() {
    return runCheck({ markDaily: false });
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

  return { tick, runNow, loop };
}
