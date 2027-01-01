import { matchesDescriptionFilter, parseMinBattery, shortenTitle } from "./description_filter.mjs";
import { summarizeDescription as defaultSummarizeDescription } from "./groq_summarizer.mjs";
import {
  detectProductInfoConflict,
  evaluateMaxPriceTable,
  evaluateMaxPriceTableEarly,
  parseMaxPriceTable,
} from "./max_price_table.mjs";
import { prefetchPhoto as defaultPrefetchPhoto, sendAlertMessage, updateAlertMessage } from "./telegram.mjs";
import { formatAlert, itemDeepLink, blockSellerKeyboard, escapeHtml } from "./commands.mjs";

const WATCH_FILTER_TTL_MS = 10000;

function splitCsvKeywords(raw) {
  return String(raw || "")
    .split(/[\r\n,]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Create the item enrichment, filtering, and Telegram alert dispatcher. */
export function createAlertDispatcher({
  store,
  settings,
  getTelegram,
  subscribers,
  blockedSellers,
  vipSellers,
  fetchItemDetail,
  summarizeDescription = defaultSummarizeDescription,
  prefetchPhoto = defaultPrefetchPhoto,
  log = () => {},
}) {
  let watchFilterCache = new Map();
  let watchFilterLoadedAt = 0;

  function alertRecipients() {
    const ids = new Set(subscribers);
    const primary = settings.get("alert_chat_id");
    if (primary) ids.add(primary);
    return [...ids];
  }

  async function getWatchFilter(watchId) {
    if (!watchId) return { includeKeywords: [], excludeKeywords: [] };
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

  async function enrichAndFilterItem(
    item,
    {
      watchId,
      includeKeywords,
      excludeKeywords,
      minBattery,
      applyPriceTable,
      maxPriceTableRaw,
      aliasesText,
      defectsText,
      titleAbbreviations,
      countryCode,
      needDetail,
      prefetchThumbnail = false,
    },
  ) {
    const sellerId = String(item?.sellerId || item?.shopId || "").trim();
    if (sellerId && blockedSellers.has(sellerId)) {
      log({ level: "info", msg: "alert_blocked_seller", watchId, itemId: item.id, sellerId });
      return { filtered: true, reason: "blocked_seller" };
    }
    if (excludeKeywords.length > 0 || minBattery > 0) {
      const titleCheck = matchesDescriptionFilter({
        name: item.name,
        description: "",
        excludeKeywords,
        minBattery,
        aliasesText,
        defectsText,
      });
      if (!titleCheck.matched) {
        log({ level: "info", msg: "alert_filtered_out", watchId, itemId: item.id, reason: titleCheck.reason });
        return { filtered: true, reason: titleCheck.reason };
      }
    }
    let description = item.description || "";
    let attributes = Array.isArray(item.attributes) ? item.attributes : [];
    if (!description && applyPriceTable && maxPriceTableRaw) {
      const earlyPriceCheck = evaluateMaxPriceTableEarly({
        name: item.name,
        price: item.price,
        tableRaw: maxPriceTableRaw,
        aliasesText,
        titleAbbreviations,
      });
      if (!earlyPriceCheck.matched) {
        log({ level: "info", msg: "alert_filtered_out", watchId, itemId: item.id, reason: earlyPriceCheck.reason, early: true });
        return { filtered: true, reason: earlyPriceCheck.reason };
      }
    }
    const thumbUrl = Array.isArray(item.thumbnails) && item.thumbnails.length ? item.thumbnails[0] : "";
    const photoPromise =
      prefetchThumbnail && thumbUrl
        ? Promise.resolve(prefetchPhoto(thumbUrl)).catch(() => null)
        : Promise.resolve(null);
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
    const fullDesc = `${description}\n${attrText}`;
    const conflict = detectProductInfoConflict({
      name: item.name,
      description: fullDesc,
      tableRaw: maxPriceTableRaw,
      aliasesText,
      titleAbbreviations,
    });
    const batteryConflict = Boolean(conflict && conflict.reason.startsWith("conflict:battery:"));
    if (minBattery > 0 && !batteryConflict) {
      const batCheck = matchesDescriptionFilter({
        name: item.name,
        description: fullDesc,
        minBattery,
        aliasesText,
        defectsText,
        titleAbbreviations,
      });
      if (!batCheck.matched) {
        log({ level: "info", msg: "alert_filtered_out", watchId, itemId: item.id, reason: batCheck.reason });
        return { filtered: true, reason: batCheck.reason };
      }
    }
    if (excludeKeywords.length > 0) {
      const exclCheck = matchesDescriptionFilter({
        name: item.name,
        description: fullDesc,
        excludeKeywords,
        aliasesText,
        defectsText,
        titleAbbreviations,
      });
      if (!exclCheck.matched) {
        log({ level: "info", msg: "alert_filtered_out", watchId, itemId: item.id, reason: exclCheck.reason });
        return { filtered: true, reason: exclCheck.reason };
      }
    }
    if (conflict) {
      log({ level: "info", msg: "alert_conflict_bypass", watchId, itemId: item.id, reason: conflict.reason });
    } else {
      if (includeKeywords.length > 0) {
        const check = matchesDescriptionFilter({
          name: item.name,
          description: fullDesc,
          price: item.price,
          includeKeywords,
          aliasesText,
          defectsText,
          titleAbbreviations,
        });
        if (!check.matched) {
          log({ level: "info", msg: "alert_filtered_out", watchId, itemId: item.id, reason: check.reason });
          return { filtered: true, reason: check.reason };
        }
      }
      if (applyPriceTable && maxPriceTableRaw) {
        const tableCheck = evaluateMaxPriceTable({
          name: item.name,
          description: fullDesc,
          price: item.price,
          tableRaw: maxPriceTableRaw,
          aliasesText,
          titleAbbreviations,
        });
        if (!tableCheck.matched) {
          log({ level: "info", msg: "alert_filtered_out", watchId, itemId: item.id, reason: tableCheck.reason });
          return { filtered: true, reason: tableCheck.reason };
        }
      }
    }
    const isVip = Boolean(item.isVip || (sellerId && vipSellers.has(sellerId)));
    const photoBuffer = await photoPromise;
    return { filtered: false, item: { ...item, description, attributes, isVip, photoBuffer } };
  }

  async function alert(watch, items) {
    const { includeKeywords, excludeKeywords: watchExcludeKeywords } = watch.isVipWatch
      ? { includeKeywords: [], excludeKeywords: [] }
      : await getWatchFilter(watch.id);
    const globalExcludeKeywords = splitCsvKeywords(settings.get("global_exclude_keywords") || "");
    const excludeKeywords = [...new Set([...watchExcludeKeywords, ...globalExcludeKeywords])];
    const titleAbbreviations = settings.get("title_abbreviations") ?? undefined;
    const aliasesText = titleAbbreviations ?? settings.get("normalize_aliases") ?? undefined;
    const defectsText = settings.get("defect_keywords") ?? undefined;
    const maxPriceTableRaw = settings.get("max_price_table") || "";
    const parsedTable = maxPriceTableRaw ? parseMaxPriceTable(maxPriceTableRaw) : null;
    const applyPriceTable = !watch.isVipWatch && Boolean(parsedTable && parsedTable.rows.some((r) => r.maxPrice > 0));
    const minBattery = parseMinBattery(settings.get("min_battery_percent"));
    const countryCode = settings.get("country_code") || undefined;
    const hasFilter = includeKeywords.length > 0 || excludeKeywords.length > 0 || applyPriceTable || minBattery > 0;
    const needDetail = items.length === 1 || hasFilter;

    const results = await Promise.all(
      items.map((item) =>
        enrichAndFilterItem(item, {
          watchId: watch.id,
          includeKeywords,
          excludeKeywords,
          minBattery,
          applyPriceTable,
          maxPriceTableRaw: parsedTable || maxPriceTableRaw,
          aliasesText,
          defectsText,
          titleAbbreviations,
          countryCode,
          needDetail,
          prefetchThumbnail: items.length === 1,
        }),
      ),
    );
    const itemResults = results.map((r, idx) => ({
      id: items[idx]?.id,
      filtered: Boolean(r?.filtered),
      reason: r?.reason || "",
    }));
    const enrichedItems = results.filter((r) => r && !r.filtered).map((r) => r.item);
    if (!enrichedItems.length) {
      const reason = results.find((r) => r && r.filtered && r.reason)?.reason || "";
      return { ok: true, mode: "filtered", reason, itemResults };
    }

    let payload;
    let singleItem = null;
    if (enrichedItems.length > 1) {
      const prefix = watch.isVipWatch ? "⭐VIP " : "🔔 ";
      const lines = enrichedItems.map(
        (it) =>
          `${it.isVip ? "⭐ " : ""}${escapeHtml(shortenTitle(it.name, titleAbbreviations))} — ¥${Number(it.price)} ${itemDeepLink(it.id)}`,
      );
      payload = { text: `${prefix}${escapeHtml(watch.name)}: ${enrichedItems.length} item mới\n${lines.join("\n")}` };
    } else {
      singleItem = enrichedItems[0];
      payload = {
        text: formatAlert(singleItem, watch.name, { defectsText, isVip: singleItem.isVip, titleAbbreviations }),
        keyboard: blockSellerKeyboard(singleItem, { isVip: singleItem.isVip }),
        photoUrl: Array.isArray(singleItem.thumbnails) && singleItem.thumbnails.length ? singleItem.thumbnails[0] : undefined,
        photoBuffer: singleItem.photoBuffer || undefined,
      };
    }
    const recipients = alertRecipients();
    if (!recipients.length) return { ok: false, mode: "failed", description: "no recipients" };
    const telegram = getTelegram();
    if (!telegram) return { ok: false, mode: "failed", description: "telegram_bot_token is not set" };
    const primaryId = String(settings.get("alert_chat_id"));
    let primaryRes = { ok: false, mode: "failed", description: "no recipients" };
    let firstOk = null;
    const sendResults = await Promise.all(
      recipients.map(async (chatId) => ({ chatId, res: await sendAlertMessage(telegram, { ...payload, chatId }) })),
    );
    const editableTargets = [];
    for (const { chatId, res } of sendResults) {
      if (!res.ok) {
        log({ level: "warn", msg: "alert_send_rejected", watchId: watch.id, chatId, mode: res.mode, description: res.description });
      } else {
        if (!firstOk) firstOk = res;
        if (res.messageId) editableTargets.push({ chatId, messageId: res.messageId, mode: res.mode });
      }
      if (String(chatId) === primaryId) primaryRes = res;
    }

    const groqApiKey = settings.get("groq_api_key") || "";
    const geminiApiKey = process.env.GEMINI_API_KEY || "";
    if (singleItem && (groqApiKey || geminiApiKey) && singleItem.description && editableTargets.length) {
      summarizeDescription({
        apiKey: groqApiKey,
        geminiApiKey,
        name: singleItem.name,
        description: singleItem.description,
        attributes: singleItem.attributes,
      })
        .then(async (summary) => {
          if (!summary) return;
          const updatedText = formatAlert(singleItem, watch.name, {
            defectsText,
            isVip: singleItem.isVip,
            titleAbbreviations,
            summary,
          });
          await Promise.all(
            editableTargets.map((t) =>
              updateAlertMessage(telegram, {
                chatId: t.chatId,
                messageId: t.messageId,
                mode: t.mode,
                text: updatedText,
                keyboard: payload.keyboard,
              }).catch((err) => log({ level: "warn", msg: "groq_edit_failed", err: err.message })),
            ),
          );
        })
        .catch((err) => log({ level: "warn", msg: "groq_bg_failed", err: err.message }));
    }

    const finalRes = firstOk || primaryRes;
    return { ...finalRes, itemResults };
  }

  async function alertError(watch, err) {
    const telegram = getTelegram();
    if (!telegram) return;
    const res = await sendAlertMessage(telegram, {
      chatId: settings.get("alert_chat_id"),
      text: `⚠️ Watch "${watch.name}" lỗi: ${String(err.message).slice(0, 200)}`,
      plain: true,
    });
    if (!res.ok) {
      log({ level: "warn", msg: "alert_error_rejected", watchId: watch.id, mode: res.mode, description: res.description });
    }
  }

  async function sendToRecipients(text) {
    const telegram = getTelegram();
    if (!telegram) return { ok: false, mode: "failed", description: "telegram_bot_token is not set" };
    const recipients = alertRecipients();
    if (!telegram || !recipients.length) return { ok: false };
    const results = await Promise.all(
      recipients.map((chatId) => sendAlertMessage(telegram, { chatId, text })),
    );
    return results.find((r) => r.ok) || { ok: false };
  }

  return { alert, alertError, sendToRecipients };
}
