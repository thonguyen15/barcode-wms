/** Client-side script for per-watch poll speed controls and spam seller pending-block review. */
export const WATCHER_PENDING_BLOCK_SCRIPT = `
function renderPendingBlocks(rows) {
  const list = Array.isArray(rows) ? rows : [];
  if ($("pendingBlockCount")) $("pendingBlockCount").textContent = String(list.length);
  if (list.length > 0 && $("pendingBlockBox")) $("pendingBlockBox").open = true;
  if (!$("pendingBlockBody")) return;
  $("pendingBlockBody").innerHTML = list.map((r) => {
    const itemsHtml = (r.sampleItems || []).slice(0, 5).map((it) => {
      const price = "¥" + Number(it.price || 0).toLocaleString("ja-JP");
      return \`<div style="font-size:11.5px;margin-bottom:2px"><a href="\${esc(it.url)}" target="_blank" rel="noopener" style="color:#7ab8ff">\${esc(it.id)}</a> · \${esc(price)} · \${esc((it.name || "").slice(0, 42))}</div>\`;
    }).join("");
    return \`<tr>
      <td style="white-space:nowrap"><a href="\${esc(sellerProfileUrl(r.sellerId))}" target="_blank" rel="noopener" style="color:#ff9aae;font-weight:600">\${esc(r.sellerId)}</a></td>
      <td style="white-space:nowrap"><b>\${esc(r.itemType)}</b><div class="muted" style="font-size:11px">\${esc(r.itemCount)} bài / 15p</div></td>
      <td>\${itemsHtml || '<span class="muted">—</span>'}</td>
      <td class="muted" style="white-space:nowrap">\${esc(ago(r.detectedAt))}</td>
      <td style="white-space:nowrap">
        <button type="button" class="danger" data-pb-approve="\${esc(r.sellerId)}" style="padding:4px 8px;font-size:12px">🚫 Block</button>
        <button type="button" class="ghost" data-pb-dismiss="\${esc(r.sellerId)}" style="padding:4px 8px;font-size:12px">Bỏ qua</button>
      </td>
    </tr>\`;
  }).join("") || '<tr><td colspan="5" class="muted">Chưa có người bán nào chờ duyệt block.</td></tr>';
}

async function loadPendingBlocks() {
  try {
    const data = await api("/api/watcher/sellers/pending-block");
    renderPendingBlocks(data.rows || []);
  } catch {}
}

function initWatchSpeedAndPendingBlocks() {
  if ($("watchesBody")) {
    $("watchesBody").addEventListener("click", async (e) => {
      const savePollId = e.target.dataset && e.target.dataset.savePoll;
      if (savePollId) {
        const minEl = $("watchesBody").querySelector(\`input[data-pmin="\${savePollId}"]\`);
        const maxEl = $("watchesBody").querySelector(\`input[data-pmax="\${savePollId}"]\`);
        const minVal = minEl && minEl.value.trim() !== "" ? Number(minEl.value.trim()) : null;
        const maxVal = maxEl && maxEl.value.trim() !== "" ? Number(maxEl.value.trim()) : null;
        try {
          await api(\`/api/watcher/watches/\${savePollId}\`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ pollMinSec: minVal, pollMaxSec: maxVal }),
          });
          toast(minVal && maxVal ? \`Đã đặt tốc độ \${minVal}–\${maxVal}s cho Watch #\${savePollId}\` : \`Đã đưa Watch #\${savePollId} về tốc độ chung\`);
          loadWatches();
        } catch (err) {
          toast(\`Lỗi: \${err.message}\`);
        }
        return;
      }
      const fastPollId = e.target.dataset && e.target.dataset.fastPoll;
      if (fastPollId) {
        const minEl = $("watchesBody").querySelector(\`input[data-pmin="\${fastPollId}"]\`);
        const maxEl = $("watchesBody").querySelector(\`input[data-pmax="\${fastPollId}"]\`);
        const isAlreadyFast = minEl && maxEl && minEl.value === "1" && maxEl.value === "4";
        const body = isAlreadyFast ? { pollMinSec: null, pollMaxSec: null } : { pollMinSec: 1, pollMaxSec: 4 };
        try {
          await api(\`/api/watcher/watches/\${fastPollId}\`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          });
          toast(isAlreadyFast ? \`Đã tắt ưu tiên 1–4s cho Watch #\${fastPollId}\` : \`⚡ Đã bật ưu tiên 1–4s cho Watch #\${fastPollId}\`);
          loadWatches();
        } catch (err) {
          toast(\`Lỗi: \${err.message}\`);
        }
      }
    });
  }
  if ($("pendingBlockBody")) {
    $("pendingBlockBody").addEventListener("click", async (e) => {
      const approveId = e.target.dataset && e.target.dataset.pbApprove;
      if (approveId) {
        try {
          const res = await api("/api/watcher/sellers/pending-block/approve", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ sellerId: approveId }),
          });
          renderPendingBlocks(res.rows || []);
          loadSellers();
          toast(\`Đã duyệt Block người bán \${approveId}\`);
        } catch (err) {
          toast(\`Lỗi: \${err.message}\`);
        }
        return;
      }
      const dismissId = e.target.dataset && e.target.dataset.pbDismiss;
      if (!dismissId) return;
      try {
        const res = await api("/api/watcher/sellers/pending-block/dismiss", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sellerId: dismissId }),
        });
        renderPendingBlocks(res.rows || []);
        toast(\`Đã bỏ qua người bán \${dismissId}\`);
      } catch (err) {
        toast(\`Lỗi: \${err.message}\`);
      }
    });
  }
  loadPendingBlocks();
  setInterval(() => { if (!document.hidden) loadPendingBlocks(); }, 60000);
}
initWatchSpeedAndPendingBlocks();
`;
