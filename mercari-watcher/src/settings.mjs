import { DEFAULT_ALIASES_TEXT, DEFAULT_DEFECTS_TEXT, DEFAULT_TITLE_ABBREVIATIONS_TEXT } from "./description_filter.mjs";

export const SETTINGS_KEYS = [
  "telegram_bot_token",
  "alert_chat_id",
  "admin_user_ids",
  "vip_group_chat_id",
  "profile_check_seller_ids",
  "profile_check_hour",
  "profile_check_timezone",
  "country_code",
  "budget_per_minute",
  "fresh_window_min",
  "poll_min_sec",
  "poll_max_sec",
  "quiet_hours_start",
  "quiet_hours_end",
  "quiet_timezone",
  "normalize_aliases",
  "defect_keywords",
  "title_abbreviations",
  "groq_api_key",
  "max_price_table",
  "min_battery_percent",
  "watcher_paused",
  "global_exclude_keywords",
  "reported_keyword_suggestions",
];

const DEFAULTS = {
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
  watcher_paused: "0",
  global_exclude_keywords: "",
  reported_keyword_suggestions: "[]",
};

const ENV_SOURCES = {
  telegram_bot_token: ["MERCARI_BOT_TOKEN"],
  alert_chat_id: ["MERCARI_ALERT_CHAT_ID"],
  admin_user_ids: ["MERCARI_ADMIN_USER_IDS", "AUTHORIZED_TELEGRAM_USER_IDS"],
  vip_group_chat_id: ["MERCARI_VIP_GROUP_CHAT_ID"],
  profile_check_seller_ids: ["MERCARI_PROFILE_CHECK_SELLERS"],
  profile_check_hour: [],
  profile_check_timezone: [],
  country_code: ["MERCARI_COUNTRY_CODE"],
  budget_per_minute: [],
  fresh_window_min: [],
  poll_min_sec: [],
  poll_max_sec: [],
  quiet_hours_start: [],
  quiet_hours_end: [],
  quiet_timezone: [],
  normalize_aliases: [],
  defect_keywords: [],
  title_abbreviations: [],
  groq_api_key: ["GROQ_API_KEY"],
  max_price_table: [],
  min_battery_percent: [],
  watcher_paused: [],
  global_exclude_keywords: [],
  reported_keyword_suggestions: [],
};

export function createSettings({ store, env = process.env, log = () => { }, refreshMs = 60000 }) {
  let cache = {};
  const changeHandlers = new Map();

  function envValueFor(key) {
    for (const name of ENV_SOURCES[key] || []) {
      const v = env[name];
      if (v !== undefined && v !== null && String(v).trim() !== "") return String(v).trim();
    }
    return null;
  }

  async function seedMissing(all) {
    for (const key of SETTINGS_KEYS) {
      if (key in all) continue;
      const value = envValueFor(key) ?? DEFAULTS[key] ?? null;
      if (value === null) continue;
      await store.setSetting(key, value, "env-seed");
      log({ level: "info", msg: "setting_seeded", key, from: value === DEFAULTS[key] ? "default" : "env" });
    }
  }

  async function load() {
    const initial = await store.getAllSettings();
    await seedMissing(initial);
    if (!("migrated_budget_120" in initial)) {
      const curBudget = Number(initial.budget_per_minute);
      if (Number.isFinite(curBudget) && curBudget > 0 && curBudget < 120) {
        await store.setSetting("budget_per_minute", "120", "budget-120-migration");
      }
      await store.setSetting("migrated_budget_120", "1", "budget-120-migration");
    }
    cache = await store.getAllSettings();
  }

  function get(key) {
    if (key in cache && cache[key] !== undefined && cache[key] !== null) return cache[key];
    const fromEnv = envValueFor(key);
    if (fromEnv !== null) return fromEnv;
    return DEFAULTS[key] ?? null;
  }

  function getAll() {
    const out = { ...DEFAULTS };
    for (const key of SETTINGS_KEYS) out[key] = get(key);
    return out;
  }

  function onChange(key, fn) {
    if (!changeHandlers.has(key)) changeHandlers.set(key, []);
    changeHandlers.get(key).push(fn);
  }

  async function refresh() {
    const all = await store.getAllSettings();
    const keys = new Set([...SETTINGS_KEYS, ...Object.keys(all), ...Object.keys(cache)]);
    for (const key of keys) {
      const next = key in all ? all[key] : null;
      const prev = key in cache && cache[key] !== null ? cache[key] : null;
      if (next !== prev) {
        cache[key] = next;
        for (const fn of changeHandlers.get(key) || []) {
          try {
            await fn(next, prev);
          } catch (err) {
            log({ level: "error", msg: "settings_change_handler_failed", key, err: err.message });
          }
        }
      }
    }
  }

  function start() {
    const timer = setInterval(() => {
      refresh().catch((err) => log({ level: "error", msg: "settings_refresh_failed", err: err.message }));
    }, refreshMs);
    if (typeof timer.unref === "function") timer.unref();
    return timer;
  }

  return { load, get, getAll, onChange, refresh, start };
}

/** Build the quiet-hours predicate from the schedule settings. */
export function createQuietHoursChecker(get) {
  return (ts) => {
    const start = Number(get("quiet_hours_start"));
    const end = Number(get("quiet_hours_end"));
    if (!Number.isInteger(start) || !Number.isInteger(end) || start === end) return false;
    let hour;
    try {
      hour = Number(new Intl.DateTimeFormat("en-GB", { hour: "numeric", hour12: false, timeZone: get("quiet_timezone") || "UTC" }).format(new Date(ts)));
    } catch {
      return false;
    }
    if (Number.isNaN(hour)) hour = 24;
    return start < end ? hour >= start && hour < end : hour >= start || hour < end;
  };
}
