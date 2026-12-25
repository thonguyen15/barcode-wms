/** Client-side script for rendering the Watcher Effectiveness analytics section. */
export const WATCHER_EFFECTIVENESS_SCRIPT = `
let effData = null;
let effTab = "sent";

function fmtYen(n) {
  const num = Math.round(Number(n || 0));
  return (num < 0 ? "-¥" : "¥") + Math.abs(num).toLocaleString("ja-JP");
}

function renderEffList() {
  const body = $("effTableBody");
  if (!body || !effData) return;
  const rows = effData[effTab] || [];
  if (!rows.length) {
    body.innerHTML = '<tr><td colspan="6" class="muted" style="text-align:center;padding:16px">Không có đơn nào trong nhóm này.</td></tr>';
    return;
  }
  body.innerHTML = rows.map((r) => {
    let extra = "";
    if (effTab === "sent") {
      const lag = r.lagSec !== null && r.lagSec !== undefined ? \` · +\${r.lagSec}s\` : "";
      extra = \`<span class="badge-sent">\${esc(r.watchName)}</span><span class="muted">\${esc(lag)}</span>\`;
    } else if (effTab === "filtered") {
      extra = \`<span class="badge-filtered">\${esc(r.watchName)}</span> <span class="filter-reason" style="display:inline">\${esc(formatFilterReason(r.reason))}</span>\`;
    } else if (effTab === "seenOnly") {
      extra = \`<span class="muted">\${esc(r.watchName)} · thấy lúc ¥\${Number(r.seenPrice || 0).toLocaleString("ja-JP")}</span>\`;
    } else {
      extra = \`<span class="muted">\${esc(r.category || "Chưa phân loại")}</span>\`;
    }
    const profitColor = r.profit >= 0 ? "#4ce08a" : "#ff9aae";
    const testBtn = /^m\\d+$/i.test(r.code || "")
      ? \` <button type="button" class="ghost" data-test-code="\${esc(r.code)}" title="Đưa vào Test Bộ Lọc" style="padding:2px 6px;font-size:11px;margin-left:4px">🧪</button>\`
      : "";
    return \`<tr>
      <td style="white-space:nowrap">\${esc(r.date || "-")}</td>
      <td style="white-space:nowrap"><a href="\${esc(r.url)}" target="_blank" rel="noopener" style="color:#7ab8ff;font-family:monospace">\${esc(r.code)}</a>\${testBtn}</td>
      <td style="max-width:300px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="\${esc(r.title)}">\${esc(r.title)}</td>
      <td style="white-space:nowrap">\${fmtYen(r.buyPrice)}</td>
      <td style="white-space:nowrap;color:\${profitColor};font-weight:600">\${fmtYen(r.profit)}</td>
      <td>\${extra}</td>
    </tr>\`;
  }).join("");
}

function setEffTab(tab) {
  effTab = tab;
  document.querySelectorAll("[data-eff-tab]").forEach((btn) => {
    const active = btn.getAttribute("data-eff-tab") === tab;
    btn.style.background = active ? "#1d5fd6" : "#232a36";
    btn.style.color = active ? "#fff" : "#c8d0dc";
  });
  renderEffList();
}

function renderEffSummary() {
  if (!effData) return;
  const s = effData.summary;
  $("effCards").innerHTML = \`
    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:10px;margin-bottom:14px">
      <div style="background:#0f1218;border:1px solid #1e5638;border-radius:8px;padding:12px">
        <div class="muted" style="font-size:12px">✅ Trùng Telegram (Đã gửi)</div>
        <div style="font-size:22px;font-weight:700;color:#4ce08a;margin:4px 0">\${s.sentCount} / \${s.totalMercari} <span style="font-size:14px">(\${s.sentRate}%)</span></div>
        <div class="muted" style="font-size:12px">Lời ước tính: <b style="color:#4ce08a">\${fmtYen(s.sentProfit)}</b>\${s.avgLagSec !== null ? \` · TB \${s.avgLagSec}s\` : ""}</div>
      </div>
      <div style="background:#0f1218;border:1px solid #59441d;border-radius:8px;padding:12px">
        <div class="muted" style="font-size:12px">⚠️ Watcher thấy nhưng lọc chặn</div>
        <div style="font-size:22px;font-weight:700;color:#ffd27d;margin:4px 0">\${s.filteredCount} đơn</div>
        <div class="muted" style="font-size:12px">Lời ước tính: <b style="color:#ffd27d">\${fmtYen(s.filteredProfit)}</b></div>
      </div>
      <div style="background:#0f1218;border:1px solid #2b3444;border-radius:8px;padding:12px">
        <div class="muted" style="font-size:12px">👀 Tổng tỷ lệ Watcher quét thấy</div>
        <div style="font-size:22px;font-weight:700;color:#7ab8ff;margin:4px 0">\${s.caughtAnyCount} / \${s.totalMercari} <span style="font-size:14px">(\${s.caughtAnyRate}%)</span></div>
        <div class="muted" style="font-size:12px">Chỉ seen (không báo): \${s.seenOnlyCount} đơn</div>
      </div>
      <div style="background:#0f1218;border:1px solid #5a2230;border-radius:8px;padding:12px">
        <div class="muted" style="font-size:12px">❌ Chưa bắt được</div>
        <div style="font-size:22px;font-weight:700;color:#ff9aae;margin:4px 0">\${s.missedCount} đơn</div>
        <div class="muted" style="font-size:12px">Lời: \${fmtYen(s.missedProfit)} · Bỏ qua Yahoo: \${s.yahooSkipped}\${s.noLinkSkipped ? \` · Không link: \${s.noLinkSkipped}\` : ""}</div>
      </div>
    </div>
  \`;
  $("effCountSent").textContent = String(s.sentCount);
  $("effCountFiltered").textContent = String(s.filteredCount);
  $("effCountSeen").textContent = String(s.seenOnlyCount);
  $("effCountMissed").textContent = String(s.missedCount);
  $("effByWatchBody").innerHTML = (effData.byWatch || []).length
    ? effData.byWatch.map((w) => \`<tr>
        <td><b>\${esc(w.watchName)}</b></td>
        <td style="color:#4ce08a;font-weight:700">\${w.sentCount}</td>
        <td style="color:#ffd27d">\${w.filteredCount}</td>
        <td style="color:#4ce08a">\${fmtYen(w.sentProfit)}</td>
      </tr>\`).join("")
    : '<tr><td colspan="4" class="muted">Chưa có dữ liệu trùng theo Watch.</td></tr>';
  renderEffList();
}

async function loadEffectiveness(forceAll = false) {
  const monthInput = $("effMonth");
  if (forceAll && monthInput) monthInput.value = "";
  const month = monthInput ? monthInput.value : "";
  const meta = $("effMeta");
  if (meta) meta.textContent = "Đang đối chiếu đơn đã mua với log Telegram...";
  try {
    const qs = month ? \`?month=\${encodeURIComponent(month)}\` : "";
    const data = await api(\`/api/watcher/effectiveness\${qs}\`);
    effData = data;
    if (meta) {
      const s = data.summary;
      meta.textContent = month
        ? \`Tháng \${month} · \${s.totalMercari} bài Mercari (trùng Telegram: \${s.sentCount} = \${s.sentRate}%)\`
        : \`Từ \${s.since || "đầu"} · \${s.totalMercari} bài Mercari (trùng Telegram: \${s.sentCount} = \${s.sentRate}%)\`;
    }
    renderEffSummary();
  } catch (err) {
    if (meta) meta.textContent = "Lỗi tải thống kê: " + err.message;
  }
}

function initEffectivenessWidget() {
  const now = new Date();
  const ym = \`\${now.getFullYear()}-\${String(now.getMonth() + 1).padStart(2, "0")}\`;
  if ($("effMonth") && !$("effMonth").value) $("effMonth").value = ym;
  if ($("effMonth")) $("effMonth").addEventListener("change", () => loadEffectiveness(false));
  if ($("effAllBtn")) $("effAllBtn").addEventListener("click", () => loadEffectiveness(true));
  if ($("effRefreshBtn")) $("effRefreshBtn").addEventListener("click", () => loadEffectiveness(false));
  document.querySelectorAll("[data-eff-tab]").forEach((btn) => {
    btn.addEventListener("click", () => setEffTab(btn.getAttribute("data-eff-tab")));
  });
  if ($("effTableBody")) {
    $("effTableBody").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-test-code]");
      if (!btn) return;
      const input = $("testFilterUrl");
      const form = $("testFilterForm");
      if (!input || !form) return;
      input.value = btn.getAttribute("data-test-code") || "";
      form.scrollIntoView({ behavior: "smooth", block: "center" });
      if (typeof form.requestSubmit === "function") form.requestSubmit();
      else form.dispatchEvent(new Event("submit", { cancelable: true }));
    });
  }
  setEffTab("sent");
  loadEffectiveness(false);
}
initEffectivenessWidget();
`;
