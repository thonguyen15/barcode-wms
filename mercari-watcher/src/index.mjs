import { createServer } from "node:http";
import { pathToFileURL } from "node:url";
import { createTursoClient, createStore } from "./store.mjs";
import { searchMercari, parseMercariSearchUrl, fetchItemDetail } from "./mercari.mjs";
import { createPoller } from "./poller.mjs";
import { createVipPoller } from "./vip_poller.mjs";
import { createAlertDispatcher } from "./alert_dispatch.mjs";
import { createQuietHoursChecker, createSettings } from "./settings.mjs";
import { createTelegram } from "./telegram.mjs";
import {
  handleCommand,
  buildAuthorizedChecker,
  escapeHtml,
  buildMenuKeyboard,
  BTN_START,
  BTN_STOP,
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

const { alert, alertError } = createAlertDispatcher({
  store,
  settings,
  getTelegram: () => telegram,
  subscribers,
  blockedSellers,
  vipSellers,
  fetchItemDetail,
  log,
});

const isInQuietHours = createQuietHoursChecker(settings.get);

const poller = createPoller({
  store,
  searchMercari: searchMercariWithSettings,
  alert,
  alertError,
  log,
  getBudgetPerMinute: () => Number(settings.get("budget_per_minute")) || 36,
  getFreshWindowMin: () => Number(settings.get("fresh_window_min")) || 15,
  getTelegramLastError: () => telegramLastError,
  getPollMinSec: () => Number(settings.get("poll_min_sec")) || 5,
  getPollMaxSec: () => Number(settings.get("poll_max_sec")) || 15,
  isQuietHour: isInQuietHours,
});

const vipPoller = createVipPoller({
  store,
  searchMercari: searchMercariWithSettings,
  getVipSellers: () => vipSellers,
  alert,
  log,
  getFreshWindowMin: () => Number(settings.get("fresh_window_min")) || 15,
  isQuietHour: isInQuietHours,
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

async function handleSellerCallback(cb) {
  const cbUserId = cb.from?.id;
  const cbChatId = cb.message?.chat?.id;
  if (!isAuthorizedUser(cbUserId)) {
    await telegram.answerCallbackQuery({
      callback_query_id: cb.id,
      text: "Chỉ admin mới có quyền thực hiện thao tác này.",
      show_alert: true,
    });
    return;
  }
  const parts = cb.data.split(":");
  const action = parts[0];
  const sellerId = parts[1];
  const itemId = parts[2] || "";
  if (!sellerId) return;

  if (action === "block_seller") {
    await store.blockSeller({ sellerId, itemId, blockedBy: cbUserId });
    blockedSellers.add(sellerId);
    if (vipSellers.has(sellerId)) {
      await store.removeVipSeller(sellerId);
      vipSellers.delete(sellerId);
    }
    await telegram.answerCallbackQuery({ callback_query_id: cb.id, text: `🚫 Đã block người bán ${sellerId}` });
    if (cbChatId) {
      await telegram.sendMessage({
        chat_id: cbChatId,
        text: `🚫 Đã block người bán <code>${escapeHtml(sellerId)}</code> (từ item ${escapeHtml(itemId)}).\nGửi <code>/unblock ${escapeHtml(sellerId)}</code> để bỏ chặn.`,
        parse_mode: "HTML",
        reply_markup: buildMenuKeyboard({ subscribed: subscribers.has(String(cbChatId)) }),
      });
    }
    log({ level: "info", msg: "seller_blocked", sellerId, itemId, by: cbUserId });
    return;
  }

  if (action === "vip_seller") {
    await store.addVipSeller({ sellerId, itemId, addedBy: cbUserId });
    vipSellers.add(sellerId);
    if (blockedSellers.has(sellerId)) {
      await store.unblockSeller(sellerId);
      blockedSellers.delete(sellerId);
    }
    await telegram.answerCallbackQuery({ callback_query_id: cb.id, text: `⭐ Đã lưu Seller ${sellerId}` });
    if (cbChatId) {
      await telegram.sendMessage({
        chat_id: cbChatId,
        text: `⭐ Đã thêm Seller ruột <code>${escapeHtml(sellerId)}</code> (quét gộp 15s/lần).\nGửi <code>/unvip ${escapeHtml(sellerId)}</code> để bỏ lưu.`,
        parse_mode: "HTML",
        reply_markup: buildMenuKeyboard({ subscribed: subscribers.has(String(cbChatId)) }),
      });
    }
    log({ level: "info", msg: "vip_seller_added", sellerId, itemId, by: cbUserId });
    return;
  }

  if (action === "unvip_seller") {
    await store.removeVipSeller(sellerId);
    vipSellers.delete(sellerId);
    await telegram.answerCallbackQuery({ callback_query_id: cb.id, text: `Đã bỏ lưu Seller ${sellerId}` });
    if (cbChatId) {
      await telegram.sendMessage({
        chat_id: cbChatId,
        text: `✅ Đã bỏ lưu Seller <code>${escapeHtml(sellerId)}</code>.`,
        parse_mode: "HTML",
        reply_markup: buildMenuKeyboard({ subscribed: subscribers.has(String(cbChatId)) }),
      });
    }
    log({ level: "info", msg: "vip_seller_removed", sellerId, by: cbUserId });
  }
}

async function handleAdminSellerCommands(text, chatId, userId) {
  const send = (replyText) =>
    telegram.sendMessage({
      chat_id: chatId,
      text: replyText,
      reply_markup: buildMenuKeyboard({ subscribed: subscribers.has(String(chatId)) }),
    });
  if (text === "/blocked") {
    const list = [...blockedSellers];
    await send(list.length ? `🚫 Danh sách seller đang block (${list.length}):\n${list.join("\n")}` : "Chưa block người bán nào.");
    return true;
  }
  if (text.startsWith("/unblock ")) {
    const sellerId = text.slice("/unblock ".length).trim();
    const ok = sellerId ? await store.unblockSeller(sellerId) : false;
    if (ok) blockedSellers.delete(sellerId);
    await send(ok ? `✅ Đã bỏ block người bán ${sellerId}.` : `Không tìm thấy người bán ${sellerId} trong danh sách block.`);
    return true;
  }
  if (text === "/vips") {
    const list = [...vipSellers];
    await send(list.length ? `⭐ Danh sách Seller ruột (${list.length}):\n${list.join("\n")}` : "Chưa lưu Seller ruột nào.");
    return true;
  }
  if (text.startsWith("/vip ")) {
    const sellerId = text.slice("/vip ".length).trim();
    if (!sellerId) return false;
    await store.addVipSeller({ sellerId, addedBy: userId });
    vipSellers.add(sellerId);
    blockedSellers.delete(sellerId);
    await send(`⭐ Đã thêm Seller ruột ${sellerId} (quét gộp 15s/lần).`);
    return true;
  }
  if (text.startsWith("/unvip ")) {
    const sellerId = text.slice("/unvip ".length).trim();
    const ok = sellerId ? await store.removeVipSeller(sellerId) : false;
    if (ok) vipSellers.delete(sellerId);
    await send(ok ? `✅ Đã bỏ lưu Seller ruột ${sellerId}.` : `Không tìm thấy ${sellerId} trong danh sách Seller ruột.`);
    return true;
  }
  return false;
}

async function pollTelegramLoop(gen) {
  let offset = 0;
  for (;;) {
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
        if (cb && cb.data && /^(?:block_seller|vip_seller|unvip_seller):/.test(cb.data)) {
          await handleSellerCallback(cb);
          continue;
        }
        const msg = update.message;
        if (!msg || !msg.text) continue;
        const userId = msg.from?.id;
        const chatId = msg.chat?.id;
        const text = msg.text.trim();
        if (text === "/start" || text === BTN_START) {
          await store.upsertSubscriber({ chatId, username: msg.from?.username, firstName: msg.from?.first_name });
          subscribers.add(String(chatId));
          const hello = await telegram.sendMessage({
            chat_id: chatId,
            text: "🔔 Đã bật nhận cảnh báo item mới. Bạn sẽ nhận thông báo tự động khi có hàng mới.\nBấm nút Stop bên dưới để dừng nhận.",
            reply_markup: buildMenuKeyboard({ subscribed: true }),
          });
          if (!hello.ok) log({ level: "warn", msg: "welcome_failed", chatId, description: hello.description });
          log({ level: "info", msg: "subscriber_added", chatId, userId });
          continue;
        }
        if (text === "/stop" || text === BTN_STOP) {
          await store.removeSubscriber(chatId);
          subscribers.delete(String(chatId));
          await telegram.sendMessage({
            chat_id: chatId,
            text: "🔕 Đã dừng nhận cảnh báo. Bấm nút Start bên dưới để bật lại.",
            reply_markup: buildMenuKeyboard({ subscribed: false }),
          });
          log({ level: "info", msg: "subscriber_removed", chatId });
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
  pruneLoop();
  log({ level: "info", msg: "started", healthPort });
}

/** Periodically prune old seen items and alerts from the store. */
export async function pruneLoop({ store: watchStore = store, logger = log, intervalMs = 24 * 60 * 60 * 1000 } = {}) {
  for (;;) {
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
