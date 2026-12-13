/** Client-side script for rendering the 4-column Alerts board with filter reasons and thumbnails. */
export const WATCHER_ALERTS_SCRIPT = `
function thumbUrl(itemId) {
  if (!/^m\\d+$/.test(itemId || "")) return null;
  return \`https://static.mercdn.net/thumb/item/webp/\${itemId}_1.jpg\`;
}
function formatFilterReason(raw) {
  const r = String(raw || "").trim();
  if (!r) return "Bị chặn bởi bộ lọc";
  if (r === "blocked_seller") return "Người bán bị block";
  if (r.startsWith("low_battery:")) return \`Pin \${r.slice(12)}% < 80%\`;
  if (r.startsWith("excluded_keyword:")) return \`Loại trừ: \${r.slice(17)}\`;
  if (r.startsWith("missing_keyword:")) return \`Thiếu từ khóa: \${r.slice(16)}\`;
  if (r.startsWith("defect:")) return \`Lỗi: \${r.slice(7)}\`;
  const m = r.match(/^over_max_table:([^:]+):(\\d+)>(\\d+)$/);
  if (m) {
    return \`Giá ¥\${Number(m[2]).toLocaleString("ja-JP")} > trần \${m[1]} (¥\${Number(m[3]).toLocaleString("ja-JP")})\`;
  }
  return r;
}
function classifyAlertBucket(a) {
  const text = String(a.name || "").normalize("NFKC").toLowerCase();
  if (/magic\\s*keyboard|マジックキーボード|\\bmk\\b/.test(text)) return "mk";
  if (/apple\\s*watch|アップルウォッチ|\\baw\\b/.test(text) || Number(a.watchId) === 8 || Number(a.watchId) === 9) return "aw";
  if (/ipad|アイパッド/.test(text) || Number(a.watchId) === 13) return "ipad";
  if (/macbook|マックブック|\\bmba\\b|\\bmbp\\b/.test(text) || Number(a.watchId) === 6 || Number(a.watchId) === 15) return "macbook";
  return "other";
}
function renderAlertCard(a) {
  const src = thumbUrl(a.itemId);
  const media = src
    ? \`<img src="\${esc(src)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.style.visibility='hidden'">\`
    : \`<div class="a-ph"></div>\`;
  const mode = String(a.mode || "");
  const isFiltered = mode === "filtered" || mode.startsWith("filtered:");
  const reason = mode.startsWith("filtered:") ? mode.slice("filtered:".length) : "";
  const modeHtml = isFiltered
    ? \`<span class="badge-filtered">filtered</span>\`
    : \`<span class="badge-sent">\${esc(mode || "sent")}</span>\`;
  const reasonHtml = isFiltered
    ? \`<div class="filter-reason">\${esc(formatFilterReason(reason))}</div>\`
    : "";
  const priceText = a.price ? \`¥\${Number(a.price).toLocaleString("ja-JP")}\` : "";
  const timeText = a.sentAt ? fmtExactTime(Date.parse(a.sentAt)).slice(0, 8) : "";
  return \`<div class="alert">\${media}
    <div class="a-name">
      <a href="\${esc(a.itemUrl)}" target="_blank" rel="noopener">\${esc(a.name || a.itemId)}</a>
      <div class="a-meta"><b>\${esc(priceText)}</b> · \${modeHtml} · <span class="muted">\${esc(timeText)}</span></div>
      \${reasonHtml}
    </div></div>\`;
}
let lastAlertsJson = "";
async function loadAlerts() {
  const data = await api("/api/watcher/alerts?limit=120");
  const json = JSON.stringify(data.rows);
  if (json === lastAlertsJson) return;
  lastAlertsJson = json;
  const cols = [
    { key: "aw", title: "⌚ Apple Watch" },
    { key: "ipad", title: "📱 iPad" },
    { key: "macbook", title: "💻 MacBook" },
    { key: "mk", title: "⌨️ Magic Keyboard" },
  ];
  const buckets = { aw: [], ipad: [], macbook: [], mk: [], other: [] };
  for (const row of data.rows || []) {
    buckets[classifyAlertBucket(row)].push(row);
  }
  const gridHtml = \`<div class="alerts-grid">\${cols.map((c) => {
    const items = buckets[c.key];
    return \`<div class="alert-col">
      <h3>\${c.title} <span class="muted">(\${items.length})</span></h3>
      \${items.map(renderAlertCard).join("") || \`<p class="muted" style="font-size:12px">Chưa có bài nào.</p>\`}
    </div>\`;
  }).join("")}</div>\`;
  const otherHtml = buckets.other.length
    ? \`<div class="alert-col" style="margin-top:12px"><h3>📦 Khác <span class="muted">(\${buckets.other.length})</span></h3>\${buckets.other.map(renderAlertCard).join("")}</div>\`
    : "";
  $("alertsCard").innerHTML = gridHtml + otherHtml;
}
function renderReports(data) {
  const sugs = data.suggestions || [];
  const excs = data.globalExclude || [];
  $("reportPendingCount").textContent = String(sugs.length);
  $("globalExcludeCount").textContent = String(excs.length);
  if (sugs.length > 0 && !$("reportsBox").dataset.autoOpened) {
    $("reportsBox").open = true;
    $("reportsBox").dataset.autoOpened = "1";
  }
  $("reportSuggestionsBody").innerHTML = sugs.map((s) => \`
    <tr>
      <td><input type="text" data-rep-kw="\${esc(s.id)}" value="\${esc(s.keyword)}" style="width:160px;padding:4px 7px;font-size:13px"></td>
      <td style="font-size:12px">\${esc(s.reason || "")}</td>
      <td style="font-size:12px"><a href="https://jp.mercari.com/item/\${esc(s.itemId)}" target="_blank" rel="noopener" style="color:#7ab8ff">\${esc(s.itemName || s.itemId)}</a></td>
      <td style="white-space:nowrap">
        <button type="button" data-rep-approve="\${esc(s.id)}" style="padding:4px 10px;font-size:12px">✅ Duyệt</button>
        <button type="button" class="ghost" data-rep-reject="\${esc(s.id)}" style="padding:4px 8px;font-size:12px">✕</button>
      </td>
    </tr>\`).join("") || \`<tr><td colspan="4" class="muted">Chưa có gợi ý nào chờ duyệt.</td></tr>\`;
  $("globalExcludeTags").innerHTML = excs.map((kw) =>
    \`<span class="kw-tag">\${esc(kw)} <button type="button" data-del-gexc="\${esc(kw)}">✕</button></span>\`
  ).join("") || \`<span class="muted" style="font-size:12px">Chưa có từ khóa chặn chung nào.</span>\`;
}
async function loadReports() {
  const data = await api("/api/watcher/reports");
  renderReports(data);
}
function bindReportEvents() {
  $("reportSuggestionsBody").addEventListener("click", async (e) => {
    const approveId = e.target.dataset && e.target.dataset.repApprove;
    if (approveId) {
      const inp = $("reportSuggestionsBody").querySelector(\`input[data-rep-kw="\${approveId}"]\`);
      const keyword = inp ? inp.value.trim() : "";
      try {
        const res = await api("/api/watcher/reports/approve", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id: approveId, keyword }),
        });
        renderReports(res);
        toast(\`Đã duyệt chặn từ khóa: \${keyword}\`);
      } catch (err) {
        toast(\`Lỗi: \${err.message}\`);
      }
      return;
    }
    const rejectId = e.target.dataset && e.target.dataset.repReject;
    if (!rejectId) return;
    try {
      const res = await api("/api/watcher/reports/reject", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: rejectId }),
      });
      renderReports(res);
      toast("Đã bỏ qua gợi ý");
    } catch (err) {
      toast(\`Lỗi: \${err.message}\`);
    }
  });
  $("globalExcludeTags").addEventListener("click", async (e) => {
    const kw = e.target.dataset && e.target.dataset.delGexc;
    if (!kw) return;
    try {
      const res = await api("/api/watcher/reports/global-exclude", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ keyword: kw }),
      });
      renderReports(res);
      toast(\`Đã xóa từ khóa chặn: \${kw}\`);
    } catch (err) {
      toast(\`Lỗi: \${err.message}\`);
    }
  });
  $("addGlobalExcludeForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const kw = $("globalExcludeInput").value.trim();
    if (!kw) return;
    try {
      const res = await api("/api/watcher/reports/global-exclude", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ keyword: kw }),
      });
      $("globalExcludeInput").value = "";
      renderReports(res);
      toast("Đã thêm từ khóa chặn chung");
    } catch (err) {
      toast(\`Lỗi: \${err.message}\`);
    }
  });
}
`;
