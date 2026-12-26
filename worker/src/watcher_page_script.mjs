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
function sellerProfileUrl(sellerId) {
  if (/^\\d+$/.test(sellerId || "")) return \`https://jp.mercari.com/user/profile/\${sellerId}\`;
  return \`https://jp.mercari.com/shops/profile/\${sellerId}\`;
}
function fmtExactTime(ms) {
  if (!ms || !Number.isFinite(ms)) return "—";
  const d = new Date(ms), p = (n) => String(n).padStart(2, "0");
  return \`\${p(d.getHours())}:\${p(d.getMinutes())}:\${p(d.getSeconds())} \${p(d.getDate())}/\${p(d.getMonth() + 1)}/\${d.getFullYear()}\`;
}
function fmtDiffSec(a, b) { return a && b && Number.isFinite(a) && Number.isFinite(b) ? \` (+\${((b - a) / 1000).toFixed(1)}s)\` : ""; }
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
      { k: "Trạng thái quét", v: data.paused ? "⏸ Đang nghỉ" : "▶ Đang chạy", bad: Boolean(data.paused) },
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
  $("minBatteryPercent").value = s.minBatteryPercent ?? "80";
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
      minBatteryPercent: $("minBatteryPercent").value.trim(),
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
$("checkProfileBtn").addEventListener("click", async () => {
  $("checkProfileBtn").disabled = true;
  toast("⏳ Đang check profile & đối chiếu kho DB...");
  try {
    const r = await api("/api/watcher/profile-check", { method: "POST" });
    const list = r.results || [];
    const unshipped = list.reduce((a, x) => a + (x.unshipped?.length || 0), 0);
    const updated = list.reduce((a, x) => a + (x.inventorySync?.updated?.length || 0), 0);
    toast(\`✅ Đã check \${list.length} profile · \${unshipped} chưa ship · +\${updated} IN_STOCK (đã gửi Telegram)\`);
  } catch (err) {
    toast(\`Lỗi: \${err.message}\`);
  } finally {
    $("checkProfileBtn").disabled = false;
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
  const sel = $("testFilterWatch");
  if (sel) {
    const prev = sel.value || "0";
    sel.innerHTML = \`<option value="0">Bảng giá trần chung</option>\` +
      data.rows.map((w) => \`<option value="\${esc(w.id)}">#\${esc(w.id)} \${esc(w.name)}</option>\`).join("");
    sel.value = prev;
  }
  $("watchesBody").innerHTML = data.rows.map((w) => \`
    <tr>
      <td>\${esc(w.id)}</td>
      <td>\${esc(w.name)}</td>
      <td>
        <div>\${esc(summarize(w.paramsJson))}</div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:6px;align-items:center">
          <input type="text" data-inc="\${esc(w.id)}" value="\${esc(w.includeKeywords || "")}" placeholder="Lọc: kw1, kw2" style="width:150px;padding:4px 6px;font-size:12px">
          <input type="text" data-exc="\${esc(w.id)}" value="\${esc(w.excludeKeywords || "")}" placeholder="Loại trừ: kw1, kw2" style="width:150px;padding:4px 6px;font-size:12px">
          <button type="button" class="ghost" data-save-filter="\${esc(w.id)}" style="padding:4px 10px;font-size:12px">Lưu lọc</button>
        </div>
      </td>
      <td><label class="switch"><input type="checkbox" data-id="\${esc(w.id)}" \${w.enabled ? "checked" : ""}><span class="slider"></span></label></td>
      <td>
        <div style="display:flex;gap:4px;align-items:center;flex-wrap:wrap">
          <input type="number" data-pmin="\${esc(w.id)}" value="\${w.pollMinSec || ""}" placeholder="Min" min="1" max="300" style="width:52px;padding:3px 5px;font-size:12px">
          <span class="muted">–</span>
          <input type="number" data-pmax="\${esc(w.id)}" value="\${w.pollMaxSec || ""}" placeholder="Max" min="1" max="600" style="width:52px;padding:3px 5px;font-size:12px">
          <button type="button" class="ghost" data-save-poll="\${esc(w.id)}" style="padding:3px 7px;font-size:11px">Lưu</button>
          <button type="button" class="ghost" data-fast-poll="\${esc(w.id)}" title="Đặt nhanh 1–4s ưu tiên" style="padding:3px 7px;font-size:11px;\${w.pollMinSec === 1 && w.pollMaxSec === 4 ? "background:#1e5638;color:#6ee7b7" : ""}">⚡1-4s</button>
        </div>
        <div class="muted" style="font-size:11px;margin-top:2px">\${w.pollMinSec && w.pollMaxSec ? \`Ưu tiên \${w.pollMinSec}–\${w.pollMaxSec}s\` : \`Chung (\${w.intervalSec}s)\`}</div>
      </td>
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
    try {
      await api(\`/api/watcher/watches/\${saveId}\`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          includeKeywords: incEl ? incEl.value.trim() : "",
          excludeKeywords: excEl ? excEl.value.trim() : "",
        }),
      });
      toast("Đã lưu bộ lọc keyword");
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
      }),
    });
    $("watchUrl").value = "";
    $("watchInclude").value = "";
    $("watchExclude").value = "";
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
let priceTableState = { modifiers: {}, rows: [] };
function renderPriceTable() {
  const m = priceTableState.modifiers || {};
  $("modGb128").value = m.gb128 ?? 3000;
  $("modGb256").value = m.gb256 ?? 5000;
  $("modGb512").value = m.gb512 ?? 10000;
  $("modGb1024").value = m.gb1024 ?? 15000;
  $("modCellular").value = m.cellular ?? 4000;
  const rows = priceTableState.rows || [];
  $("activePriceCount").textContent = String(rows.filter((r) => Number(r.maxPrice) > 0).length);
  const gbOpts = [0, 32, 64, 128, 256, 512];
  $("priceTableBody").innerHTML = rows.map((r, i) => \`
    <tr data-pt-id="\${esc(r.id || \`row-\${i + 1}\`)}">
      <td><input type="text" data-pt-label="\${i}" value="\${esc(r.label)}" style="width:190px;padding:5px 7px;font-size:13px"></td>
      <td><input type="text" data-pt-kw="\${i}" value="\${esc(r.keywords)}" style="width:240px;padding:5px 7px;font-size:12px"></td>
      <td>
        <select data-pt-gb="\${i}" style="background:#0f1218;border:1px solid #2b3444;color:#e2e6ee;border-radius:6px;padding:5px 6px;font-size:13px">
          \${gbOpts.map((g) => \`<option value="\${g}" \${Number(r.baseGb) === g ? "selected" : ""}>\${g === 0 ? "Không" : g + "GB"}</option>\`).join("")}
        </select>
      </td>
      <td><input type="number" data-pt-price="\${i}" value="\${Number(r.maxPrice) > 0 ? Number(r.maxPrice) : ""}" placeholder="Bỏ qua" min="0" step="1" style="width:140px;padding:5px 8px;font-size:13px;\${Number(r.maxPrice) > 0 ? "border-color:#2b7de9;color:#7ab8ff;font-weight:600" : ""}"></td>
      <td><button type="button" class="ghost" data-pt-del="\${i}" style="padding:4px 8px;font-size:12px">✕</button></td>
    </tr>\`).join("");
}
function collectPriceTableFromDom() {
  const rows = [];
  const trs = $("priceTableBody").querySelectorAll("tr");
  trs.forEach((tr, i) => {
    const id = tr.dataset.ptId || \`row-\${i + 1}\`;
    const label = tr.querySelector(\`[data-pt-label="\${i}"]\`)?.value.trim() || "";
    const keywords = tr.querySelector(\`[data-pt-kw="\${i}"]\`)?.value.trim() || "";
    const gbVal = tr.querySelector(\`[data-pt-gb="\${i}"]\`)?.value;
    const baseGb = gbVal !== undefined ? Number(gbVal) : 64;
    const maxPrice = Math.max(0, Number(tr.querySelector(\`[data-pt-price="\${i}"]\`)?.value) || 0);
    if (keywords) rows.push({ id, label, keywords, baseGb, maxPrice });
  });
  return {
    presetVersion: priceTableState.presetVersion || 4,
    modifiers: {
      gb128: Math.max(0, Number($("modGb128").value) || 0),
      gb256: Math.max(0, Number($("modGb256").value) || 0),
      gb512: Math.max(0, Number($("modGb512").value) || 0),
      gb1024: Math.max(0, Number($("modGb1024").value) || 0),
      cellular: Math.max(0, Number($("modCellular").value) || 0),
    },
    rows,
  };
}
async function loadPriceTable() {
  priceTableState = await api("/api/watcher/price-table");
  renderPriceTable();
}
$("addPriceRowBtn").addEventListener("click", () => {
  priceTableState = collectPriceTableFromDom();
  priceTableState.rows.push({ id: \`row-\${Date.now()}\`, label: "", keywords: "", baseGb: 64, maxPrice: 0 });
  renderPriceTable();
});
$("priceTableBody").addEventListener("click", (e) => {
  const idx = e.target.dataset && e.target.dataset.ptDel;
  if (idx === undefined) return;
  priceTableState = collectPriceTableFromDom();
  priceTableState.rows.splice(Number(idx), 1);
  renderPriceTable();
});
$("savePriceTableBtn").addEventListener("click", async () => {
  try {
    const payload = collectPriceTableFromDom();
    priceTableState = await api("/api/watcher/price-table", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    renderPriceTable();
    toast("Đã lưu Bảng giá trần");
  } catch (err) {
    toast(\`Lỗi: \${err.message}\`);
  }
});
$("testFilterForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const url = $("testFilterUrl").value.trim();
  if (!url) return;
  $("testFilterBtn").disabled = true;
  $("testFilterResult").innerHTML = \`<p class="muted">Đang kiểm tra...</p>\`;
  try {
    const r = await api("/api/watcher/test-filter", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url, watchId: Number($("testFilterWatch").value) || 0 }),
    });
    const badge = r.passed
      ? \`<span style="display:inline-block;padding:4px 10px;border-radius:6px;background:#164e31;color:#6ee7b7;font-weight:700">✅ TRUE — QUA BỘ LỌC (SẼ GỬI TELEGRAM)</span>\`
      : \`<span style="display:inline-block;padding:4px 10px;border-radius:6px;background:#5a2230;color:#ff9aae;font-weight:700">❌ FALSE — BỊ CHẶN</span>\`;
    const it = r.item || {};
    const meta = [
      \`¥\${Number(it.price || 0).toLocaleString("ja-JP")}\`,
      it.batteryPercent !== null && it.batteryPercent !== undefined
        ? \`🔋\${it.batteryUnder ? "<" : ""}\${it.batteryPercent}%\`
        : "",
      it.modelCode ? \`🔎\${it.modelCode}\` : "",
      it.storage ? \`💾\${it.storage}\` : "",
      it.isCellular ? "📶Cellular" : "",
      it.defects && it.defects.length ? \`⚠️\${it.defects.join(", ")}\` : "",
    ].filter(Boolean).join(" · ");
    const steps = (r.checks || []).map((ck) =>
      \`<li style="margin:4px 0;color:\${ck.ok ? "#a7f3d0" : "#ff9aae"}">\${ck.ok ? "✅" : "❌"} <b>\${esc(ck.step)}:</b> \${esc(ck.detail)}</li>\`
    ).join("");
    const h = r.history || {};
    const cMs = h.createdUnix ? Number(h.createdUnix) * 1000 : 0, uMs = h.updatedUnix ? Number(h.updatedUnix) * 1000 : 0;
    const sMs = h.firstSeenAt ? Date.parse(h.firstSeenAt) : 0, tMs = h.sentAt ? Date.parse(h.sentAt) : 0;
    const tgState = h.sentToTelegram
      ? \`<span style="color:#6ee7b7;font-weight:600">✅ ĐÃ GỬI TELEGRAM</span> (Watch #\${esc(h.watchId ?? "—")} · \${esc(h.alertMode)} · giá ¥\${Number(h.alertPrice || 0).toLocaleString("ja-JP")})\`
      : h.alertMode === "filtered"
        ? \`<span class="badge-filtered">🚫 CHƯA GỬI (filtered)</span> (Watch #\${esc(h.watchId ?? "—")} · giá ¥\${Number(h.alertPrice || h.firstSeenPrice || 0).toLocaleString("ja-JP")}\${h.filterReason ? \` · \${esc(formatFilterReason(h.filterReason))}\` : ""})\`
        : h.seen
          ? \`<span style="color:#ffd27d;font-weight:600">👀 Đã thấy nhưng chưa gửi</span> (Watch #\${esc(h.watchId ?? "—")})\`
          : \`<span class="muted">⚪ Chưa từng được hệ thống quét thấy</span>\`;
    const soldLine = it.status && it.status !== "on_sale" && uMs ? \`<div>🏷 <b>Cập nhật/Sold (\${esc(it.status)}):</b> \${esc(fmtExactTime(uMs))}\${esc(fmtDiffSec(cMs, uMs))}</div>\` : "";
    const tgTimeLine = h.sentToTelegram && tMs ? \`<div>📨 <b>Gửi lên Telegram:</b> \${esc(fmtExactTime(tMs))}\${esc(fmtDiffSec(cMs, tMs))}</div>\` : tMs ? \`<div>⏱ <b>Xử lý lọc lúc:</b> \${esc(fmtExactTime(tMs))}\${esc(fmtDiffSec(cMs, tMs))}</div>\` : "";
    const seenLine = sMs ? \`<div>👀 <b>Bot thấy lần đầu:</b> \${esc(fmtExactTime(sMs))}\${esc(fmtDiffSec(cMs, sMs))}</div>\` : "";
    $("testFilterResult").innerHTML = \`
      <div style="padding:12px;border-radius:8px;background:#0f1218;border:1px solid #232a36">
        <div style="margin-bottom:8px">\${badge}</div>
        <div style="font-size:13px;margin-bottom:4px"><b>\${esc(it.shortName || it.name)}</b> <span class="muted">(\${esc(meta)})</span></div>
        <div class="muted" style="font-size:12px;margin-bottom:8px">Gốc: \${esc(it.name)}</div>
        <div style="font-size:12.5px;line-height:1.6;padding:8px 10px;margin-bottom:8px;border-radius:6px;background:#161b24;border:1px solid #232a36">
          <div>📡 <b>Telegram:</b> \${tgState}</div>
          <div>🕒 <b>Đăng bán Mercari:</b> \${esc(fmtExactTime(cMs))}</div>
          \${seenLine}\${tgTimeLine}\${soldLine}
        </div>
        <ul style="margin:0;padding-left:18px;font-size:13px">\${steps}</ul>
      </div>\`;
  } catch (err) {
    $("testFilterResult").innerHTML = \`<p class="err">Lỗi: \${esc(err.message)}</p>\`;
  } finally {
    $("testFilterBtn").disabled = false;
  }
});
async function refreshAll() {
  await Promise.all([loadStatus(), loadWatches(), loadPriceTable(), loadSellers(), loadReports(), loadAlerts()]);
}
(async () => {
  bindReportEvents();
  try {
    await loadSettings();
    await refreshAll();
  } catch (err) {
    toast(\`Lỗi: \${err.message}\`);
  }
  setInterval(() => { if (!document.hidden) loadStatus(); }, 15000);
  setInterval(() => { if (!document.hidden) loadAlerts(); }, 15000);
})();
`;
