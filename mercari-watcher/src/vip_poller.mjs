const BACKOFF_CAP_MS = 300 * 1000;
const QUIET_RECHECK_MS = 60 * 1000;
const ERROR_ALERT_COOLDOWN_MS = 30 * 60 * 1000;
const MAX_SELLERS_PER_BATCH = 50;
const MAX_ALERT_ITEMS = 5;
export const DEFAULT_VIP_INTERVAL_MS = 15 * 1000;

/** Build a Mercari searchCondition batching numeric sellerIds and alphanumeric shopIds. */
export function buildVipSearchCondition(ids) {
  const sellerId = [];
  const shopIds = [];
  for (const raw of ids) {
    const id = String(raw || "").trim();
    if (!id) continue;
    if (/^\d+$/.test(id)) sellerId.push(id);
    else shopIds.push(id);
  }
  let itemTypes = [];
  if (shopIds.length && !sellerId.length) itemTypes = ["ITEM_TYPE_BEYOND"];
  else if (shopIds.length && sellerId.length) itemTypes = ["ITEM_TYPE_MERCARI", "ITEM_TYPE_BEYOND"];
  return {
    keyword: "",
    excludeKeyword: "",
    sort: "SORT_CREATED_TIME",
    order: "ORDER_DESC",
    status: ["STATUS_ON_SALE"],
    sizeId: [],
    categoryId: [],
    brandId: [],
    sellerId,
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
    itemTypes,
    skuIds: [],
    shopIds,
    excludeShippingMethodIds: [],
  };
}

/** Create the batched VIP seller poller running every 15s without empty-result soft-block pauses. */
export function createVipPoller({
  store,
  searchMercari,
  getVipSellers,
  alert,
  alertError = async () => {},
  log = () => {},
  now = () => Date.now(),
  getFreshWindowMin = () => 15,
  isQuietHour = () => false,
  isPaused = () => false,
  intervalMs = DEFAULT_VIP_INTERVAL_MS,
}) {
  const baselinedSellers = new Set();
  let currentIntervalMs = intervalMs;
  let nextRunAt = 0;
  let lastErrorAlertAt = 0;

  function markBaselined(ids) {
    for (const id of ids) {
      const clean = String(id || "").trim();
      if (clean) baselinedSellers.add(clean);
    }
  }

  async function pollChunk(chunk, ts) {
    const runAtIso = new Date(ts).toISOString();
    const condition = buildVipSearchCondition(chunk);
    const result = await searchMercari(condition);
    const freshWindowStart = Math.floor((ts - getFreshWindowMin() * 60000) / 1000);
    const pageIds = result.items.map((it) => String(it.id));
    const seenIds = await store.filterSeenIds(pageIds);
    const newRows = result.items.filter((it) => !seenIds.has(String(it.id)));
    await store.insertSeenMany(
      newRows.map((it) => ({
        itemId: it.id,
        watchId: 0,
        name: it.name,
        price: it.price,
        createdUnix: Number(it.created),
        firstSeenAt: runAtIso,
      })),
    );
    const fresh = [];
    for (const it of newRows) {
      const ownerId = String(it.sellerId || it.shopId || "").trim();
      if (ownerId && !baselinedSellers.has(ownerId)) continue;
      if (Number(it.created) >= freshWindowStart) {
        fresh.push({ ...it, isVip: true });
      }
    }
    for (const id of chunk) baselinedSellers.add(id);
    log({
      level: "info",
      msg: "vip_polled",
      sellers: chunk.length,
      items: result.items.length,
      fresh: fresh.length,
    });
    if (!fresh.length) return;

    const vipWatch = { id: 0, name: "VIP Seller", isVipWatch: true };
    const head = fresh.slice(0, MAX_ALERT_ITEMS);
    const tail = fresh.slice(MAX_ALERT_ITEMS);
    const failedIds = [];
    const trySend = async (batch) => {
      try {
        const res = await alert(vipWatch, batch);
        if (res && res.ok) {
          const sentAt = new Date(now()).toISOString();
          const defaultMode = res.mode === "filtered" && res.reason ? `filtered:${res.reason}` : res.mode;
          const byId = new Map(Array.isArray(res.itemResults) ? res.itemResults.map((r) => [String(r.id), r]) : []);
          for (const item of batch) {
            const perItem = byId.get(String(item.id));
            const itemMode = perItem
              ? perItem.filtered
                ? perItem.reason
                  ? `filtered:${perItem.reason}`
                  : "filtered"
                : res.mode
              : defaultMode;
            await store.insertAlert({
              watchId: 0,
              itemId: item.id,
              name: item.name,
              price: item.price,
              createdUnix: Number(item.created),
              sentAt,
              mode: itemMode,
            });
          }
        } else {
          failedIds.push(...batch.map((it) => it.id));
        }
      } catch (err) {
        failedIds.push(...batch.map((it) => it.id));
        log({ level: "warn", msg: "vip_alert_failed", err: err.message });
      }
    };
    await Promise.all(head.map((item) => trySend([item])));
    if (tail.length) {
      await trySend(tail);
    }
    if (failedIds.length) {
      await store.deleteSeen(failedIds);
    }
  }

  async function tick() {
    if (isPaused()) return;
    const ids = [...getVipSellers()].map((s) => String(s || "").trim()).filter(Boolean);
    const activeSet = new Set(ids);
    for (const old of baselinedSellers) {
      if (!activeSet.has(old)) baselinedSellers.delete(old);
    }
    if (!ids.length) return;
    const ts = now();
    if (ts < nextRunAt) return;
    if (isQuietHour(ts)) {
      nextRunAt = ts + QUIET_RECHECK_MS;
      return;
    }
    try {
      for (let i = 0; i < ids.length; i += MAX_SELLERS_PER_BATCH) {
        await pollChunk(ids.slice(i, i + MAX_SELLERS_PER_BATCH), ts);
      }
      currentIntervalMs = intervalMs;
      nextRunAt = now() + currentIntervalMs;
    } catch (err) {
      currentIntervalMs = Math.min(Math.max(currentIntervalMs * 2, intervalMs), BACKOFF_CAP_MS);
      nextRunAt = now() + currentIntervalMs;
      log({ level: "warn", msg: "vip_poll_error", err: err.message, intervalMs: currentIntervalMs });
      const transient = !err.status || err.status === 403 || err.status === 429 || err.status >= 500;
      if (transient && ts - lastErrorAlertAt > ERROR_ALERT_COOLDOWN_MS) {
        lastErrorAlertAt = ts;
        await alertError({ id: 0, name: "VIP Seller" }, err);
      }
    }
  }

  async function loop() {
    for (;;) {
      try {
        await tick();
      } catch (err) {
        log({ level: "error", msg: "vip_tick_error", err: err.message });
      }
      await new Promise((r) => setTimeout(r, 1000));
    }
  }

  return { tick, loop, markBaselined };
}
