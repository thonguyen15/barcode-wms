import { createServer } from "node:http";
import { createTursoClient, createStore } from "./store.mjs";
import { searchMercari, parseMercariSearchUrl, fetchItemDetail } from "./mercari.mjs";
import { matchesDescriptionFilter } from "./description_filter.mjs";
import { createPoller } from "./poller.mjs";
import { createQuietHoursChecker, createSettings } from "./settings.mjs";
import { createTelegram, sendAlertMessage } from "./telegram.mjs";
import {
  handleCommand,
  buildAuthorizedChecker,
  formatAlert,
  itemDeepLink,
  blockSellerKeyboard,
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

const subscribers = new Set();
const blockedSellers = new Set();

function alertRecipients() {
  const ids = new Set(subscribers);
  const primary = settings.get("alert_chat_id");
  if (primary) ids.add(primary);
  return [...ids];
}

const WATCH_FILTER_TTL_MS = 10000;
let watchFilterCache = new Map();
let watchFilterLoadedAt = 0;

function splitCsvKeywords(raw) {
  return String(raw || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

async function getWatchFilter(watchId) {
  const nowMs = Date.now();
  if (nowMs - watchFilterLoadedAt > WATCH_FILTER_TTL_MS) {
    try {
      const all = await store.getAllSettings();
      const next = new Map();
      for (const [k, v] of Object.entries(all)) {
        if (!k.startsWith("watch_filter:")) continue;
        try {
          const parsed = JSON.parse(v);
          next.set(k.slice("watch_filter:".length), {
            includeKeywords: splitCsvKeywords(parsed.include),
            excludeKeywords: splitCsvKeywords(parsed.exclude),
          });
        } catch {}
      }
      watchFilterCache = next;
      watchFilterLoadedAt = nowMs;
    } catch {}
  }
  return watchFilterCache.get(String(watchId)) || { includeKeywords: [], excludeKeywords: [] };
}

async function enrichAndFilterItem(item, { watchId, includeKeywords, excludeKeywords, aliasesText, defectsText, countryCode, needDetail }) {
  const sellerId = String(item?.sellerId || "").trim();
  if (sellerId && blockedSellers.has(sellerId)) {
    log({ level: "info", msg: "alert_blocked_seller", watchId, itemId: item.id, sellerId });
    return null;
  }
  if (excludeKeywords.length > 0) {
    const titleCheck = matchesDescriptionFilter({
      name: item.name,
      description: "",
      excludeKeywords,
      aliasesText,
      defectsText,
    });
    if (!titleCheck.matched) {
      log({ level: "info", msg: "alert_filtered_out", watchId, itemId: item.id, reason: titleCheck.reason });
      return null;
    }
  }
  let description = item.description || "";
  let attributes = Array.isArray(item.attributes) ? item.attributes : [];
  if (!description && item.id && needDetail) {
    try {
      const detail = await fetchItemDetail(item.id, { countryCode });
      description = detail.description;
      attributes = detail.attributes;
    } catch (err) {
      log({ level: "warn", msg: "fetch_detail_failed", itemId: item.id, err: err.message });
    }
  }
  const attrText = attributes.map((a) => `${a.name}: ${a.value}`).join("\n");
  if (includeKeywords.length > 0 || excludeKeywords.length > 0) {
    const check = matchesDescriptionFilter({
      name: item.name,
      description: `${description}\n${attrText}`,
      includeKeywords,
      excludeKeywords,
      aliasesText,
      defectsText,
    });
    if (!check.matched) {
      log({ level: "info", msg: "alert_filtered_out", watchId, itemId: item.id, reason: check.reason });
      return null;
    }
  }
  return description || attributes.length ? { ...item, description, attributes } : item;
}

async function alert(watch, items) {
  const { includeKeywords, excludeKeywords } = await getWatchFilter(watch.id);
  const aliasesText = settings.get("normalize_aliases") ?? undefined;
  const defectsText = settings.get("defect_keywords") ?? undefined;
  const countryCode = settings.get("country_code") || undefined;
  const hasFilter = includeKeywords.length > 0 || excludeKeywords.length > 0;
  const needDetail = items.length === 1 || hasFilter;

  const results = await Promise.all(
    items.map((item) =>
      enrichAndFilterItem(item, {
        watchId: watch.id,
        includeKeywords,
        excludeKeywords,
        aliasesText,
        defectsText,
        countryCode,
        needDetail,
      }),
    ),
  );
  const enrichedItems = results.filter(Boolean);

  if (!enrichedItems.length) {
    return { ok: true, mode: "filtered" };
  }

  let payload;
  if (enrichedItems.length > 1) {
    const lines = enrichedItems.map(
      (it) => `${escapeHtml(it.name)} — ¥${Number(it.price)} ${itemDeepLink(it.id)}`,
    );
    payload = { text: `🔔 ${escapeHtml(watch.name)}: ${enrichedItems.length} item mới\n${lines.join("\n")}` };
  } else {
    const item = enrichedItems[0];
    payload = {
      text: formatAlert(item, watch.name, { defectsText }),
      keyboard: blockSellerKeyboard(item),
      photoUrl: Array.isArray(item.thumbnails) && item.thumbnails.length ? item.thumbnails[0] : undefined,
    };
  }
  const recipients = alertRecipients();
  if (!recipients.length) return { ok: false, mode: "failed", description: "no recipients" };
  const primaryId = String(settings.get("alert_chat_id"));
  let primaryRes = { ok: false, mode: "failed", description: "no recipients" };
  let firstOk = null;
  const sendResults = await Promise.all(
    recipients.map(async (chatId) => ({ chatId, res: await sendAlertMessage(telegram, { ...payload, chatId }) })),
  );
  for (const { chatId, res } of sendResults) {
    if (!res.ok) {
      log({ level: "warn", msg: "alert_send_rejected", watchId: watch.id, chatId, mode: res.mode, description: res.description });
    } else if (!firstOk) {
      firstOk = res;
    }
    if (String(chatId) === primaryId) primaryRes = res;
  }
  return firstOk || primaryRes;
}

async function alertError(watch, err) {
  const res = await sendAlertMessage(telegram, {
    chatId: settings.get("alert_chat_id"),
    text: `⚠️ Watch "${watch.name}" lỗi: ${String(err.message).slice(0, 200)}`,
    plain: true,
  });
  if (!res.ok) {
    log({ level: "warn", msg: "alert_error_rejected", watchId: watch.id, mode: res.mode, description: res.description });
  }
}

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
        if (cb && cb.data && cb.data.startsWith("block_seller:")) {
          const cbUserId = cb.from?.id;
          const cbChatId = cb.message?.chat?.id;
          if (!isAuthorizedUser(cbUserId)) {
            await telegram.answerCallbackQuery({
              callback_query_id: cb.id,
              text: "Chỉ admin mới có quyền block người bán.",
              show_alert: true,
            });
            continue;
          }
          const [, sellerId, itemId] = cb.data.split(":");
          if (sellerId) {
            await store.blockSeller({ sellerId, itemId, blockedBy: cbUserId });
            blockedSellers.add(sellerId);
            await telegram.answerCallbackQuery({
              callback_query_id: cb.id,
              text: `🚫 Đã block người bán ${sellerId}`,
            });
            if (cbChatId) {
              await telegram.sendMessage({
                chat_id: cbChatId,
                text: `🚫 Đã block người bán <code>${escapeHtml(sellerId)}</code> (từ item ${escapeHtml(itemId || "")}).\nGửi <code>/unblock ${escapeHtml(sellerId)}</code> để bỏ chặn.`,
                parse_mode: "HTML",
                reply_markup: buildMenuKeyboard({ subscribed: subscribers.has(String(cbChatId)) }),
              });
            }
            log({ level: "info", msg: "seller_blocked", sellerId, itemId, by: cbUserId });
          }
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
        if (text === "/blocked") {
          const list = [...blockedSellers];
          await telegram.sendMessage({
            chat_id: chatId,
            text: list.length ? `🚫 Danh sách seller đang block (${list.length}):\n${list.join("\n")}` : "Chưa block người bán nào.",
            reply_markup: buildMenuKeyboard({ subscribed: subscribers.has(String(chatId)) }),
          });
          continue;
        }
        if (text.startsWith("/unblock ")) {
          const sellerId = text.slice("/unblock ".length).trim();
          const ok = sellerId ? await store.unblockSeller(sellerId) : false;
          if (ok) blockedSellers.delete(sellerId);
          await telegram.sendMessage({
            chat_id: chatId,
            text: ok ? `✅ Đã bỏ block người bán ${sellerId}.` : `Không tìm thấy người bán ${sellerId} trong danh sách block.`,
            reply_markup: buildMenuKeyboard({ subscribed: subscribers.has(String(chatId)) }),
          });
          continue;
        }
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

export async function buildStatusJson(store, poller) {
  const status = poller.getStatus();
  const watches = await store.listWatches();
  return {
    alertedToday: status.alertedToday,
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
    const blocked = await store.listBlockedSellers();
    for (const id of blocked) blockedSellers.add(id);
    log({ level: "info", msg: "blocked_sellers_loaded", count: blockedSellers.size });
  } catch (err) {
    log({ level: "error", msg: "blocked_sellers_load_failed", err: err.message });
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
  pruneLoop();
  log({ level: "info", msg: "started", healthPort });
}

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

import { pathToFileURL } from "node:url";

const isEntry = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isEntry) {
  main();
}

