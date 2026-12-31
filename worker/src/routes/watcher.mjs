import { Hono } from "hono";
import { requireAuth, requireSuperAdmin } from "../auth.mjs";
import { getDb } from "../db.mjs";
import { tgFetch } from "../telegram.mjs";
import { WATCHER_PAGE_HTML } from "../watcher_page.mjs";
import { mercariItemUrl, maskSecret, parseMercariSearchUrl } from "../watcher_utils.mjs";
import { watcherSellersRoutes } from "./watcher_sellers.mjs";
import { watcherTestFilterRoutes } from "./watcher_test_filter.mjs";
import { watcherEffectivenessRoutes } from "./watcher_effectiveness.mjs";

import {
  DEFAULT_ALIASES_TEXT,
  DEFAULT_DEFECTS_TEXT,
  DEFAULT_TITLE_ABBREVIATIONS_TEXT,
} from "../../../mercari-watcher/src/description_filter.mjs";

const SETTINGS_DEFAULTS = {
  alert_chat_id: "",
  admin_user_ids: "",
  vip_group_chat_id: "-5084425247",
  profile_check_seller_ids: "",
  profile_check_hour: "9",
  profile_check_timezone: "Asia/Ho_Chi_Minh",
  country_code: "VN",
  budget_per_minute: "120",
  fresh_window_min: "15",
  poll_min_sec: "5",
  poll_max_sec: "15",
  quiet_hours_start: "1",
  quiet_hours_end: "6",
  quiet_timezone: "Asia/Ho_Chi_Minh",
  normalize_aliases: DEFAULT_ALIASES_TEXT,
  defect_keywords: DEFAULT_DEFECTS_TEXT,
  title_abbreviations: DEFAULT_TITLE_ABBREVIATIONS_TEXT,
  min_battery_percent: "80",
};

export const watcherRoutes = new Hono();

watcherRoutes.use("*", requireAuth, requireSuperAdmin);
watcherRoutes.route("/", watcherSellersRoutes);
watcherRoutes.route("/", watcherTestFilterRoutes);
watcherRoutes.route("/", watcherEffectivenessRoutes);

export const watcherPageRoute = new Hono();

watcherPageRoute.use("/watcher.html", requireAuth, requireSuperAdmin);

watcherPageRoute.get("/watcher.html", (c) =>
  c.html(WATCHER_PAGE_HTML),
);

watcherPageRoute.get("/m/:id", (c) => {
  const id = String(c.req.param("id") || "").trim();
  const isRegular = /^m\d{5,}$/i.test(id);
  const isShop = !isRegular && /^[A-Za-z0-9_-]{8,64}$/.test(id);
  if (!isRegular && !isShop) return c.text("Invalid Mercari item id", 400);
  const appUrl = isShop ? `mercari://shops/product/${id}` : `mercari://item/openDetail?id=${id}`;
  const webUrl = isShop ? `https://jp.mercari.com/shops/product/${id}` : `https://jp.mercari.com/item/${id}`;
  const html = `<!doctype html>
<html lang="vi">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no">
<title>Mở ${id} trên Mercari</title>
<style>
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#0f1218;color:#e2e6ee;font-family:-apple-system,sans-serif;text-align:center;padding:24px}
.box{max-width:340px;width:100%}
a.btn{display:block;padding:14px 18px;border-radius:10px;text-decoration:none;font-weight:700;margin:10px 0}
a.primary{background:#ef4444;color:#fff}
a.secondary{background:#232a36;color:#cbd5e1}
</style>
</head>
<body>
<div class="box">
  <p>Đang mở <b>${id}</b> trong app Mercari...</p>
  <a class="btn primary" href="${appUrl}">📱 Mở App Mercari</a>
  <a class="btn secondary" href="${webUrl}">🌐 Mở bản Web</a>
</div>
<script>
window.location.replace(${JSON.stringify(appUrl)});
setTimeout(function(){ if (!document.hidden) window.location.replace(${JSON.stringify(webUrl)}); }, 1200);
</script>
</body>
</html>`;
  return c.html(html);
});

function isIntIn(v, min, max) {
  return Number.isInteger(Number(v)) && Number(v) >= min && Number(v) <= max;
}

const SETTINGS_VALIDATORS = {
  alertChatId: (v) => /^-?\d{3,}$/.test(v),
  adminUserIds: (v) => /^\d+(,\d+)*$/.test(v),
  vipGroupChatId: (v) => v === "" || /^-?\d{3,}$/.test(v),
  profileCheckSellerIds: (v) => v === "" || /^[A-Za-z0-9_,-]+$/.test(v.replace(/\s+/g, "")),
  profileCheckHour: (v) => isIntIn(v, 0, 23),
  profileCheckTimezone: (v) => {
    if (!/^[A-Za-z_]+\/[A-Za-z_+\/-]+$/.test(v)) return false;
    try {
      new Intl.DateTimeFormat("en-GB", { timeZone: v });
      return true;
    } catch {
      return false;
    }
  },
  countryCode: (v) => /^[A-Z]{2}$/.test(v),
  budgetPerMinute: (v) => isIntIn(v, 1, 600),
  freshWindowMin: (v) => isIntIn(v, 1, 120),
  pollMinSec: (v) => isIntIn(v, 1, 300),
  pollMaxSec: (v) => isIntIn(v, 1, 600),
  quietHoursStart: (v) => isIntIn(v, 0, 23),
  quietHoursEnd: (v) => isIntIn(v, 0, 24),
  quietTimezone: (v) => {
    if (!/^[A-Za-z_]+\/[A-Za-z_+\/-]+$/.test(v)) return false;
    try {
      new Intl.DateTimeFormat("en-GB", { timeZone: v });
      return true;
    } catch {
      return false;
    }
  },
  normalizeAliases: (v) => v.length <= 8000,
  defectKeywords: (v) => v.length <= 8000,
  titleAbbreviations: (v) => v.length <= 8000,
  minBatteryPercent: (v) => isIntIn(v, 0, 100),
};

/** Read the settings rows into a keyed map of values. */
async function readSettings(env) {
  const { rows } = await getDb(env).execute("SELECT key, value FROM mercari_settings");
  const values = { ...SETTINGS_DEFAULTS };
  for (const row of rows) {
    if (row.key === "telegram_bot_token") values.botToken = row.value;
    else if (row.key === "groq_api_key") values.groqApiKey = row.value;
    else values[row.key] = row.value;
  }
  return values;
}

/** Shape the settings map into the API response, token masked. */
function settingsResponse(values) {
  return {
    botTokenMasked: maskSecret(values.botToken),
    botTokenSet: Boolean(values.botToken),
    groqApiKeyMasked: maskSecret(values.groqApiKey),
    groqApiKeySet: Boolean(values.groqApiKey),
    alertChatId: values.alert_chat_id,
    adminUserIds: values.admin_user_ids,
    vipGroupChatId: values.vip_group_chat_id,
    profileCheckSellerIds: values.profile_check_seller_ids,
    profileCheckHour: values.profile_check_hour,
    profileCheckTimezone: values.profile_check_timezone,
    countryCode: values.country_code,
    budgetPerMinute: values.budget_per_minute,
    freshWindowMin: values.fresh_window_min,
    pollMinSec: values.poll_min_sec,
    pollMaxSec: values.poll_max_sec,
    quietHoursStart: values.quiet_hours_start,
    quietHoursEnd: values.quiet_hours_end,
    quietTimezone: values.quiet_timezone,
    normalizeAliases: values.normalize_aliases,
    defectKeywords: values.defect_keywords,
    titleAbbreviations: values.title_abbreviations,
    minBatteryPercent: values.min_battery_percent,
  };
}

watcherRoutes.get("/watcher/settings", async (c) => {
  const values = await readSettings(c.env);
  return c.json(settingsResponse(values));
});

watcherRoutes.put("/watcher/settings", async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const values = await readSettings(c.env);
  const updates = [];
  if (typeof body.botToken === "string" && body.botToken) {
    if (!/^\d+:[A-Za-z0-9_-]{20,}$/.test(body.botToken)) {
      return c.json({ error: "botToken" }, 400);
    }
    updates.push(["telegram_bot_token", body.botToken]);
  }
  if (body.clearGroqApiKey === true) {
    updates.push(["groq_api_key", ""]);
  } else if (typeof body.groqApiKey === "string" && body.groqApiKey.trim()) {
    const key = body.groqApiKey.trim();
    if (!/^gsk_[A-Za-z0-9_-]{20,}$/.test(key)) {
      return c.json({ error: "groqApiKey phải bắt đầu bằng gsk_..." }, 400);
    }
    updates.push(["groq_api_key", key]);
  }
  for (const [camel, isValid] of Object.entries(SETTINGS_VALIDATORS)) {
    const key = camel.replace(/[A-Z]/g, (ch) => `_${ch.toLowerCase()}`);
    if (typeof body[camel] !== "string") continue;
    if (!isValid(body[camel])) return c.json({ error: camel }, 400);
    updates.push([key, body[camel]]);
  }
  if (!updates.length) return c.json({ error: "Không có trường nào để cập nhật" }, 400);
  const applied = { ...values, ...Object.fromEntries(updates) };
  if (Number(applied.poll_min_sec) > Number(applied.poll_max_sec)) {
    return c.json({ error: "pollMaxSec" }, 400);
  }
  const now = new Date().toISOString();
  await getDb(c.env).batch(
    updates.map(([key, value]) => ({
      sql: `INSERT INTO mercari_settings (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?)
            ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at,
            updated_by = excluded.updated_by`,
      args: [key, value, now, c.get("user")],
    })),
  );
  const fresh = await readSettings(c.env);
  return c.json(settingsResponse(fresh));
});

watcherRoutes.post("/watcher/settings/test", async (c) => {
  const values = await readSettings(c.env);
  if (!values.botToken) return c.json({ ok: false, description: "Chưa cấu hình bot token" }, 400);
  if (!values.alert_chat_id) return c.json({ ok: false, description: "Chưa cấu hình alert chat id" }, 400);
  try {
    const res = await tgFetch(c.env, `https://api.telegram.org/bot${values.botToken}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: values.alert_chat_id, text: "Test từ watcher UI" }),
    });
    const data = await res.json();
    return c.json({ ok: data.ok === true, description: data.description || "" });
  } catch (err) {
    return c.json({ ok: false, description: err.message });
  }
});

watcherRoutes.get("/watcher/status", async (c) => {
  const { rows } = await getDb(c.env).execute(
    "SELECT value_json FROM mercari_status WHERE key = 'snapshot'",
  );
  if (!rows.length) return c.json({ watches: [], updatedAt: null });
  try {
    return c.json(JSON.parse(rows[0].value_json));
  } catch {
    return c.json({ watches: [], updatedAt: null });
  }
});

function parseOptionalPollSec(val, min, max) {
  if (val === null || val === undefined || val === "") return null;
  const n = Number(val);
  return Number.isInteger(n) && n >= min && n <= max ? n : null;
}

function parseFilterJson(raw) {
  try {
    const obj = JSON.parse(raw || "{}");
    const pollMinSec = parseOptionalPollSec(obj.pollMinSec, 1, 300);
    const pollMaxSec = parseOptionalPollSec(obj.pollMaxSec, 1, 600);
    return {
      includeKeywords: typeof obj.include === "string" ? obj.include : "",
      excludeKeywords: typeof obj.exclude === "string" ? obj.exclude : "",
      pollMinSec,
      pollMaxSec: pollMinSec && pollMaxSec && pollMaxSec >= pollMinSec ? pollMaxSec : null,
    };
  } catch {
    return { includeKeywords: "", excludeKeywords: "", pollMinSec: null, pollMaxSec: null };
  }
}

async function readWatchFilters(env) {
  const { rows } = await getDb(env).execute(
    "SELECT key, value FROM mercari_settings WHERE key LIKE 'watch_filter:%'",
  );
  const map = new Map();
  for (const row of rows) {
    const id = Number(String(row.key).slice("watch_filter:".length));
    if (Number.isInteger(id)) map.set(id, parseFilterJson(row.value));
  }
  return map;
}

async function saveWatchFilter(env, id, { includeKeywords, excludeKeywords, pollMinSec = null, pollMaxSec = null }, user) {
  const key = `watch_filter:${id}`;
  const payload = {
    include: String(includeKeywords ?? "").trim(),
    exclude: String(excludeKeywords ?? "").trim(),
  };
  if (pollMinSec !== null && pollMaxSec !== null) {
    payload.pollMinSec = pollMinSec;
    payload.pollMaxSec = pollMaxSec;
  }
  await getDb(env).execute({
    sql: `INSERT INTO mercari_settings (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?)
          ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at,
          updated_by = excluded.updated_by`,
    args: [key, JSON.stringify(payload), new Date().toISOString(), user || "admin"],
  });
}

watcherRoutes.get("/watcher/watches", async (c) => {
  const [{ rows }, filters] = await Promise.all([
    getDb(c.env).execute(
      "SELECT id, name, url, params_json, enabled, interval_sec, last_run_at, last_error, created_at FROM mercari_watches ORDER BY id",
    ),
    readWatchFilters(c.env),
  ]);
  return c.json({
    rows: rows.map((row) => {
      const id = Number(row.id);
      const f = filters.get(id) || { includeKeywords: "", excludeKeywords: "", pollMinSec: null, pollMaxSec: null };
      return {
        id,
        name: row.name,
        url: row.url,
        paramsJson: row.params_json,
        enabled: Number(row.enabled) === 1,
        intervalSec: Number(row.interval_sec),
        lastRunAt: row.last_run_at || null,
        lastError: row.last_error || null,
        createdAt: row.created_at,
        includeKeywords: f.includeKeywords,
        excludeKeywords: f.excludeKeywords,
        pollMinSec: f.pollMinSec,
        pollMaxSec: f.pollMaxSec,
      };
    }),
  });
});

watcherRoutes.post("/watcher/watches", async (c) => {
  const body = await c.req.json().catch(() => ({}));
  if (typeof body.url !== "string" || !body.url) return c.json({ error: "Thiếu url" }, 400);
  let parsed;
  try {
    parsed = new URL(body.url);
  } catch {
    return c.json({ error: "URL không hợp lệ" }, 400);
  }
  if (parsed.protocol !== "https:" || parsed.host !== "jp.mercari.com") {
    return c.json({ error: "URL phải là https://jp.mercari.com/..." }, 400);
  }
  let condition;
  try {
    condition = parseMercariSearchUrl(body.url);
  } catch (err) {
    return c.json({ error: err.message }, 400);
  }
  const paramsJson = JSON.stringify(condition);
  const existing = await getDb(c.env).execute({
    sql: "SELECT id FROM mercari_watches WHERE url = ?",
    args: [body.url],
  });
  if (existing.rows.length) return c.json({ error: "URL đã tồn tại" }, 409);
  const now = new Date().toISOString();
  const rs = await getDb(c.env).execute({
    sql: "INSERT INTO mercari_watches (name, url, params_json, enabled, interval_sec, created_at) VALUES (?, ?, ?, 1, 5, ?)",
    args: [condition.keyword, body.url, paramsJson, now],
  });
  const newId = Number(rs.lastInsertRowid);
  if (typeof body.includeKeywords === "string" || typeof body.excludeKeywords === "string") {
    await saveWatchFilter(
      c.env,
      newId,
      {
        includeKeywords: body.includeKeywords || "",
        excludeKeywords: body.excludeKeywords || "",
      },
      c.get("user"),
    );
  }
  return c.json({ ok: true, id: newId });
});

watcherRoutes.patch("/watcher/watches/:id", async (c) => {
  const id = c.req.param("id");
  const body = await c.req.json().catch(() => ({}));
  const sets = [];
  const args = [];
  const allowed = ["enabled", "intervalSec", "name", "includeKeywords", "excludeKeywords", "pollMinSec", "pollMaxSec"];
  for (const key of Object.keys(body)) {
    if (!allowed.includes(key)) {
      return c.json({ error: `Trường không hợp lệ: ${key}` }, 400);
    }
  }
  if (typeof body.enabled === "boolean") {
    sets.push("enabled = ?");
    args.push(body.enabled ? 1 : 0);
  }
  if (body.intervalSec !== undefined && body.intervalSec !== null) {
    if (!Number.isInteger(body.intervalSec) || body.intervalSec < 1 || body.intervalSec > 3600) {
      return c.json({ error: "intervalSec phải là số nguyên từ 1 đến 3600" }, 400);
    }
    sets.push("interval_sec = ?");
    args.push(body.intervalSec);
  }
  if (typeof body.name === "string" && body.name) {
    sets.push("name = ?");
    args.push(body.name);
  }
  const hasPollUpdate = "pollMinSec" in body || "pollMaxSec" in body;
  const hasFilterUpdate = typeof body.includeKeywords === "string" || typeof body.excludeKeywords === "string" || hasPollUpdate;
  if (!sets.length && !hasFilterUpdate) return c.json({ error: "Không có trường nào để cập nhật" }, 400);
  if (sets.length) {
    args.push(id);
    const rs = await getDb(c.env).execute({
      sql: `UPDATE mercari_watches SET ${sets.join(", ")} WHERE id = ?`,
      args,
    });
    if (rs.rowsAffected === 0) return c.json({ error: "Không tìm thấy watch" }, 404);
  }
  if (hasFilterUpdate) {
    const existing = await readWatchFilters(c.env);
    const cur = existing.get(Number(id)) || { includeKeywords: "", excludeKeywords: "", pollMinSec: null, pollMaxSec: null };
    let nextMin = cur.pollMinSec;
    let nextMax = cur.pollMaxSec;
    if (hasPollUpdate) {
      const clearMin = body.pollMinSec === null || body.pollMinSec === "";
      const clearMax = body.pollMaxSec === null || body.pollMaxSec === "";
      if (clearMin && clearMax) {
        nextMin = null;
        nextMax = null;
      } else {
        nextMin = clearMin ? cur.pollMinSec : parseOptionalPollSec(body.pollMinSec, 1, 300);
        nextMax = clearMax ? cur.pollMaxSec : parseOptionalPollSec(body.pollMaxSec, 1, 600);
        if (!nextMin || !nextMax || nextMin > nextMax) {
          return c.json({ error: "pollMinSec / pollMaxSec phải là số nguyên (1–300 / 1–600) và Min ≤ Max" }, 400);
        }
      }
    }
    await saveWatchFilter(
      c.env,
      id,
      {
        includeKeywords: typeof body.includeKeywords === "string" ? body.includeKeywords : cur.includeKeywords,
        excludeKeywords: typeof body.excludeKeywords === "string" ? body.excludeKeywords : cur.excludeKeywords,
        pollMinSec: nextMin,
        pollMaxSec: nextMax,
      },
      c.get("user"),
    );
  }
  return c.json({ ok: true });
});

watcherRoutes.delete("/watcher/watches/:id", async (c) => {
  const id = c.req.param("id");
  const rs = await getDb(c.env).execute({ sql: "SELECT id FROM mercari_watches WHERE id = ?", args: [id] });
  if (!rs.rows.length) return c.json({ error: "Không tìm thấy watch" }, 404);
  await getDb(c.env).batch([
    { sql: "DELETE FROM mercari_watches WHERE id = ?", args: [id] },
    { sql: "DELETE FROM mercari_seen_items WHERE watch_id = ?", args: [id] },
  ]);
  return c.json({ ok: true });
});

watcherRoutes.get("/watcher/alerts", async (c) => {
  const limit = Math.min(Number(c.req.query("limit")) || 50, 200);
  const { rows } = await getDb(c.env).execute({
    sql: "SELECT id, watch_id, item_id, name, price, created_unix, sent_at, mode FROM mercari_alerts ORDER BY id DESC LIMIT ?",
    args: [limit],
  });
  return c.json({
    rows: rows.map((row) => ({
      id: Number(row.id),
      watchId: Number(row.watch_id),
      itemId: row.item_id,
      name: row.name,
      price: row.price,
      createdUnix: Number(row.created_unix),
      sentAt: row.sent_at,
      mode: row.mode,
      itemUrl: mercariItemUrl(row.item_id),
    })),
  });
});
