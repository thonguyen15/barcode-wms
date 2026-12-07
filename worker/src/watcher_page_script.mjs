/** Client-side script embedded into the watcher admin page. */
export const WATCHER_PAGE_SCRIPT = `
const $ = (id) => document.getElementById(id);
let toastTimer;
function toast(text) {
  const el = $("toast");
  el.textContent = text;
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), 3000);
}
async function api(path, options) {
  const res = await fetch(path, options);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || data.description || \`HTTP \${res.status}\`);
  return data;
}
function thumbUrl(itemId) {
  if (!/^m\\d+$/.test(itemId || "")) return null;
  return \`https://static.mercdn.net/thumb/item/webp/\${itemId.slice(1)}_1.jpg\`;
}
function sellerProfileUrl(sellerId) {
  if (/^\\d+$/.test(sellerId || "")) return \`https://jp.mercari.com/user/profile/\${sellerId}\`;
  return \`https://jp.mercari.com/shops/profile/\${sellerId}\`;
}
function ago(iso) {
  if (!iso) return "—";
  const s = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  if (s < 60) return \`\${s} giây trước\`;
  if (s < 3600) return \`\${Math.floor(s / 60)} phút trước\`;
  if (s < 86400) return \`\${Math.floor(s / 3600)} giờ trước\`;
  return \`\${Math.floor(s / 86400)} ngày trước\`;
}
function esc(text) {
  const div = document.createElement("div");
  div.textContent = text == null ? "" : String(text);
  return div.innerHTML.replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}
async function loadStatus() {
  try {
    const data = await api("/api/watcher/status");
    const cards = [
      { k: "Đã alert hôm nay", v: data.alertedToday },
      { k: "Budget dùng trong phút", v: data.budgetUsedLastMinute },
      { k: "Lỗi Telegram", v: data.telegramLastError ? "có" : "không", bad: Boolean(data.telegramLastError), title: data.telegramLastError || "" },
    ];
    $("statusCards").innerHTML = cards.map((c) =>
      \`<div class="stat"><div class="v\${c.bad ? " bad" : ""}"\${c.title ? \` title="\${esc(c.title)}"\` : ""}>\${esc(c.v)}</div><div class="k">\${esc(c.k)}</div></div>\`
    ).join("");
    $("statusCards").dataset.updatedAt = data.updatedAt || "";
  } catch (err) {
    $("statusCards").innerHTML = \`<div class="stat"><div class="v bad">—</div><div class="k">\${esc(err.message)}</div></div>\`;
  }
}
async function loadSettings() {
  const s = await api("/api/watcher/settings");
  $("botToken").placeholder = s.botTokenSet ? \`\${s.botTokenMasked} (bỏ trống để giữ)\` : "chưa có";
  $("groqApiKey").placeholder = s.groqApiKeySet ? \`\${s.groqApiKeyMasked} (bỏ trống để giữ)\` : "gsk_... (chưa bật)";
  $("alertChatId").value = s.alertChatId || "";
  $("adminUserIds").value = s.adminUserIds || "";
  $("vipGroupChatId").value = s.vipGroupChatId || "";
  $("profileCheckSellerIds").value = s.profileCheckSellerIds || "";
  $("profileCheckHour").value = s.profileCheckHour || "9";
  $("countryCode").value = s.countryCode || "";
  $("budgetPerMinute").value = s.budgetPerMinute || "";
  $("freshWindowMin").value = s.freshWindowMin || "";
  $("pollMinSec").value = s.pollMinSec || "";
  $("pollMaxSec").value = s.pollMaxSec || "";
  $("quietHoursStart").value = s.quietHoursStart || "";
  $("quietHoursEnd").value = s.quietHoursEnd || "";
  $("quietTimezone").value = s.quietTimezone || "";
  $("defectKeywords").value = s.defectKeywords || "";
  $("titleAbbreviations").value = s.titleAbbreviations || "";
}
$("settingsForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  try {
    const body = {
      alertChatId: $("alertChatId").value,
      adminUserIds: $("adminUserIds").value,
      vipGroupChatId: $("vipGroupChatId").value.trim(),
      profileCheckSellerIds: $("profileCheckSellerIds").value.trim(),
      profileCheckHour: $("profileCheckHour").value.trim(),
      countryCode: $("countryCode").value,
      budgetPerMinute: $("budgetPerMinute").value,
      freshWindowMin: $("freshWindowMin").value,
      pollMinSec: $("pollMinSec").value,
      pollMaxSec: $("pollMaxSec").value,
      quietHoursStart: $("quietHoursStart").value,
      quietHoursEnd: $("quietHoursEnd").value,
      quietTimezone: $("quietTimezone").value,
      defectKeywords: $("defectKeywords").value,
      titleAbbreviations: $("titleAbbreviations").value,
    };
    if ($("botToken").value) body.botToken = $("botToken").value;
    if ($("groqApiKey").value.trim()) body.groqApiKey = $("groqApiKey").value.trim();
    const s = await api("/api/watcher/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    $("botToken").value = "";
    $("botToken").placeholder = s.botTokenSet ? \`\${s.botTokenMasked} (bỏ trống để giữ)\` : "chưa có";
    $("groqApiKey").value = "";
    $("groqApiKey").placeholder = s.groqApiKeySet ? \`\${s.groqApiKeyMasked} (bỏ trống để giữ)\` : "gsk_... (chưa bật)";
    $("settingsMsg").textContent = "";
    toast("Đã lưu cấu hình");
  } catch (err) {
    $("settingsMsg").textContent = err.message;
  }
});
$("testBtn").addEventListener("click", async () => {
  $("testBtn").disabled = true;
  try {
    const r = await api("/api/watcher/settings/test", { method: "POST" });
    toast(r.ok ? \`Đã gửi: \${r.description || "ok"}\` : \`Lỗi: \${r.description || "không rõ"}\`);
  } catch (err) {
    toast(\`Lỗi: \${err.message}\`);
  } finally {
    $("testBtn").disabled = false;
  }
});
function summarize(paramsJson) {
  try {
    const p = JSON.parse(paramsJson);
    const parts = [p.keyword];
    if (Number(p.priceMin) > 0 || Number(p.priceMax) > 0) {
      parts.push(\`\${Number(p.priceMin) || 0}–\${Number(p.priceMax) || 0} JPY\`);
    }
    return parts.join(" · ");
  } catch {
    return "";
  }
}
async function loadWatches() {
  const data = await api("/api/watcher/watches");
  $("watchesBody").innerHTML = data.rows.map((w) => \`
    <tr>
      <td>\${esc(w.id)}</td>
      <td>\${esc(w.name)}</td>
      <td>
        <div>\${esc(summarize(w.paramsJson))}</div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:6px;align-items:center">
          <input type="text" data-inc="\${esc(w.id)}" value="\${esc(w.includeKeywords || "")}" placeholder="Lọc: kw1, kw2" style="width:150px;padding:4px 6px;font-size:12px">
          <input type="text" data-exc="\${esc(w.id)}" value="\${esc(w.excludeKeywords || "")}" placeholder="Loại trừ: kw1, kw2" style="width:150px;padding:4px 6px;font-size:12px">
          <button type="button" class="ghost" data-save-filter="\${esc(w.id)}" style="padding:4px 10px;font-size:12px">Lưu lọc</button>
        </div>
        <textarea data-price-rules="\${esc(w.id)}" placeholder="Luật giá: ipad 9 < 30000&#10;ipad 8 < 20000" style="margin-top:6px;min-height:48px;font-size:12px;padding:4px 6px">\${esc(w.priceRules || "")}</textarea>
      </td>
      <td><label class="switch"><input type="checkbox" data-id="\${esc(w.id)}" \${w.enabled ? "checked" : ""}><span class="slider"></span></label></td>
      <td>\${esc(w.intervalSec)}</td>
      <td>\${esc(ago(w.lastRunAt))}</td>
      <td class="err">\${esc(w.lastError || "")}</td>
      <td><button class="danger" data-del="\${esc(w.id)}">Xóa</button></td>
    </tr>\`).join("");
}
$("watchesBody").addEventListener("change", async (e) => {
  if (!e.target.matches("input[type=checkbox]")) return;
  try {
    await api(\`/api/watcher/watches/\${e.target.dataset.id}\`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: e.target.checked }),
    });
    toast("Đã cập nhật");
  } catch (err) {
    toast(\`Lỗi: \${err.message}\`);
    e.target.checked = !e.target.checked;
  }
});
$("watchesBody").addEventListener("click", async (e) => {
  const saveId = e.target.dataset && e.target.dataset.saveFilter;
  if (saveId) {
    const incEl = $("watchesBody").querySelector(\`input[data-inc="\${saveId}"]\`);
    const excEl = $("watchesBody").querySelector(\`input[data-exc="\${saveId}"]\`);
    const priceEl = $("watchesBody").querySelector(\`textarea[data-price-rules="\${saveId}"]\`);
    try {
      await api(\`/api/watcher/watches/\${saveId}\`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          includeKeywords: incEl ? incEl.value.trim() : "",
          excludeKeywords: excEl ? excEl.value.trim() : "",
          priceRules: priceEl ? priceEl.value.trim() : "",
        }),
      });
      toast("Đã lưu bộ lọc keyword & giá");
    } catch (err) {
      toast(\`Lỗi: \${err.message}\`);
    }
    return;
  }
  const id = e.target.dataset && e.target.dataset.del;
  if (!id) return;
  if (!confirm(\`Xóa watch #\${id}?\`)) return;
  try {
    await api(\`/api/watcher/watches/\${id}\`, { method: "DELETE" });
    toast("Đã xóa");
    loadWatches();
  } catch (err) {
    toast(\`Lỗi: \${err.message}\`);
  }
});
$("addForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  try {
    await api("/api/watcher/watches", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        url: $("watchUrl").value.trim(),
        includeKeywords: $("watchInclude").value.trim(),
        excludeKeywords: $("watchExclude").value.trim(),
        priceRules: $("watchPriceRules").value.trim(),
      }),
    });
    $("watchUrl").value = "";
    $("watchInclude").value = "";
    $("watchExclude").value = "";
    $("watchPriceRules").value = "";
    toast("Đã thêm watch");
    loadWatches();
  } catch (err) {
    toast(\`Lỗi: \${err.message}\`);
  }
});
let cachedSellers = { blocked: [], vip: [] };
function renderSellers() {
  const q = ($("sellerSearch").value || "").trim().toLowerCase();
  const filterRows = (rows) =>
    q ? rows.filter((r) => r.sellerId.toLowerCase().includes(q) || (r.itemId || "").toLowerCase().includes(q)) : rows;
  const blocked = filterRows(cachedSellers.blocked);
  const vip = filterRows(cachedSellers.vip);
  $("blockedCount").textContent = String(cachedSellers.blocked.length);
  $("vipCount").textContent = String(cachedSellers.vip.length);
  $("blockedBody").innerHTML = blocked.map((r) => \`
    <tr>
      <td><a href="\${esc(sellerProfileUrl(r.sellerId))}" target="_blank" rel="noopener" style="color:#7ab8ff">\${esc(r.sellerId)}</a></td>
      <td class="muted">\${esc(ago(r.at))}</td>
      <td><button class="ghost" data-unblock="\${esc(r.sellerId)}" style="padding:4px 10px;font-size:12px">Bỏ block</button></td>
    </tr>\`).join("") || \`<tr><td colspan="3" class="muted">Trống</td></tr>\`;
  $("vipBody").innerHTML = vip.map((r) => \`
    <tr>
      <td><a href="\${esc(sellerProfileUrl(r.sellerId))}" target="_blank" rel="noopener" style="color:#7ab8ff">\${esc(r.sellerId)}</a></td>
      <td class="muted">\${esc(ago(r.at))}</td>
      <td><button class="danger" data-unvip="\${esc(r.sellerId)}" style="padding:4px 10px;font-size:12px">Xóa VIP</button></td>
    </tr>\`).join("") || \`<tr><td colspan="3" class="muted">Trống</td></tr>\`;
}
async function loadSellers() {
  cachedSellers = await api("/api/watcher/sellers");
  renderSellers();
}
$("sellerSearch").addEventListener("input", () => {
  if ($("sellerSearch").value.trim()) {
    $("blockedBox").open = true;
    $("vipBox").open = true;
  }
  renderSellers();
});
$("addBlockedForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  try {
    await api("/api/watcher/sellers/blocked", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sellerId: $("blockedInput").value.trim() }),
    });
    $("blockedInput").value = "";
    toast("Đã thêm vào Block list");
    loadSellers();
  } catch (err) {
    toast(\`Lỗi: \${err.message}\`);
  }
});
$("addVipForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  try {
    await api("/api/watcher/sellers/vip", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sellerId: $("vipInput").value.trim() }),
    });
    $("vipInput").value = "";
    toast("Đã thêm vào VIP list");
    loadSellers();
  } catch (err) {
    toast(\`Lỗi: \${err.message}\`);
  }
});
$("blockedBody").addEventListener("click", async (e) => {
  const id = e.target.dataset && e.target.dataset.unblock;
  if (!id) return;
  try {
    await api(\`/api/watcher/sellers/blocked/\${encodeURIComponent(id)}\`, { method: "DELETE" });
    toast("Đã bỏ block");
    loadSellers();
  } catch (err) {
    toast(\`Lỗi: \${err.message}\`);
  }
});
$("vipBody").addEventListener("click", async (e) => {
  const id = e.target.dataset && e.target.dataset.unvip;
  if (!id) return;
  try {
    await api(\`/api/watcher/sellers/vip/\${encodeURIComponent(id)}\`, { method: "DELETE" });
    toast("Đã xóa VIP seller");
    loadSellers();
  } catch (err) {
    toast(\`Lỗi: \${err.message}\`);
  }
});
let lastAlertsJson = "";
async function loadAlerts() {
  const data = await api("/api/watcher/alerts?limit=50");
  const json = JSON.stringify(data.rows);
  if (json === lastAlertsJson) return;
  lastAlertsJson = json;
  $("alertsCard").innerHTML = data.rows.map((a) => {
    const src = thumbUrl(a.itemId);
    const media = src
      ? \`<img src="\${esc(src)}" alt="" loading="lazy">\`
      : \`<div style="width:64px;height:64px;border-radius:8px;background:#232a36"></div>\`;
    return \`<div class="alert">\${media}
      <div class="a-name"><a href="\${esc(a.itemUrl)}" target="_blank" rel="noopener">\${esc(a.name || a.itemId)}</a>
      <div class="muted">\${esc(a.price || "")} · \${esc(a.mode || "")} · \${esc(a.sentAt)}</div></div></div>\`;
  }).join("") || \`<p class="muted">Chưa có alert nào.</p>\`;
}
async function refreshAll() {
  await Promise.all([loadStatus(), loadWatches(), loadSellers(), loadAlerts()]);
}
(async () => {
  try {
    await loadSettings();
    await refreshAll();
  } catch (err) {
    toast(\`Lỗi: \${err.message}\`);
  }
  setInterval(loadStatus, 5000);
  setInterval(loadAlerts, 5000);
})();
`;
