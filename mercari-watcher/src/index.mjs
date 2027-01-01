import { createServer } from "node:http";
import { pathToFileURL } from "node:url";
import { createTursoClient, createStore } from "./store.mjs";
import { searchMercari, parseMercariSearchUrl, fetchItemDetail, fetchItemStatus } from "./mercari.mjs";
import { createPoller } from "./poller.mjs";
import { createSellerSpamTracker } from "./seller_spam_detector.mjs";
import { createVipPoller } from "./vip_poller.mjs";
import { createProfileChecker } from "./profile_checker.mjs";
import { startTestFilterLoop } from "./test_filter_worker.mjs";
import { createAlertDispatcher } from "./alert_dispatch.mjs";
import { createTelegramHandlers } from "./telegram_handlers.mjs";
import { createQuietHoursChecker, createSettings } from "./settings.mjs";
import { createTelegram } from "./telegram.mjs";
import {
  handleCommand,
  buildAuthorizedChecker,
  buildMenuKeyboard,
  BTN_START,
  BTN_STOP,
  BTN_CHECK_PROFILE,
} from "./commands.mjs";

const REQUIRED = ["TURSO_DATABASE_URL"];

function fail(envName) {
  console.log(JSON.stringify({ level: "error", msg: `missing env ${envName}` }));
  process.exit(1);
}

for (const name of REQUIRED) {
  if (!process.env[name]) fail(name);
}

const log = (obj) => console.log(JSON.stringify({ ts: new Date().toISOString(), ...obj }));
const healthPort = Number(process.env.HEALTH_PORT || 8788);
const apiKey = process.env.MERCARI_API_KEY || "";
const store = createStore(createTursoClient());
const settings = createSettings({ store, env: process.env, log });

let telegram = null;
let telegramLastError = null;
let isAuthorizedUser = () => false;
let pollGen = 0;

const subscribers = new Set();
const blockedSellers = new Set();
const vipSellers = new Set();

function rebuildTelegram() {
  const token = settings.get("telegram_bot_token");
  telegram = token ? createTelegram(token) : null;
}

function rebuildAuthorizedChecker() {
  isAuthorizedUser = buildAuthorizedChecker(settings.get("admin_user_ids") || "");
}

function searchMercariWithSettings(condition, opts = {}) {
  return searchMercari(condition, { ...opts, countryCode: settings.get("country_code") || undefined });
}

const { alert, alertError, sendToRecipients } = createAlertDispatcher({
  store,
  settings,
  getTelegram: () => telegram,
  subscribers,
  blockedSellers,
  vipSellers,
  fetchItemDetail,
  log,
});

const { handleVipGroupMessage, handleCallback, handleAdminSellerCommands } = createTelegramHandlers({
  store,
  settings,
  getTelegram: () => telegram,
  isAuthorizedUser: (uid) => isAuthorizedUser(uid),
  subscribers,
  blockedSellers,
  vipSellers,
  fetchItemStatus: (itemId) => fetchItemStatus(itemId, { countryCode: settings.get("country_code") || undefined }),
  log,
});

const isInQuietHours = createQuietHoursChecker(settings.get);
const isWatcherPaused = () => settings.get("watcher_paused") === "1";
const sellerSpamTracker = createSellerSpamTracker();

function getWatchPollRange(watchId) {
  const raw = settings.get(`watch_filter:${watchId}`);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    const min = Number(parsed?.pollMinSec);
    const max = Number(parsed?.pollMaxSec);
    if (min >= 1 && max >= min) return { pollMinSec: min, pollMaxSec: max };
  } catch { }
  return null;
}

async function handlePollItems(watch, items, ts) {
  const flagged = sellerSpamTracker.recordItems(items, {
    watchName: watch.name,
    nowMs: ts,
    blockedSellers,
    vipSellers,
  });
  for (const entry of flagged) {
    const res = await store.upsertPendingBlockSeller({
      sellerId: entry.sellerId,
      itemType: entry.itemType,
      itemCount: entry.itemCount,
      sampleItems: entry.items,
      nowIso: new Date(ts).toISOString(),
    });
    if (res.queued) {
      log({
        level: "info",
        msg: "pending_block_seller_queued",
        sellerId: entry.sellerId,
        itemType: entry.itemType,
        itemCount: entry.itemCount,
      });
    }
  }
}

const poller = createPoller({
  store,
  searchMercari: searchMercariWithSettings,
  alert,
  alertError,
  log,
  getBudgetPerMinute: () => Number(settings.get("budget_per_minute")) || 120,
  getFreshWindowMin: () => Number(settings.get("fresh_window_min")) || 15,
  getTelegramLastError: () => telegramLastError,
  getPollMinSec: () => Number(settings.get("poll_min_sec")) || 5,
  getPollMaxSec: () => Number(settings.get("poll_max_sec")) || 15,
  getWatchPollRange,
  onPollItems: handlePollItems,
  isBlockedSeller: (item) => {
    const sellerId = String(item?.sellerId || item?.shopId || "").trim();
    return Boolean(sellerId && blockedSellers.has(sellerId));
  },
  isQuietHour: isInQuietHours,
  isPaused: isWatcherPaused,
});

const vipPoller = createVipPoller({
  store,
  searchMercari: searchMercariWithSettings,
  getVipSellers: () => vipSellers,
  alert,
  alertError,
  log,
  getFreshWindowMin: () => Number(settings.get("fresh_window_min")) || 15,
  isQuietHour: isInQuietHours,
  isPaused: isWatcherPaused,
});

const profileChecker = createProfileChecker({
  store,
  searchMercari: searchMercariWithSettings,
  fetchItemStatus: (itemId) => fetchItemStatus(itemId, { countryCode: settings.get("country_code") || undefined }),
  fetchItemDetail: (itemId) => fetchItemDetail(itemId, { countryCode: settings.get("country_code") || undefined }),
  sendReport: (text) => sendToRecipients(text),
  getSellerIds: () =>
    String(settings.get("profile_check_seller_ids") || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
  getTargetHour: () => Number(settings.get("profile_check_hour") ?? 9),
  getTimeZone: () => settings.get("profile_check_timezone") || "Asia/Ho_Chi_Minh",
  log,
});

async function seedEnvWatches() {
  const raw = process.env.MERCARI_WATCH_URLS || "";
  for (const url of raw.split("|").map((s) => s.trim()).filter(Boolean)) {
    try {
      const condition = parseMercariSearchUrl(url);
      if (!condition.keyword) throw new Error("URL search Mercari phải có ?keyword=...");
      const created = await store.createWatch({
        name: condition.keyword,
        url,
        paramsJson: JSON.stringify(condition),
      });
      log({ level: "info", msg: "seed_watch", url, id: created.id, created: created.created });
    } catch (err) {
      log({ level: "error", msg: "seed_watch_failed", url, err: err.message });
    }
  }
}

async function syncSellersFromStore() {
  try {
    const [blocked, vips] = await Promise.all([store.listBlockedSellers(), store.listVipSellers()]);
    blockedSellers.clear();
    for (const id of blocked) blockedSellers.add(id);
    vipSellers.clear();
    for (const id of vips) vipSellers.add(id);
  } catch (err) {
    log({ level: "warn", msg: "sellers_sync_failed", err: err.message });
  }
}

async function pollTelegramLoop(gen) {
  let offset = 0;
  for (; ;) {
    if (gen !== pollGen) return;
    if (!telegram) {
      await new Promise((r) => setTimeout(r, 5000));
      continue;
    }
    try {
      const res = await telegram.getUpdates(offset || undefined, 30);
      if (gen !== pollGen) return;
      if (!res.ok || !Array.isArray(res.result)) {
        telegramLastError = res.description || "getUpdates failed";
        log({ level: "warn", msg: "getUpdates_failed", description: res.description });
        await new Promise((r) => setTimeout(r, 5000));
        continue;
      }
      telegramLastError = null;
      for (const update of res.result) {
        offset = update.update_id + 1;
        const cb = update.callback_query;
        if (cb && cb.data && /^(?:block_seller|vip_seller|unvip_seller|report_item):/.test(cb.data)) {
          if (cb.data.startsWith("report_item:")) {
            handleCallback(cb).catch((err) => log({ level: "warn", msg: "report_callback_error", err: err.message }));
          } else {
            await handleCallback(cb);
          }
          continue;
        }
        const msg = update.message;
        if (!msg) continue;
        if (await handleVipGroupMessage(msg)) continue;
        if (!msg.text) continue;
        const userId = msg.from?.id;
        const chatId = msg.chat?.id;
        const text = msg.text.trim();
        if (text === "/start" || text === BTN_START) {
          await store.upsertSubscriber({ chatId, username: msg.from?.username, firstName: msg.from?.first_name });
          subscribers.add(String(chatId));
          const canToggleGlobal = isAuthorizedUser(userId) || String(chatId) === String(settings.get("alert_chat_id"));
          if (canToggleGlobal) {
            await store.setSetting("watcher_paused", "0", String(userId || chatId));
            await settings.refresh();
          }
          const hello = await telegram.sendMessage({
            chat_id: chatId,
            text: canToggleGlobal
              ? "🔔 Đã bật lại hệ thống quét Mercari và nhận thông báo item mới.\nBấm nút Stop bên dưới để nghỉ (ngừng gọi API)."
              : "🔔 Đã bật nhận cảnh báo item mới. Bạn sẽ nhận thông báo tự động khi có hàng mới.\nBấm nút Stop bên dưới để dừng nhận.",
            reply_markup: buildMenuKeyboard({ subscribed: true }),
          });
          if (!hello.ok) log({ level: "warn", msg: "welcome_failed", chatId, description: hello.description });
          log({ level: "info", msg: "subscriber_added", chatId, userId, resumedWatcher: canToggleGlobal });
          continue;
        }
        if (text === "/stop" || text === BTN_STOP) {
          await store.removeSubscriber(chatId);
          subscribers.delete(String(chatId));
          const canToggleGlobal = isAuthorizedUser(userId) || String(chatId) === String(settings.get("alert_chat_id"));
          if (canToggleGlobal) {
            await store.setSetting("watcher_paused", "1", String(userId || chatId));
            await settings.refresh();
          }
          await telegram.sendMessage({
            chat_id: chatId,
            text: canToggleGlobal
              ? "⏸ Đã tạm dừng hệ thống — ngừng gọi API Mercari.\nBấm nút Start bên dưới để chạy lại và nhận thông báo bình thường."
              : "🔕 Đã dừng nhận cảnh báo. Bấm nút Start bên dưới để bật lại.",
            reply_markup: buildMenuKeyboard({ subscribed: false }),
          });
          log({ level: "info", msg: "subscriber_removed", chatId, pausedWatcher: canToggleGlobal });
          continue;
        }
        if (text === BTN_CHECK_PROFILE || text === "/checkprofile") {
          if (!isAuthorizedUser(userId)) {
            await telegram.sendMessage({
              chat_id: chatId,
              text: "Chỉ admin mới có quyền check profile.",
              reply_markup: buildMenuKeyboard({ subscribed: subscribers.has(String(chatId)) }),
            });
            continue;
          }
          await telegram.sendMessage({
            chat_id: chatId,
            text: "⏳ Đang quét profile & đối chiếu kho DB...",
            reply_markup: buildMenuKeyboard({ subscribed: subscribers.has(String(chatId)) }),
          });
          profileChecker
            .runNow()
            .then(async (r) => {
              if (!r.ran) {
                const msgText =
                  r.reason === "no_sellers"
                    ? "⚠️ Chưa cấu hình Profile check Seller IDs trên /watcher.html."
                    : "⏳ Đang có lượt check profile khác chạy, vui lòng đợi.";
                await telegram.sendMessage({ chat_id: chatId, text: msgText });
              }
            })
            .catch(async (err) => {
              await telegram.sendMessage({ chat_id: chatId, text: `❌ Check profile lỗi: ${err.message}` }).catch((e) => {
                log({ level: "warn", msg: "checkprofile_error_notify_failed", err: e.message });
              });
            });
          continue;
        }
        if (!isAuthorizedUser(userId)) {
          log({ level: "info", msg: "unauthorized_command", userId, text: text.slice(0, 30) });
          const hint = await telegram.sendMessage({
            chat_id: chatId,
            text: "Lệnh này chỉ dành cho admin. Bấm nút bên dưới để bật/tắt cảnh báo item mới.",
            reply_markup: buildMenuKeyboard({ subscribed: subscribers.has(String(chatId)) }),
          });
          if (!hint.ok) log({ level: "warn", msg: "hint_failed", chatId, description: hint.description });
          continue;
        }
        if (await handleAdminSellerCommands(text, chatId, userId)) continue;
        const { reply } = await handleCommand({
          text: msg.text,
          userId,
          store,
          searchMercari: searchMercariWithSettings,
          pollerStatus: poller.getStatus(),
        });
        const sent = await telegram.sendMessage({
          chat_id: chatId,
          text: reply,
          reply_markup: buildMenuKeyboard({ subscribed: subscribers.has(String(chatId)) }),
        });
        if (!sent.ok) log({ level: "warn", msg: "reply_failed", description: sent.description });
      }
    } catch (err) {
      telegramLastError = err.message;
      log({ level: "error", msg: "telegram_loop_error", err: err.message });
      await new Promise((r) => setTimeout(r, 5000));
    }
  }
}

function startTelegramLoop() {
  pollGen += 1;
  pollTelegramLoop(pollGen);
}

/** Build the health/status JSON payload for watches and VIP sellers. */
export async function buildStatusJson(store, poller) {
  const status = poller.getStatus();
  const watches = await store.listWatches();
  return {
    alertedToday: status.alertedToday,
    vipSellersCount: vipSellers.size,
    watches: watches.map((w) => {
      const live = status.watches.find((s) => s.id === w.id) || {};
      return {
        id: w.id,
        name: w.name,
        enabled: w.enabled,
        intervalSec: w.intervalSec,
        lastRunAt: w.lastRunAt,
        lastError: w.lastError,
        pausedUntil: live.pausedUntil ?? null,
        consecutiveEmpty: live.consecutiveEmpty ?? 0,
      };
    }),
  };
}

/** Start the local HTTP server exposing /healthz and /status. */
export function startHealthServer({ buildStatus, apiKey: key = apiKey, port = healthPort, logger = log }) {
  const server = createServer(async (req, res) => {
    try {
      if (req.url === "/healthz") {
        res.writeHead(200, { "content-type": "text/plain" });
        res.end("ok");
        return;
      }
      if (req.url === "/status") {
        if (!key || req.headers["x-api-key"] !== key) {
          res.writeHead(401, { "content-type": "text/plain" });
          res.end("unauthorized");
          return;
        }
        const body = JSON.stringify(await buildStatus());
        res.writeHead(200, { "content-type": "application/json" });
        res.end(body);
        return;
      }
      res.writeHead(404);
      res.end();
    } catch (err) {
      logger({ level: "error", msg: "http_handler_error", url: req.url, err: err.message });
      if (!res.headersSent) {
        res.writeHead(500, { "content-type": "text/plain" });
      }
      res.end("internal error");
    }
  });
  server.listen(port, "127.0.0.1");
  return server;
}

async function main() {
  await store.init();
  for (const id of await store.listSubscribers()) subscribers.add(id);
  await settings.load();
  rebuildTelegram();
  rebuildAuthorizedChecker();
  settings.onChange("telegram_bot_token", () => {
    rebuildTelegram();
    startTelegramLoop();
    log({ level: "info", msg: "telegram_token_changed" });
  });
  settings.onChange("admin_user_ids", () => {
    rebuildAuthorizedChecker();
    log({ level: "info", msg: "admin_user_ids_changed" });
  });
  settings.start();
  await seedEnvWatches();
  try {
    for (const id of await store.listBlockedSellers()) blockedSellers.add(id);
    log({ level: "info", msg: "blocked_sellers_loaded", count: blockedSellers.size });
  } catch (err) {
    log({ level: "error", msg: "blocked_sellers_load_failed", err: err.message });
  }
  try {
    const vips = await store.listVipSellers();
    for (const id of vips) vipSellers.add(id);
    vipPoller.markBaselined(vips);
    log({ level: "info", msg: "vip_sellers_loaded", count: vipSellers.size });
  } catch (err) {
    log({ level: "error", msg: "vip_sellers_load_failed", err: err.message });
  }
  const alertCutoff = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
  try {
    const removed = await store.pruneAlerts(alertCutoff);
    log({ level: "info", msg: "prune_alerts", removed, cutoff: alertCutoff });
  } catch (err) {
    log({ level: "error", msg: "prune_error", err: err.message });
  }
  startHealthServer({ buildStatus: () => buildStatusJson(store, poller) });
  startTelegramLoop();
  poller.loop();
  vipPoller.loop();
  profileChecker.loop();
  startTestFilterLoop({
    store,
    settings,
    blockedSellers,
    vipSellers,
    fetchItemStatus,
    searchMercari: searchMercariWithSettings,
    runProfileCheck: () => profileChecker.runNow(),
    log,
  });
  const sellerSyncTimer = setInterval(syncSellersFromStore, 60000);
  if (typeof sellerSyncTimer.unref === "function") sellerSyncTimer.unref();
  pruneLoop();
  log({ level: "info", msg: "started", healthPort });
}

/** Periodically prune old seen items and alerts from the store. */
export async function pruneLoop({ store: watchStore = store, logger = log, intervalMs = 24 * 60 * 60 * 1000 } = {}) {
  for (; ;) {
    try {
      const cutoff = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
      const removed = await watchStore.pruneSeen(cutoff);
      logger({ level: "info", msg: "prune_seen", removed, cutoff });
    } catch (err) {
      logger({ level: "error", msg: "prune_error", err: err.message });
    }
    try {
      const alertCutoff = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
      const removedAlerts = await watchStore.pruneAlerts(alertCutoff);
      logger({ level: "info", msg: "prune_alerts", removed: removedAlerts, cutoff: alertCutoff });
    } catch (err) {
      logger({ level: "error", msg: "prune_error", err: err.message });
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
}

const isEntry = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isEntry) {
  main();
}
