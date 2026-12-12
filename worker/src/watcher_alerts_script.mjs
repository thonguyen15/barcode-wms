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
`;
