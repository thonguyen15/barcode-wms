import { getDb } from "./db.mjs";
import { escapeTelegramHtml as escTg } from "./format_utils.mjs";
import { checkTrackingStatus, isJapanQuietHour } from "./shipment_parsers.mjs";
import { tgApiNoRetry } from "./telegram.mjs";

const DEFAULT_DELIVERY_GROUP_ID = "-1003214257556";
const MAX_ORDERS_PER_RUN = 15;

export { checkTrackingStatus, isJapanQuietHour, parseJapanPostHtml, parseTrackingInput, parseYamatoHtml } from "./shipment_parsers.mjs";

async function ensureNotifiedColumn(db) {
  try {
    await db.execute("ALTER TABLE items ADD COLUMN notified_delivered_at TEXT");
  } catch {}
}

/** Check active orders with tracking numbers and notify Telegram once delivered. */
export async function checkDeliveredShipments(
  env,
  hasBudget = () => true,
  { fetchImpl = fetch, nowMs = Date.now(), sendTelegram = tgApiNoRetry } = {},
) {
  if (isJapanQuietHour(nowMs)) return { checked: 0, delivered: 0, skipped: "quiet_hour" };
  if (!env.TELEGRAM_BOT_TOKEN) return { checked: 0, delivered: 0, skipped: "no_token" };
  const chatId = String(env.DELIVERY_GROUP_CHAT_ID || DEFAULT_DELIVERY_GROUP_ID);
  const db = getDb(env);
  await ensureNotifiedColumn(db);

  const { rows } = await db.execute({
    sql: `SELECT id, package_id, name, mvd, link
          FROM items
          WHERE is_order = 1
            AND is_deleted = 0
            AND merged_from_id IS NULL
            AND mvd IS NOT NULL
            AND TRIM(mvd) != ''
            AND notified_delivered_at IS NULL
          ORDER BY updated_at DESC
          LIMIT ?`,
    args: [MAX_ORDERS_PER_RUN],
  });

  let checked = 0;
  let deliveredCount = 0;
  const updates = [];
  const notifiedAt = new Date(nowMs).toISOString();

  for (const order of rows) {
    if (!hasBudget()) break;
    checked += 1;
    let status;
    try {
      status = await checkTrackingStatus(order.mvd, { fetchImpl });
    } catch {
      continue;
    }
    if (!status.delivered) continue;

    const lines = [
      `📦 <b>HÀNG ĐÃ GIAO TỚI (${escTg(status.carrier)})</b>`,
      `🏷 Tên: <b>${escTg(order.name || order.package_id || `#${order.id}`)}</b>`,
      `🚚 MVD: <code>${escTg(order.mvd)}</code>`,
      `✅ Trạng thái: ${escTg(status.statusText)}${status.latestDate ? ` (${escTg(status.latestDate)})` : ""}`,
    ];
    if (order.link) lines.push(`🔗 ${escTg(order.link)}`);

    const res = await sendTelegram(env, "sendMessage", {
      chat_id: chatId,
      text: lines.join("\n"),
      parse_mode: "HTML",
      disable_web_page_preview: true,
    });
    if (res?.ok) {
      deliveredCount += 1;
      updates.push({
        sql: "UPDATE items SET notified_delivered_at = ? WHERE id = ?",
        args: [notifiedAt, order.id],
      });
    }
  }
  if (updates.length) await db.batch(updates);
  return { checked, delivered: deliveredCount };
}
