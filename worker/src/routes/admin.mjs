import { Hono } from "hono";
import { requireAuth, requireAdmin, requireSuperAdmin } from "../auth.mjs";
import { batch, getDb } from "../db.mjs";
import { detectCategory, loadCategories, nowISO, todayKey } from "../item_utils.mjs";
import {
  DEFAULT_TITLE_RULES,
  formatMercariTitle,
  loadTitleShortenRules,
  saveTitleShortenRules,
} from "../listing_template.mjs";
import { loadShipFees, parseShipFees } from "../order_utils.mjs";
import {
  buildNotionProperties,
  createNotionCalendarDatabase,
  fetchNotionDatabaseSchema,
  loadNotionConfig,
  saveNotionConfig,
  syncMonthOrdersToNotion,
} from "../notion_sync.mjs";
import { sendTelegramMessage } from "../telegram.mjs";
import { sendTelegramDocument, syncAllTelegramCardsBatch } from "../tg_sync.mjs";

const CHUNK_SIZE = 40;

export const adminRoutes = new Hono();

adminRoutes.get("/categories", requireAuth, requireSuperAdmin, async (c) => {
  const { rows } = await getDb(c.env).execute("SELECT * FROM category_rules ORDER BY id ASC");
  return c.json({ rows });
});

async function reclassifyAllItems(env) {
  const { rows: items } = await getDb(env).execute("SELECT id, name, category FROM items WHERE is_deleted = 0");
  const rules = await loadCategories(env, { force: true });
  const changed = [];
  for (const item of items) {
    const nextCat = detectCategory(rules, item.name);
    if (nextCat !== item.category) changed.push({ id: item.id, category: nextCat });
  }
  for (let i = 0; i < changed.length; i += CHUNK_SIZE) {
    const chunk = changed.slice(i, i + CHUNK_SIZE).map((item) => ({
      sql: "UPDATE items SET category = ? WHERE id = ?",
      args: [item.category, item.id],
    }));
    await batch(env, chunk);
  }
  return { total: items.length, updated: changed.length };
}

adminRoutes.post("/categories", requireAuth, requireSuperAdmin, async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const { id, name, keywords, priority } = body;
  if (!name || !keywords) return c.json({ error: "Missing name or keywords" }, 400);
  try {
    if (id) {
      await getDb(c.env).execute({
        sql: "UPDATE category_rules SET name = ?, keywords = ?, priority = ? WHERE id = ?",
        args: [name, keywords, priority || 0, id],
      });
    } else {
      await getDb(c.env).execute({
        sql: "INSERT INTO category_rules (name, keywords, priority) VALUES (?, ?, ?)",
        args: [name, keywords, priority || 0],
      });
    }
    const stats = await reclassifyAllItems(c.env);
    return c.json({ ok: true, ...stats });
  } catch (err) {
    return c.json({ error: err.message }, 500);
  }
});

adminRoutes.delete("/categories/:id", requireAuth, requireAdmin, async (c) => {
  try {
    await getDb(c.env).execute({ sql: "DELETE FROM category_rules WHERE id = ?", args: [c.req.param("id")] });
    const stats = await reclassifyAllItems(c.env);
    return c.json({ ok: true, ...stats });
  } catch (err) {
    return c.json({ error: err.message }, 500);
  }
});

adminRoutes.post("/categories/reclassify", requireAuth, requireAdmin, async (c) => {
  try {
    const stats = await reclassifyAllItems(c.env);
    return c.json({ ok: true, count: stats.total, updated: stats.updated });
  } catch (err) {
    return c.json({ error: err.message }, 500);
  }
});

adminRoutes.get("/admin/ship-fees", requireAuth, requireAdmin, async (c) => {
  const fees = await loadShipFees(getDb(c.env));
  return c.json({ ok: true, fees });
});

adminRoutes.put("/admin/ship-fees", requireAuth, requireSuperAdmin, async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const fees = parseShipFees(body.fees || body);
  try {
    await getDb(c.env).execute({
      sql: "INSERT OR REPLACE INTO kv_store (key, value) VALUES ('ship_fees_json', ?)",
      args: [JSON.stringify(fees)],
    });
    return c.json({ ok: true, fees });
  } catch (err) {
    return c.json({ error: err.message }, 500);
  }
});

adminRoutes.get("/admin/notion", requireAuth, requireSuperAdmin, async (c) => {
  const cfg = await loadNotionConfig(c.env);
  const masked = cfg.token ? `${cfg.token.slice(0, 7)}...${cfg.token.slice(-4)}` : "";
  return c.json({
    ok: true,
    enabled: cfg.enabled,
    database_id: cfg.databaseId,
    has_token: Boolean(cfg.token),
    token_masked: masked,
  });
});

adminRoutes.put("/admin/notion", requireAuth, requireSuperAdmin, async (c) => {
  const body = await c.req.json().catch(() => ({}));
  try {
    const saved = await saveNotionConfig(c.env, {
      enabled: body.enabled,
      token: body.token,
      database_id: body.database_id,
    });
    return c.json({
      ok: true,
      enabled: saved.enabled,
      database_id: saved.databaseId,
      has_token: Boolean(saved.token),
    });
  } catch (err) {
    return c.json({ error: err.message }, 500);
  }
});

adminRoutes.post("/admin/notion/test", requireAuth, requireSuperAdmin, async (c) => {
  try {
    const cfg = await loadNotionConfig(c.env);
    if (!cfg.token) return c.json({ error: "Chưa cấu hình NOTION_TOKEN." }, 400);
    if (!cfg.databaseId) return c.json({ error: "Chưa cấu hình NOTION_DATABASE_ID." }, 400);
    const schema = await fetchNotionDatabaseSchema(cfg.token, cfg.databaseId, { force: true });
    const sample = {
      id: 1,
      name: "Test",
      order_date: "2026-12-19",
      buy_price: 10000,
      sold_price: 15000,
      ship_fee: 210,
      link: "https://jp.mercari.com/item/m1",
      is_posted: 1,
      status: "SOLD",
      category: "apple_watch",
      mvd: "123456789012",
      serial_clean: "SN123",
      battery: "98%",
      condition: "Good",
      note: "test",
    };
    const { mapped } = buildNotionProperties(sample, schema);
    return c.json({ ok: true, title: schema.title, database_id: schema.id, mapped_properties: mapped });
  } catch (err) {
    return c.json({ error: err.message || "Kết nối Notion thất bại" }, 500);
  }
});

adminRoutes.post("/admin/notion/create-database", requireAuth, requireSuperAdmin, async (c) => {
  const body = await c.req.json().catch(() => ({}));
  try {
    const res = await createNotionCalendarDatabase(c.env, body.parent_page_id, body.title);
    return c.json({ ok: true, ...res });
  } catch (err) {
    return c.json({ error: err.message || "Tạo database Notion thất bại" }, 400);
  }
});

adminRoutes.get("/admin/title-rules", requireAuth, requireSuperAdmin, async (c) => {
  const rules = await loadTitleShortenRules(c.env, { force: true });
  return c.json({ ok: true, rules, defaults: DEFAULT_TITLE_RULES });
});

adminRoutes.put("/admin/title-rules", requireAuth, requireSuperAdmin, async (c) => {
  const body = await c.req.json().catch(() => ({}));
  try {
    const rules = await saveTitleShortenRules(c.env, Array.isArray(body.rules) ? body.rules : DEFAULT_TITLE_RULES);
    return c.json({ ok: true, rules });
  } catch (err) {
    return c.json({ error: err.message || "Lưu quy tắc thất bại" }, 400);
  }
});

adminRoutes.post("/admin/title-rules/preview", requireAuth, requireSuperAdmin, async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const rules = Array.isArray(body.rules) ? body.rules : await loadTitleShortenRules(c.env);
  const title = formatMercariTitle(body, rules);
  return c.json({ ok: true, title, length: title.length });
});

adminRoutes.post("/admin/title-rules/sync-telegram", requireAuth, requireSuperAdmin, async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const offset = Math.max(0, Number(body.offset || 0));
  const limit = Math.min(8, Math.max(1, Number(body.limit || 5)));
  const scope = body.scope === "active" ? "active" : "all";
  try {
    const stats = await syncAllTelegramCardsBatch(c.env, { offset, limit, scope });
    return c.json({ ok: true, ...stats });
  } catch (err) {
    return c.json({ error: err.message || "Cập nhật Telegram thất bại" }, 500);
  }
});

adminRoutes.post("/admin/notion/sync-month", requireAuth, requireSuperAdmin, async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const month = String(body.month || "").trim();
  const offset = Math.max(0, Number(body.offset || 0));
  const limit = Math.min(20, Math.max(1, Number(body.limit || 15)));
  try {
    const stats = await syncMonthOrdersToNotion(c.env, month, { offset, limit });
    return c.json({ ok: true, ...stats });
  } catch (err) {
    return c.json({ error: err.message || "Đồng bộ Notion thất bại" }, 400);
  }
});

adminRoutes.get("/admin/bong-stats", requireAuth, requireAdmin, async (c) => {
  try {
    const bongUser = c.env.BONG_USER || "bong";
    const { rows } = await getDb(c.env).execute({
      sql: `SELECT
        substr(created_at, 1, 7) as month,
        count(distinct item_id) as count
      FROM edit_logs
      WHERE (actor = ? OR lower(actor) = 'bong')
        AND (
          changes_json LIKE '%"is_posted":1%'
          OR changes_json LIKE '%"is_posted":true%'
        )
      GROUP BY month
      ORDER BY month DESC`,
      args: [bongUser],
    });
    return c.json({ rows });
  } catch (err) {
    return c.json({ error: err.message }, 500);
  }
});

adminRoutes.get("/admin/debug-edit-logs", requireAuth, requireAdmin, async (c) => {
  try {
    const [actorsResult, sampleResult] = await batch(c.env, [
      "SELECT DISTINCT actor, count(*) as count FROM edit_logs GROUP BY actor",
      `SELECT id, item_id, actor, changes_json, created_at
        FROM edit_logs
        WHERE changes_json LIKE '%is_posted%'
        ORDER BY datetime(created_at) DESC
        LIMIT 50`,
    ]);
    return c.json({ actors: actorsResult.rows, sampleLogs: sampleResult.rows });
  } catch (err) {
    return c.json({ error: err.message }, 500);
  }
});

adminRoutes.post("/telegram/test", requireAuth, requireAdmin, async (c) => {
  const isSuperAdmin = c.get("user") === (c.env.SUPER_ADMIN_USER || c.env.ADMIN_USER);
  try {
    if (!c.env.TELEGRAM_BOT_TOKEN || !c.env.TELEGRAM_CHAT_ID) {
      return c.json({ error: "Thiếu cấu hình TELEGRAM_BOT_TOKEN hoặc TELEGRAM_CHAT_ID trên Render." }, 400);
    }
    if (isSuperAdmin) {
      await sendTelegramMessage(c.env, "🔔 <b>Hệ thống WMS:</b> Đang kiểm tra kết nối Bot...");
      const csv = "ID,Name,Status\n1,Test Item,Success";
      await sendTelegramDocument(c.env, `test_connection_${Date.now()}.csv`, csv, "📄 Đây là tệp tin kiểm tra từ hệ thống WMS.");
      return c.json({ ok: true, message: "Đã gửi tin nhắn và file mẫu tới Telegram. Hãy kiểm tra điện thoại của bạn!" });
    }
    const text = `🚀 <b>KẾT NỐI THÀNH CÔNG!</b>\n\nHệ thống WMS đã kết nối được với Telegram của bạn.\nThời gian: ${nowISO()}`;
    await sendTelegramMessage(c.env, text);
    return c.json({ ok: true, message: "Đã gửi tin nhắn test thành công!" });
  } catch (err) {
    return c.json({ error: err.message }, 500);
  }
});

adminRoutes.post("/telegram/notify-stale-manual", requireAuth, requireAdmin, async (c) => {
  try {
    await checkStaleItemsAndNotify(c.env, true);
    return c.json({ ok: true, message: "Đã kích hoạt quét hàng tồn và gửi qua Telegram." });
  } catch (err) {
    return c.json({ error: err.message }, 500);
  }
});

/** Scan CREATED items older than 15 days and alert once per day unless manual. */
async function checkStaleItemsAndNotify(env, isManual = false) {
  const today = todayKey();
  if (!isManual) {
    const { rows } = await getDb(env).execute("SELECT value FROM kv_store WHERE key = 'last_stale_alert_date'");
    if (rows[0]?.value === today) return;
  }

  const staleDate = new Date(Date.now() + 9 * 60 * 60 * 1000 - 15 * 24 * 60 * 60 * 1000).toISOString().split("T")[0];
  const { rows: staleItems } = await getDb(env).execute({
    sql: `SELECT package_id, name, created_at
      FROM items
      WHERE is_deleted = 0
        AND status = 'CREATED'
        AND substr(created_at, 1, 10) < ?
      ORDER BY created_at ASC
      LIMIT 20`,
    args: [staleDate],
  });

  if (staleItems.length > 0) {
    let msg = `⚠️ <b>CẢNH BÁO HÀNG TỒN > 15 NGÀY</b>\n\n`;
    staleItems.forEach((it, i) => {
      msg += `${i + 1}. <code>${it.package_id}</code> - ${it.name}\n   (Tồn: ${Math.floor((new Date() - new Date(it.created_at)) / (1000 * 60 * 60 * 24))} ngày)\n`;
    });
    msg += `\n👉 <a href="${env.APP_URL || ""}/list.html">Xem danh sách đầy đủ</a>`;

    await sendTelegramMessage(env, msg, env.NOTIFICATION_GROUP_CHAT_ID);
    await getDb(env).execute({
      sql: "INSERT OR REPLACE INTO kv_store (key, value) VALUES ('last_stale_alert_date', ?)",
      args: [today],
    });
  }
}
