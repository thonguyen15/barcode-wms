import { getDb } from "./db.mjs";
import { escapeTelegramHtml as escTg } from "./format_utils.mjs";
import { nowISO } from "./items_common.mjs";
import { checkDeliveredShipments } from "./shipment_tracker.mjs";
import { tgApiNoRetry } from "./telegram.mjs";

const REMINDER_LIMIT = 15;
const MAX_SUBREQUESTS = 40;

/** Fire shipment delivery checks and optional legacy task reminders. */
export async function scheduled(event, env, ctx) {
  let budget = MAX_SUBREQUESTS;
  try {
    await checkDeliveredShipments(env, () => --budget > 0);
    if (env.ENABLE_LEGACY_CRONS === "1") {
      await fireDueReminders(env, () => --budget > 0);
    }
  } catch (err) {
    console.error("Scheduler error:", err);
  }
}

async function fireDueReminders(env, hasBudget) {
  const now = new Date().toISOString();
  const { rows } = await getDb(env).execute({
    sql: "SELECT * FROM tasks WHERE status = 'PENDING' AND due_at <= ? ORDER BY due_at ASC LIMIT ?",
    args: [now, REMINDER_LIMIT],
  });
  const updates = [];

  for (const task of rows) {
    if (!hasBudget()) break;
    const count = (task.remind_count || 0) + 1;
    const prefix = count > 1 ? `🔔×${count} ` : "🔔 ";
    try {
      const data = await tgApiNoRetry(env, "sendMessage", {
        chat_id: task.chat_id,
        text: `${prefix}<b>Nhắc nhở:</b> ${escTg(task.title)}`,
        parse_mode: "HTML",
        reply_markup: {
          inline_keyboard: [[
            { text: "✅ Xong", callback_data: `task_done:${task.id}` },
            { text: "⏰ +15p", callback_data: `task_snooze15:${task.id}` },
            { text: "⏰ +1h", callback_data: `task_snooze60:${task.id}` },
          ]],
        },
      });
      const newMsgId = data?.ok ? String(data.result.message_id) : null;
      const nextDue = new Date(Date.now() + 5 * 60000).toISOString();
      updates.push({ sql: "UPDATE tasks SET status='PENDING', due_at=?, remind_count=?, tg_msg_id=? WHERE id=?", args: [nextDue, count, newMsgId, task.id] });
    } catch (err) {
      console.error("Reminder send failed:", err);
    }
  }
  if (updates.length > 0) await getDb(env).batch(updates);
}
