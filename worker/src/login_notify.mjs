import { getDb } from "./db.mjs";
import { describeUserAgent, escapeTelegramHtml, formatTokyoTime } from "./format_utils.mjs";
import { sendTelegramMessage } from "./telegram.mjs";

const KNOWN_IPS_KV_KEY = "known_login_ips_json";
const MAX_KNOWN_IPS_PER_USER = 50;

function expandIpv6Prefix64(ip) {
  const clean = ip.split("%")[0].toLowerCase();
  const parts = clean.split("::");
  if (parts.length > 2) return clean;
  const left = parts[0] ? parts[0].split(":").filter(Boolean) : [];
  const right = parts.length === 2 && parts[1] ? parts[1].split(":").filter(Boolean) : [];
  const missing = Math.max(0, 8 - left.length - right.length);
  const full = [...left, ...Array(missing).fill("0"), ...right].slice(0, 8);
  if (full.length < 4) return clean;
  return full
    .slice(0, 4)
    .map((g) => g.replace(/^0+/, "") || "0")
    .join(":");
}

/** Normalize an IP address into a stable lookup key (exact IPv4, /64 prefix for IPv6). */
export function normalizeLoginIpKey(rawIp) {
  const s = String(rawIp || "").trim();
  if (!s || s === "-" || s.toLowerCase() === "unknown") return "";
  const v4Mapped = s.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i);
  if (v4Mapped) return v4Mapped[1];
  if (s.includes(":")) return `v6:${expandIpv6Prefix64(s)}`;
  return s;
}

/** Check whether an IP is new for this account in kv_store, recording it when unseen. */
export async function checkAndRecordLoginIp(env, username, rawIp, device, nowIso = new Date().toISOString()) {
  const ipKey = normalizeLoginIpKey(rawIp);
  if (!ipKey) return { isNew: true, ipKey: "" };
  const userKey = String(username || "").trim().toLowerCase() || "unknown";
  try {
    const db = getDb(env);
    let known = {};
    const { rows } = await db.execute({
      sql: "SELECT value FROM kv_store WHERE key = ? LIMIT 1",
      args: [KNOWN_IPS_KV_KEY],
    });
    if (rows[0]?.value) {
      const parsed = JSON.parse(String(rows[0].value));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) known = parsed;
    }
    const userMap =
      known[userKey] && typeof known[userKey] === "object" && !Array.isArray(known[userKey]) ? known[userKey] : {};
    if (userMap[ipKey]) {
      return { isNew: false, ipKey };
    }
    userMap[ipKey] = { first_seen: nowIso, last_seen: nowIso, ip: String(rawIp || ""), device: String(device || "") };
    const entries = Object.entries(userMap)
      .sort((a, b) => String(b[1]?.last_seen || "").localeCompare(String(a[1]?.last_seen || "")))
      .slice(0, MAX_KNOWN_IPS_PER_USER);
    known[userKey] = Object.fromEntries(entries);
    await db.execute({
      sql: "INSERT OR REPLACE INTO kv_store (key, value) VALUES (?, ?)",
      args: [KNOWN_IPS_KV_KEY, JSON.stringify(known)],
    });
    return { isNew: true, ipKey };
  } catch (err) {
    console.error("Known login IP check failed:", err);
    return { isNew: true, ipKey };
  }
}

/** Send the group a Telegram alert only when a web login comes from an unfamiliar IP address. */
export async function notifyLogin(env, request, username, role, { sendFn = sendTelegramMessage } = {}) {
  const ip = request.headers.get("cf-connecting-ip") || "-";
  const userAgent = request.headers.get("user-agent") || "";
  const device = describeUserAgent(userAgent);
  const nowIso = new Date().toISOString();
  const { isNew, ipKey } = await checkAndRecordLoginIp(env, username, ip, device, nowIso);
  if (!isNew) return { alerted: false, ipKey };

  const locationParts = [request.cf?.city, request.cf?.country].filter(Boolean);
  const locationLine = locationParts.length ? `\n📍 Vị trí: ${escapeTelegramHtml(locationParts.join(", "))}` : "";
  const msg =
    `⚠️ <b>ĐĂNG NHẬP WEB TỪ ĐỊA CHỈ LẠ</b>\n\n` +
    `👤 Tài khoản: <b>${escapeTelegramHtml(username)}</b> (${escapeTelegramHtml(role)})\n` +
    `🕒 Thời gian: ${formatTokyoTime(nowIso)}\n` +
    `🌐 IP: <code>${escapeTelegramHtml(ip)}</code>${locationLine}\n` +
    `💻 Thiết bị: ${escapeTelegramHtml(device)}`;
  const chatId = env.NOTIFICATION_GROUP_CHAT_ID || env.TELEGRAM_CHAT_ID;
  await sendFn(env, msg, chatId);
  return { alerted: true, ipKey };
}
