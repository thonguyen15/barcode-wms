import { escapeHtml, buildMenuKeyboard, extractSellerIdsFromText } from "./commands.mjs";
import { suggestExcludeKeywords as defaultSuggestExcludeKeywords } from "./groq_summarizer.mjs";

function parseListSetting(raw) {
  return String(raw || "")
    .split(/[\r\n,]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Create handlers for Telegram inline callbacks, VIP group links, and admin seller commands. */
export function createTelegramHandlers({
  store,
  settings,
  getTelegram,
  isAuthorizedUser,
  subscribers,
  blockedSellers,
  vipSellers,
  fetchItemStatus = null,
  suggestExcludeKeywords = defaultSuggestExcludeKeywords,
  log = () => {},
}) {
  async function handleVipGroupMessage(msg) {
    const vipGroupId = String(settings.get("vip_group_chat_id") || "").trim();
    if (!vipGroupId || String(msg.chat?.id) !== vipGroupId) return false;
    const ids = extractSellerIdsFromText(msg.text || msg.caption || "");
    if (!ids.length) return true;
    const added = [];
    for (const sellerId of ids) {
      await store.addVipSeller({ sellerId, addedBy: msg.from?.id || null });
      vipSellers.add(sellerId);
      if (blockedSellers.has(sellerId)) {
        await store.unblockSeller(sellerId);
        blockedSellers.delete(sellerId);
      }
      added.push(sellerId);
    }
    const telegram = getTelegram();
    if (telegram) {
      await telegram.sendMessage({
        chat_id: msg.chat.id,
        text: `⭐ Đã lưu Seller VIP: ${added.map((id) => `<code>${escapeHtml(id)}</code>`).join(", ")} (quét gộp 15s/lần).`,
        parse_mode: "HTML",
      });
    }
    log({ level: "info", msg: "vip_group_added", sellers: added, by: msg.from?.id });
    return true;
  }

  async function handleCallback(cb) {
    const telegram = getTelegram();
    if (!telegram) return;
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
    const parts = String(cb.data || "").split(":");
    const action = parts[0];
    if (action === "report_item") {
      const targetItemId = parts[1] || "";
      if (!targetItemId) return;
      await telegram.answerCallbackQuery({ callback_query_id: cb.id, text: "🚩 Đang dùng AI phân tích từ khóa..." });
      let itemName = "";
      let description = "";
      let attributes = [];
      if (typeof fetchItemStatus === "function") {
        try {
          const st = await fetchItemStatus(targetItemId);
          if (st?.ok) {
            itemName = st.name || "";
            description = st.description || "";
            attributes = st.attributes || [];
          }
        } catch (err) {
          log({ level: "warn", msg: "report_fetch_failed", itemId: targetItemId, err: err.message });
        }
      }
      if (!itemName && cb.message) {
        itemName = String(cb.message.caption || cb.message.text || "").split("\n")[0].slice(0, 120);
        description = String(cb.message.caption || cb.message.text || "");
      }
      const allSettings = await store.getAllSettings().catch(() => ({}));
      const existingGlobal = parseListSetting(allSettings.global_exclude_keywords || settings.get("global_exclude_keywords") || "");
      let pending = [];
      try {
        const parsed = JSON.parse(allSettings.reported_keyword_suggestions || "[]");
        if (Array.isArray(parsed)) pending = parsed;
      } catch {}
      const existingKeys = [
        ...existingGlobal,
        ...pending.map((p) => p?.keyword).filter(Boolean),
      ];
      const suggested = await suggestExcludeKeywords({
        apiKey: settings.get("groq_api_key") || "",
        geminiApiKey: process.env.GEMINI_API_KEY || "",
        name: itemName,
        description,
        attributes,
        existingKeywords: existingKeys,
      });
      const nowIso = new Date().toISOString();
      const addedEntries = suggested.map((s, idx) => ({
        id: `rep-${Date.now()}-${idx}`,
        keyword: s.keyword,
        reason: s.reason,
        itemId: targetItemId,
        itemName: itemName.slice(0, 120),
        reportedAt: nowIso,
      }));
      if (addedEntries.length) {
        const nextPending = [...addedEntries, ...pending].slice(0, 100);
        await store.setSetting("reported_keyword_suggestions", JSON.stringify(nextPending), String(cbUserId));
      }
      if (cbChatId) {
        const kwText = addedEntries.length
          ? addedEntries.map((e) => `• <code>${escapeHtml(e.keyword)}</code> — ${escapeHtml(e.reason)}`).join("\n")
          : "Không phát hiện thêm từ khóa mới (hoặc đã có trong danh sách lọc).";
        await telegram.sendMessage({
          chat_id: cbChatId,
          text: `🚩 Đã report <code>${escapeHtml(targetItemId)}</code>\n🤖 AI đề xuất từ khóa lọc:\n${kwText}\n👉 Vào trang <b>/watcher.html</b> để duyệt áp dụng.`,
          parse_mode: "HTML",
          reply_markup: buildMenuKeyboard({ subscribed: subscribers.has(String(cbChatId)) }),
        });
      }
      log({ level: "info", msg: "item_reported", itemId: targetItemId, suggested: addedEntries.map((e) => e.keyword), by: cbUserId });
      return;
    }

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
      log({ level: "info", msg: "vip_seller_added", sellerId, itemId, by: cbUserId });
      return;
    }

    if (action === "unvip_seller") {
      await store.removeVipSeller(sellerId);
      vipSellers.delete(sellerId);
      await telegram.answerCallbackQuery({ callback_query_id: cb.id, text: `Đã bỏ lưu Seller ${sellerId}` });
      log({ level: "info", msg: "vip_seller_removed", sellerId, by: cbUserId });
    }
  }

  async function handleAdminSellerCommands(text, chatId, userId) {
    const telegram = getTelegram();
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

  return { handleVipGroupMessage, handleCallback, handleAdminSellerCommands };
}
