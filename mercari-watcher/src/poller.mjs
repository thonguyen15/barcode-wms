const BACKOFF_CAP_MS = 300 * 1000;
const EMPTY_PAUSE_MS = 15 * 60 * 1000;
const EMPTY_PAUSE_THRESHOLD = 3;
const ERROR_ALERT_COOLDOWN_MS = 30 * 60 * 1000;
const MAX_ALERT_ITEMS = 5;
const QUIET_RECHECK_MS = 60 * 1000;
const PRICE_DROP_MIN_RATIO = 0.1;
const LOOP_TICK_MS = 500;
const WATCH_CACHE_TTL_MS = 15 * 1000;
const SNAPSHOT_MIN_INTERVAL_MS = 5 * 1000;
const SNAPSHOT_IDLE_INTERVAL_MS = 30 * 1000;
const CLAIMED_MAX = 2000;

export function createPoller({
  store,
  searchMercari,
  alert,
  alertError,
  log = () => { },
  now = () => Date.now(),
  random = Math.random,
  getBudgetPerMinute = () => 120,
  getFreshWindowMin = () => 15,
  getTelegramLastError = () => null,
  getPollMinSec = () => 5,
  getPollMaxSec = () => 15,
  getWatchPollRange = () => null,
  onPollItems = null,
  isBlockedSeller = () => false,
  isQuietHour = () => false,
  isPaused = () => false,
}) {
  function baseInterval(watchId) {
    const custom = typeof getWatchPollRange === "function" ? getWatchPollRange(watchId) : null;
    const min = Math.max(1, Number(custom?.pollMinSec) || Number(getPollMinSec()) || 5);
    const max = Math.max(min, Number(custom?.pollMaxSec) || Number(getPollMaxSec()) || min);
    return Math.round((min + random() * (max - min)) * 1000);
  }
  const state = new Map();
  const requestTimes = [];
  const claimedItemIds = new Set();
  const claimedPriceDropKeys = new Set();
  let cachedWatches = null;
  let lastWatchesAt = 0;
  let lastSnapshotAt = 0;
  let lastSnapshotPaused = null;

  function claimItemId(id) {
    const key = String(id);
    if (claimedItemIds.has(key)) return false;
    claimedItemIds.add(key);
    if (claimedItemIds.size > CLAIMED_MAX) {
      claimedItemIds.delete(claimedItemIds.values().next().value);
    }
    return true;
  }
  function currentDayKey() {
    return new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Ho_Chi_Minh" }).format(new Date(now()));
  }

  let alertedTodayCount = 0;
  let alertedTodayDate = currentDayKey();

  function rollDailyCounter() {
    const today = currentDayKey();
    if (today !== alertedTodayDate) {
      alertedTodayDate = today;
      alertedTodayCount = 0;
    }
  }

  function getState(watch) {
    let s = state.get(watch.id);
    if (!s) {
      s = {
        intervalMs: watch.intervalSec * 1000,
        nextRunAt: 0,
        lastPollAt: 0,
        inFlight: false,
        consecutiveEmpty: 0,
        pausedUntil: 0,
        lastErrorAlertAt: 0,
        lastNumFound: 0,
        baselineDone: false,
      };
      state.set(watch.id, s);
    }
    return s;
  }

  function underBudget(ts) {
    const cutoff = ts - 60000;
    while (requestTimes.length && requestTimes[0] <= cutoff) requestTimes.shift();
    return requestTimes.length < getBudgetPerMinute();
  }

  async function pollWatch(watch, ts, { waitAlerts = true } = {}) {
    const s = getState(watch);
    const runAtIso = new Date(ts).toISOString();
    let condition;
    try {
      condition = JSON.parse(watch.paramsJson);
    } catch (err) {
      s.pausedUntil = ts + BACKOFF_CAP_MS;
      watch.lastRunAt = runAtIso;
      watch.lastError = `Invalid paramsJson: ${String(err.message).slice(0, 160)}`;
      await store.updateWatchRun(watch.id, {
        intervalSec: Math.round(s.intervalMs / 1000),
        lastRunAt: runAtIso,
        lastError: watch.lastError,
      });
      log({ level: "error", msg: "invalid_watch_params", watchId: watch.id, err: err.message });
      return;
    }
    let result;
    try {
      result = await searchMercari(condition);
    } catch (err) {
      s.intervalMs = Math.min(Math.max(s.intervalMs * 2, baseInterval(watch.id)), BACKOFF_CAP_MS);
      s.consecutiveEmpty = 0;
      watch.lastRunAt = runAtIso;
      watch.lastError = err.message.slice(0, 200);
      await store.updateWatchRun(watch.id, {
        intervalSec: Math.round(s.intervalMs / 1000),
        lastRunAt: runAtIso,
        lastError: watch.lastError,
      });
      log({ level: "warn", msg: "poll_error", watchId: watch.id, err: err.message, intervalMs: s.intervalMs });
      const transient = !err.status || err.status === 403 || err.status === 429 || err.status >= 500;
      if (transient && ts - s.lastErrorAlertAt > ERROR_ALERT_COOLDOWN_MS) {
        s.lastErrorAlertAt = ts;
        await alertError(watch, err);
      }
      return;
    }
    s.intervalMs = baseInterval(watch.id);
    s.lastNumFound = result.numFound;
    s.baselineDone = true;
    const isBaseline = watch.lastRunAt === null;
    const nextIntervalSec = Math.round(s.intervalMs / 1000);
    watch.intervalSec = nextIntervalSec;
    watch.lastRunAt = runAtIso;
    watch.lastError = null;
    const freshWindowStart = Math.floor((ts - getFreshWindowMin() * 60000) / 1000);
    const pageIds = result.items.map((it) => String(it.id));
    const seenMap =
      typeof store.getSeenItems === "function"
        ? await store.getSeenItems(pageIds)
        : new Map([...(await store.filterSeenIds(pageIds))].map((id) => [id, { itemId: id, price: 0 }]));
    const newRows = result.items.filter((it) => !seenMap.has(String(it.id)) && claimItemId(it.id));
    const insertSeenPromise = newRows.length
      ? Promise.resolve(
          store.insertSeenMany(
            newRows.map((it) => ({
              itemId: it.id,
              watchId: watch.id,
              name: it.name,
              price: it.price,
              createdUnix: Number(it.created),
              firstSeenAt: runAtIso,
            })),
          ),
        ).catch((err) => {
          log({ level: "warn", msg: "insert_seen_error", watchId: watch.id, err: err.message });
        })
      : Promise.resolve();
    let blockedSkipped = 0;
    const freshNew = isBaseline
      ? []
      : newRows.filter((it) => {
          if (Number(it.created) < freshWindowStart) return false;
          if (isBlockedSeller(it)) {
            blockedSkipped += 1;
            return false;
          }
          return true;
        });
    const priceDropCandidates = [];
    if (!isBaseline && typeof store.getAlertHistoryByIds === "function") {
      const condMin = Number(condition.priceMin || 0);
      const condMax = Number(condition.priceMax || 0);
      for (const it of result.items) {
        if (isBlockedSeller(it)) continue;
        const prev = seenMap.get(String(it.id));
        if (!prev) continue;
        const oldPrice = Number(prev.price || 0);
        const newPrice = Number(it.price || 0);
        if (oldPrice <= 0 || newPrice <= 0) continue;
        if (condMin > 0 && newPrice < condMin) continue;
        if (condMax > 0 && newPrice > condMax) continue;
        const dropRatio = (oldPrice - newPrice) / oldPrice;
        if (dropRatio + 1e-9 >= PRICE_DROP_MIN_RATIO) {
          priceDropCandidates.push({
            item: it,
            oldPrice,
            newPrice,
            dropPercent: Math.round(dropRatio * 100),
          });
        }
      }
    }
    const priceDropItems = [];
    const seenPriceUpdates = [];
    if (priceDropCandidates.length) {
      const histMap = await store.getAlertHistoryByIds(priceDropCandidates.map((c) => String(c.item.id)));
      for (const c of priceDropCandidates) {
        const hist = histMap.get(String(c.item.id));
        if (hist && hist.hasFiltered && !hist.hasSent) {
          const pdKey = `${c.item.id}:${c.newPrice}`;
          if (claimedPriceDropKeys.has(pdKey)) continue;
          claimedPriceDropKeys.add(pdKey);
          if (claimedPriceDropKeys.size > CLAIMED_MAX) claimedPriceDropKeys.delete(claimedPriceDropKeys.values().next().value);
          priceDropItems.push({
            ...c.item,
            priceDrop: { oldPrice: c.oldPrice, newPrice: c.newPrice, dropPercent: c.dropPercent },
          });
        } else if (typeof store.updateSeenPrice === "function") {
          seenPriceUpdates.push(
            Promise.resolve(store.updateSeenPrice(c.item.id, c.newPrice)).catch((err) => {
              log({ level: "warn", msg: "update_seen_price_error", watchId: watch.id, itemId: c.item.id, err: err.message });
            }),
          );
        }
      }
    }
    const fresh = [...freshNew, ...priceDropItems];
    if (result.items.length === 0) {
      s.consecutiveEmpty += 1;
      if (s.consecutiveEmpty >= EMPTY_PAUSE_THRESHOLD) {
        s.consecutiveEmpty = 0;
        s.pausedUntil = ts + EMPTY_PAUSE_MS;
        log({ level: "warn", msg: "soft_block_pause", watchId: watch.id, until: new Date(s.pausedUntil).toISOString() });
        if (ts - s.lastErrorAlertAt > ERROR_ALERT_COOLDOWN_MS) {
          s.lastErrorAlertAt = ts;
          await alertError(watch, new Error("Mercari trả về rỗng liên tục — pause 15 phút"));
        }
      }
    } else {
      s.consecutiveEmpty = 0;
    }
    log({
      level: "info",
      msg: "polled",
      watchId: watch.id,
      numFound: result.numFound,
      items: result.items.length,
      fresh: fresh.length,
      ...(blockedSkipped ? { blockedSkipped } : {}),
      baseline: isBaseline,
    });

    const postProcess = (async () => {
      const bgTasks = [
        insertSeenPromise,
        ...seenPriceUpdates,
        !isBaseline && typeof onPollItems === "function" && result.items.length
          ? Promise.resolve(onPollItems(watch, result.items, ts)).catch((err) => {
              log({ level: "warn", msg: "on_poll_items_error", watchId: watch.id, err: err.message });
            })
          : Promise.resolve(),
        Promise.resolve(
          store.updateWatchRun(watch.id, {
            intervalSec: nextIntervalSec,
            lastRunAt: runAtIso,
            lastError: null,
          }),
        ).catch((err) => {
          log({ level: "warn", msg: "update_watch_run_error", watchId: watch.id, err: err.message });
        }),
      ];
      const failedIds = [];
      if (fresh.length) {
        const head = fresh.slice(0, MAX_ALERT_ITEMS);
        const tail = fresh.slice(MAX_ALERT_ITEMS);
        const recordSent = async (items, res) => {
          const sentAt = new Date().toISOString();
          const defaultMode = res.mode === "filtered" && res.reason ? `filtered:${res.reason}` : res.mode;
          const byId = new Map(Array.isArray(res.itemResults) ? res.itemResults.map((r) => [String(r.id), r]) : []);
          let sentCount = 0;
          for (const item of items) {
            const perItem = byId.get(String(item.id));
            const itemMode = perItem
              ? perItem.filtered
                ? perItem.reason
                  ? `filtered:${perItem.reason}`
                  : "filtered"
                : res.mode
              : defaultMode;
            if (!String(itemMode || "").startsWith("filtered")) sentCount += 1;
            await store.insertAlert({
              watchId: watch.id,
              itemId: item.id,
              name: item.name,
              price: item.price,
              createdUnix: Number(item.created),
              sentAt,
              mode: itemMode,
            });
          }
          return sentCount;
        };
        const trySend = async (items) => {
          try {
            const res = await alert(watch, items);
            if (res && res.ok) {
              const sentCount = await recordSent(items, res);
              if (res.mode !== "filtered") {
                alertedTodayCount += sentCount;
              }
              if (typeof store.updateSeenPrice === "function") {
                for (const item of items) {
                  if (item.priceDrop) {
                    await Promise.resolve(store.updateSeenPrice(item.id, item.priceDrop.newPrice)).catch((err) => {
                      log({ level: "warn", msg: "update_seen_price_error", watchId: watch.id, itemId: item.id, err: err.message });
                    });
                  }
                }
              }
            } else {
              failedIds.push(...items.filter((it) => !it.priceDrop).map((it) => it.id));
              for (const it of items) {
                if (it.priceDrop) claimedPriceDropKeys.delete(`${it.id}:${it.priceDrop.newPrice}`);
              }
              log({ level: "warn", msg: "alert_failed", watchId: watch.id, count: items.length, mode: res?.mode, description: res?.description });
            }
          } catch (err) {
            failedIds.push(...items.filter((it) => !it.priceDrop).map((it) => it.id));
            for (const it of items) {
              if (it.priceDrop?.claimKey) claimedPriceDropKeys.delete(it.priceDrop.claimKey);
            }
            log({ level: "warn", msg: "alert_failed", watchId: watch.id, count: items.length, err: err.message });
          }
        };
        const alertWork = (async () => {
          await Promise.all(head.map((item) => trySend([item])));
          if (tail.length) {
            await trySend(tail);
          }
        })();
        bgTasks.push(alertWork);
      }
      await Promise.all(bgTasks);
      if (failedIds.length) {
        await store.deleteSeen(failedIds);
        for (const id of failedIds) claimedItemIds.delete(String(id));
      }
    })();

    if (waitAlerts) {
      await postProcess;
    } else {
      postProcess.catch((err) => {
        log({ level: "warn", msg: "post_process_error", watchId: watch.id, err: err.message });
      });
    }
  }

  function budgetUsedLastMinute(ts) {
    const cutoff = ts - 60000;
    while (requestTimes.length && requestTimes[0] <= cutoff) requestTimes.shift();
    return requestTimes.length;
  }

  async function getWatches(ts) {
    if (!cachedWatches || ts - lastWatchesAt >= WATCH_CACHE_TTL_MS) {
      cachedWatches = await store.listWatches();
      lastWatchesAt = ts;
    }
    return cachedWatches;
  }

  async function writeSnapshot(watches, ts) {
    const paused = Boolean(isPaused());
    const snapshot = {
      updatedAt: new Date().toISOString(),
      paused,
      alertedToday: alertedTodayCount,
      budgetUsedLastMinute: budgetUsedLastMinute(ts),
      telegramLastError: getTelegramLastError(),
      watches: watches.map((w) => {
        const s = state.get(w.id);
        return {
          id: w.id,
          name: w.name,
          enabled: w.enabled,
          intervalMs: s ? s.intervalMs : w.intervalSec * 1000,
          lastRunAt: w.lastRunAt,
          lastError: w.lastError,
          pausedUntil: s && s.pausedUntil ? new Date(s.pausedUntil).toISOString() : null,
          consecutiveEmpty: s ? s.consecutiveEmpty : 0,
          lastNumFound: s ? s.lastNumFound : 0,
          baselineDone: s ? s.baselineDone : false,
        };
      }),
    };
    lastSnapshotAt = ts;
    lastSnapshotPaused = paused;
    await store.setStatus("snapshot", JSON.stringify(snapshot));
    return snapshot;
  }

  async function tick({ waitAlerts = true } = {}) {
    rollDailyCounter();
    const ts = now();
    const paused = Boolean(isPaused());
    const pauseChanged = lastSnapshotPaused !== null && paused !== lastSnapshotPaused;
    if (paused) {
      if (lastSnapshotAt === 0 || pauseChanged || ts - lastSnapshotAt >= SNAPSHOT_IDLE_INTERVAL_MS) {
        await writeSnapshot(await getWatches(ts), ts);
      }
      return;
    }
    const watches = await getWatches(ts);
    const quiet = isQuietHour(ts);
    const priorityOf = (w) => {
      const custom = typeof getWatchPollRange === "function" ? getWatchPollRange(w.id) : null;
      return Number(custom?.pollMinSec) > 0 ? Number(custom.pollMinSec) : Number(getPollMinSec()) || 5;
    };
    const dueWatches = watches
      .filter((watch) => watch.enabled)
      .sort((a, b) => priorityOf(a) - priorityOf(b) || getState(a).lastPollAt - getState(b).lastPollAt);
    const toRun = [];
    for (const watch of dueWatches) {
      const s = getState(watch);
      if (s.inFlight) continue;
      if (ts < s.pausedUntil) continue;
      if (ts < s.nextRunAt) continue;
      if (quiet) {
        s.nextRunAt = ts + QUIET_RECHECK_MS;
        continue;
      }
      if (!underBudget(ts)) {
        s.nextRunAt = ts + 1000;
        continue;
      }
      requestTimes.push(ts);
      s.inFlight = true;
      s.lastPollAt = ts;
      toRun.push(watch);
    }
    const didPoll = toRun.length > 0;
    if (didPoll) {
      const runPromise = Promise.all(
        toRun.map(async (watch) => {
          const s = getState(watch);
          try {
            await pollWatch(watch, ts, { waitAlerts });
          } finally {
            s.inFlight = false;
            s.nextRunAt = now() + s.intervalMs;
          }
        }),
      );
      if (waitAlerts) {
        await runPromise;
      } else {
        runPromise.catch((err) => {
          log({ level: "error", msg: "watch_batch_error", err: err.message });
        });
      }
    }
    const shouldWriteSnapshot =
      lastSnapshotAt === 0 ||
      pauseChanged ||
      (didPoll && ts - lastSnapshotAt >= SNAPSHOT_MIN_INTERVAL_MS) ||
      ts - lastSnapshotAt >= SNAPSHOT_IDLE_INTERVAL_MS;
    if (shouldWriteSnapshot) {
      await writeSnapshot(watches, now());
    }
  }

  async function loop() {
    for (; ;) {
      try {
        await tick({ waitAlerts: false });
      } catch (err) {
        log({ level: "error", msg: "tick_error", err: err.message });
      }
      await new Promise((r) => setTimeout(r, LOOP_TICK_MS));
    }
  }

  function getStatus() {
    rollDailyCounter();
    return {
      alertedToday: alertedTodayCount,
      watches: [...state.entries()].map(([id, s]) => ({
        id,
        intervalSec: Math.round(s.intervalMs / 1000),
        pausedUntil: s.pausedUntil ? new Date(s.pausedUntil).toISOString() : null,
        consecutiveEmpty: s.consecutiveEmpty,
      })),
    };
  }

  return { tick, loop, getStatus };
}
