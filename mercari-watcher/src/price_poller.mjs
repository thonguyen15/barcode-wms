import { escapeHtml, itemDeepLink } from "./commands.mjs";

const QUIET_RECHECK_MS = 60 * 1000;
const BACKOFF_CAP_MS = 300 * 1000;
export const DEFAULT_PRICE_INTERVAL_MS = 30 * 1000;

/** Format a Telegram HTML notification for a tracked item's price drop. */
export function formatPriceDropAlert({ itemId, name, oldPrice, newPrice }) {
  const oldStr = `¥${Number(oldPrice || 0).toLocaleString("ja-JP")}`;
  const newStr = `¥${Number(newPrice || 0).toLocaleString("ja-JP")}`;
  const diff = Math.max(0, Number(oldPrice || 0) - Number(newPrice || 0));
  const diffStr = `-¥${diff.toLocaleString("ja-JP")}`;
  const safeName = escapeHtml(name || itemId);
  return (
    `📉 <b>GIẢM GIÁ</b> | <s>${oldStr}</s> → <b>${newStr}</b> (${diffStr})\n` +
    `📦 ${safeName}\n` +
    itemDeepLink(itemId)
  );
}

/** Create the price-drop poller that removes items once they are no longer on_sale. */
export function createPricePoller({
  store,
  fetchItemStatus,
  alertPriceDrop,
  log = () => {},
  now = () => Date.now(),
  isQuietHour = () => false,
  intervalMs = DEFAULT_PRICE_INTERVAL_MS,
}) {
  let currentIntervalMs = intervalMs;
  let nextRunAt = 0;

  async function checkItem(row) {
    const info = await fetchItemStatus(row.itemId);
    if (info.httpStatus === 404 || (info.ok && info.status && info.status !== "on_sale")) {
      await store.removePriceWatch(row.itemId);
      log({
        level: "info",
        msg: "price_watch_removed",
        itemId: row.itemId,
        status: info.status || String(info.httpStatus),
      });
      return { action: "removed" };
    }
    if (!info.ok || info.price <= 0) {
      return { action: "skipped" };
    }
    if (row.lastPrice > 0 && info.price < row.lastPrice) {
      const oldPrice = row.lastPrice;
      await store.updatePriceWatchPrice(row.itemId, info.price);
      await alertPriceDrop({
        itemId: row.itemId,
        name: info.name || row.name,
        oldPrice,
        newPrice: info.price,
      });
      log({
        level: "info",
        msg: "price_drop_alerted",
        itemId: row.itemId,
        oldPrice,
        newPrice: info.price,
      });
      return { action: "dropped" };
    }
    if (row.lastPrice === 0 && info.price > 0) {
      await store.updatePriceWatchPrice(row.itemId, info.price);
    }
    return { action: "unchanged" };
  }

  async function tick() {
    const ts = now();
    if (isQuietHour(ts)) {
      nextRunAt = ts + QUIET_RECHECK_MS;
      return { sleptMs: QUIET_RECHECK_MS };
    }
    const watches = await store.listPriceWatches();
    if (!watches.length) {
      currentIntervalMs = intervalMs;
      nextRunAt = ts + intervalMs;
      return { sleptMs: intervalMs };
    }
    if (ts < nextRunAt) {
      return { sleptMs: Math.max(500, nextRunAt - ts) };
    }
    let failed = false;
    for (const row of watches) {
      try {
        await checkItem(row);
      } catch (err) {
        failed = true;
        log({ level: "warn", msg: "price_poll_error", itemId: row.itemId, err: err.message });
      }
    }
    if (failed) {
      currentIntervalMs = Math.min(Math.max(currentIntervalMs * 2, intervalMs), BACKOFF_CAP_MS);
    } else {
      currentIntervalMs = intervalMs;
    }
    nextRunAt = now() + currentIntervalMs;
    return { sleptMs: currentIntervalMs };
  }

  async function loop(signal) {
    while (!signal?.aborted) {
      let waitMs = intervalMs;
      try {
        const res = await tick();
        waitMs = res.sleptMs;
      } catch (err) {
        log({ level: "error", msg: "price_loop_error", err: err.message });
        waitMs = 5000;
      }
      await new Promise((r) => setTimeout(r, waitMs));
    }
  }

  return { tick, loop };
}
