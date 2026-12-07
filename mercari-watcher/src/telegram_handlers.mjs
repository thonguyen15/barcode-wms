import { escapeHtml, buildMenuKeyboard, extractSellerIdsFromText } from "./commands.mjs";

/** Create handlers for Telegram inline callbacks, VIP group links, and admin seller commands. */
export function createTelegramHandlers({
  store,
  settings,
  getTelegram,
  isAuthorizedUser,
  subscribers,
  blockedSellers,
  vipSellers,
  fetchItemStatus,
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

    if (action === "price_watch") {
      const itemId = parts[1];
      if (!itemId) return;
      const countryCode = settings.get("country_code") || undefined;
      const info = await fetchItemStatus(itemId, { countryCode });
      if (!info.ok || info.status !== "on_sale") {
        await telegram.answerCallbackQuery({
          callback_query_id: cb.id,
          text: `Sản phẩm ${itemId} không còn đang bán (${info.status || info.httpStatus}).`,
          show_alert: true,
        });
        return;
      }
      await store.addPriceWatch({ itemId, name: info.name, price: info.price, addedBy: cbUserId });
      await telegram.answerCallbackQuery({
        callback_query_id: cb.id,
        text: `📉 Đã theo dõi giá ${itemId} (¥${info.price.toLocaleString("ja-JP")})`,
      });
      if (cbChatId) {
        await telegram.sendMessage({
          chat_id: cbChatId,
          text: `📉 Đang theo dõi giá <b>${escapeHtml(info.name || itemId)}</b> (hiện tại: <b>¥${info.price.toLocaleString("ja-JP")}</b>).\nSẽ báo ngay khi giảm giá và tự xoá nếu đổi trạng thái.`,
          parse_mode: "HTML",
          reply_markup: buildMenuKeyboard({ subscribed: subscribers.has(String(cbChatId)) }),
        });
      }
      log({ level: "info", msg: "price_watch_added", itemId, price: info.price, by: cbUserId });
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
