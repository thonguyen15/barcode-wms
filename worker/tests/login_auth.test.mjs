import test from "node:test";
import assert from "node:assert/strict";
import { createSession, readSession, SESSION_MAX_AGE_MS, SESSION_MAX_AGE_SECONDS } from "../src/auth.mjs";
import { normalizeLoginIpKey, notifyLogin } from "../src/login_notify.mjs";

function makeKvEnv() {
  const store = new Map();
  const db = {
    async execute(stmt) {
      const sql = typeof stmt === "string" ? stmt : stmt.sql;
      const args = typeof stmt === "string" ? [] : stmt.args || [];
      if (/SELECT value FROM kv_store/i.test(sql)) {
        const val = store.get(args[0]);
        return { rows: val !== undefined ? [{ value: val }] : [] };
      }
      if (/INSERT OR REPLACE INTO kv_store/i.test(sql)) {
        store.set(args[0], args[1]);
        return { rows: [], rowsAffected: 1 };
      }
      return { rows: [] };
    },
  };
  return { __DB_CLIENT: db, NOTIFICATION_GROUP_CHAT_ID: "-100123", store };
}

function makeReq(ip, ua = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Safari/604.1", cf = {}) {
  return {
    headers: new Headers({ "cf-connecting-ip": ip, "user-agent": ua }),
    cf,
  };
}

test("session cookie TTL is 7 days and expires after 7 days", async () => {
  assert.equal(SESSION_MAX_AGE_SECONDS, 7 * 24 * 60 * 60);
  assert.equal(SESSION_MAX_AGE_MS, 7 * 24 * 60 * 60 * 1000);

  const secret = "test-secret-key";
  const t0 = Date.parse("2026-12-01T00:00:00Z");
  const token = await createSession("tho", secret, t0);

  const beforeExpiry = await readSession(token, secret, t0 + SESSION_MAX_AGE_MS - 1000);
  assert.equal(beforeExpiry?.u, "tho");

  const afterExpiry = await readSession(token, secret, t0 + SESSION_MAX_AGE_MS + 1000);
  assert.equal(afterExpiry, null);
});

test("normalizeLoginIpKey handles IPv4, IPv4-mapped IPv6, IPv6 /64 prefix, and empty inputs", () => {
  assert.equal(normalizeLoginIpKey("126.158.10.22"), "126.158.10.22");
  assert.equal(normalizeLoginIpKey("::ffff:126.158.10.22"), "126.158.10.22");
  assert.equal(
    normalizeLoginIpKey("2400:4050:9a20:1100:aaaa:bbbb:cccc:1111"),
    normalizeLoginIpKey("2400:4050:9a20:1100:9999:8888:7777:2222"),
  );
  assert.notEqual(
    normalizeLoginIpKey("2400:4050:9a20:1100::1"),
    normalizeLoginIpKey("2400:4050:9a20:2200::1"),
  );
  assert.equal(normalizeLoginIpKey("-"), "");
  assert.equal(normalizeLoginIpKey(""), "");
});

test("notifyLogin alerts only for unfamiliar IPs per account and suppresses known IPs", async () => {
  const env = makeKvEnv();
  const sent = [];
  const sendFn = async (_e, msg, chatId) => {
    sent.push({ msg, chatId });
  };

  const r1 = await notifyLogin(env, makeReq("126.158.10.22", undefined, { city: "Tokyo", country: "JP" }), "tho", "admin", { sendFn });
  assert.equal(r1.alerted, true);
  assert.equal(sent.length, 1);
  assert.ok(sent[0].msg.includes("ĐỊA CHỈ LẠ"));
  assert.ok(sent[0].msg.includes("126.158.10.22"));
  assert.ok(sent[0].msg.includes("Tokyo, JP"));

  const r2 = await notifyLogin(env, makeReq("126.158.10.22"), "tho", "admin", { sendFn });
  assert.equal(r2.alerted, false);
  assert.equal(sent.length, 1);

  const r3 = await notifyLogin(env, makeReq("2400:4050:9a20:1100::1234"), "tho", "admin", { sendFn });
  assert.equal(r3.alerted, true);
  assert.equal(sent.length, 2);

  const r4 = await notifyLogin(env, makeReq("2400:4050:9a20:1100::9999"), "tho", "admin", { sendFn });
  assert.equal(r4.alerted, false);
  assert.equal(sent.length, 2);

  const r5 = await notifyLogin(env, makeReq("126.158.10.22"), "staff", "staff", { sendFn });
  assert.equal(r5.alerted, true);
  assert.equal(sent.length, 3);
});
