import { WATCHER_ALERTS_SCRIPT } from "./watcher_alerts_script.mjs";
import { WATCHER_PAGE_SCRIPT } from "./watcher_page_script.mjs";
import { WATCHER_EFFECTIVENESS_SCRIPT } from "./watcher_effectiveness_script.mjs";
import { WATCHER_PENDING_BLOCK_SCRIPT } from "./watcher_pending_block_script.mjs";

/** Serve the watcher admin page HTML. */
export const WATCHER_PAGE_HTML = `<!doctype html>
<html lang="vi">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no">
<title>Watcher Mercari</title>
<style>
:root { color-scheme: dark; }
* { box-sizing: border-box; }
html, body { touch-action: manipulation; -webkit-text-size-adjust: 100%; }
body { margin: 0; font-family: -apple-system, "Segoe UI", Roboto, sans-serif; background: #0f1218; color: #e2e6ee; }
@media (max-width: 1024px), (hover: none) and (pointer: coarse) { input, select, textarea { font-size: 16px !important; } }
header { display: flex; align-items: center; justify-content: space-between; padding: 14px 24px; background: #161b24; border-bottom: 1px solid #232a36; }
header h1 { font-size: 18px; margin: 0; color: #7ab8ff; }
header a { color: #8b94a3; text-decoration: none; font-size: 13px; }
main { max-width: 1360px; margin: 0 auto; padding: 20px 24px 60px; }
h2 { font-size: 15px; text-transform: uppercase; letter-spacing: .06em; color: #9aa5b5; margin: 28px 0 10px; }
section.card { background: #161b24; border: 1px solid #232a36; border-radius: 10px; padding: 16px 18px; margin-bottom: 8px; }
form.inline { display: flex; gap: 10px; flex-wrap: wrap; align-items: flex-end; }
label { display: flex; flex-direction: column; gap: 4px; font-size: 12px; color: #9aa5b5; }
input, textarea { background: #0f1218; border: 1px solid #2b3444; color: #e2e6ee; border-radius: 6px; padding: 8px 10px; font-size: 14px; width: 220px; font-family: inherit; }
textarea { width: 100%; min-height: 110px; resize: vertical; font-size: 13px; line-height: 1.45; }
input:focus, textarea:focus { outline: none; border-color: #7ab8ff; }
.full { flex: 1 1 100%; }
button { background: #1d5fd6; color: #fff; border: none; border-radius: 6px; padding: 8px 16px; font-size: 14px; cursor: pointer; }
button:hover { background: #2a6fe6; }
button.ghost { background: #232a36; color: #c8d0dc; }
button.danger { background: #5a2230; color: #ff9aae; }
.grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); gap: 12px; }
.two-col { display: grid; grid-template-columns: repeat(auto-fit, minmax(340px, 1fr)); gap: 14px; }
details.seller-box { background: #121720; border: 1px solid #232a36; border-radius: 8px; padding: 10px 12px; }
details.seller-box summary { cursor: pointer; font-size: 14px; font-weight: 600; list-style: none; display: flex; align-items: center; justify-content: space-between; user-select: none; }
details.seller-box summary::after { content: "▸"; color: #8b94a3; font-size: 13px; }
details.seller-box[open] summary::after { content: "▾"; }
details.seller-box .seller-inner { margin-top: 10px; }
.stat { background: #161b24; border: 1px solid #232a36; border-radius: 10px; padding: 14px 16px; }
.stat .v { font-size: 26px; font-weight: 600; color: #7ab8ff; }
.stat .v.bad { color: #ff7a92; }
.stat .k { font-size: 12px; color: #9aa5b5; margin-top: 4px; }
table { width: 100%; border-collapse: collapse; font-size: 13px; }
th { text-align: left; color: #8b94a3; font-weight: 500; padding: 8px 10px; border-bottom: 1px solid #232a36; white-space: nowrap; }
td { padding: 8px 10px; border-bottom: 1px solid #1b212c; vertical-align: top; }
tr:last-child td { border-bottom: none; }
.switch { position: relative; width: 36px; height: 20px; display: inline-block; }
.switch input { display: none; }
.slider { position: absolute; inset: 0; background: #2b3444; border-radius: 20px; cursor: pointer; transition: .2s; }
.slider::before { content: ""; position: absolute; width: 14px; height: 14px; left: 3px; top: 3px; background: #9aa5b5; border-radius: 50%; transition: .2s; }
.switch input:checked + .slider { background: #1d5fd6; }
.switch input:checked + .slider::before { transform: translateX(16px); background: #fff; }
.err { color: #ff7a92; font-size: 12px; }
.muted { color: #6d7686; }
.alert { display: flex; gap: 10px; padding: 8px 0; border-bottom: 1px solid #1b212c; }
.alert:last-child { border-bottom: none; }
.alert img, .alert .a-ph { width: 52px; height: 52px; min-width: 52px; border-radius: 6px; object-fit: cover; background: #232a36; }
.alert .a-name { min-width: 0; flex: 1; font-size: 12.5px; line-height: 1.35; }
.alert .a-name a { color: #dfe6f2; text-decoration: none; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.alert .a-name a:hover { color: #7ab8ff; }
.alert .a-meta { font-size: 11.5px; color: #9aa5b5; margin-top: 3px; }
.badge-filtered { color: #ff5c77; font-weight: 700; }
.badge-sent { color: #6ee7b7; font-weight: 600; }
.filter-reason { color: #ff9aae; font-size: 11px; margin-top: 2px; word-break: break-word; }
.alerts-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; align-items: start; }
.alert-col { background: #121720; border: 1px solid #232a36; border-radius: 8px; padding: 10px 12px; min-width: 0; }
.alert-col h3 { margin: 0 0 8px; font-size: 13px; color: #7ab8ff; border-bottom: 1px solid #232a36; padding-bottom: 6px; }
.kw-tag { display: inline-flex; align-items: center; gap: 6px; background: #2a1820; border: 1px solid #5a2230; color: #ff9aae; border-radius: 999px; padding: 3px 10px; font-size: 12px; margin: 0 6px 6px 0; }
.kw-tag button { background: transparent; color: #ff9aae; padding: 0; font-size: 12px; line-height: 1; }
@media (max-width: 1024px) { .alerts-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
@media (max-width: 600px) { .alerts-grid { grid-template-columns: 1fr; } }
#toast { position: fixed; bottom: 20px; right: 20px; background: #232a36; color: #e2e6ee; border: 1px solid #2b3444; border-radius: 8px; padding: 10px 16px; font-size: 13px; opacity: 0; transition: opacity .2s; pointer-events: none; }
#toast.show { opacity: 1; }
</style>
</head>
<body>
<header>
  <h1>Watcher Mercari</h1>
  <a href="/list.html">← Quay lại danh sách</a>
</header>
<main>
  <h2>Trạng thái</h2>
  <div class="grid" id="statusCards"></div>

  <h2>🧪 Test Bộ Lọc</h2>
  <section class="card">
    <form class="inline" id="testFilterForm">
      <label style="flex:1;min-width:260px">Link sản phẩm Mercari (hoặc mã m...)
        <input type="text" id="testFilterUrl" style="width:100%" placeholder="https://jp.mercari.com/item/m...">
      </label>
      <label>Test theo Watch
        <select id="testFilterWatch" style="background:#0f1218;border:1px solid #2b3444;color:#e2e6ee;border-radius:6px;padding:8px 10px;font-size:14px;min-width:190px">
          <option value="0">Bảng giá trần chung</option>
        </select>
      </label>
      <button type="submit" id="testFilterBtn">🔍 Test lọc</button>
    </form>
    <div id="testFilterResult" style="margin-top:12px"></div>
  </section>

  <h2>📊 Hiệu quả Watcher (Đối chiếu đơn đã mua vs Telegram)</h2>
  <section class="card">
    <details class="seller-box" id="effBox" open>
      <summary style="color:#6ee7b7"><span>📊 Thống kê đối chiếu Item ID đã mua trên Lịch với Log Telegram</span></summary>
      <div class="seller-inner">
        <div class="inline" style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;margin-bottom:12px">
          <label style="flex-direction:row;align-items:center;gap:6px">Tháng
            <input type="month" id="effMonth" style="width:165px">
          </label>
          <button type="button" class="ghost" id="effAllBtn">Tất cả</button>
          <button type="button" class="ghost" id="effRefreshBtn">🔄 Làm mới</button>
          <span id="effMeta" class="muted" style="font-size:12px"></span>
        </div>
        <div id="effCards"></div>
        <div style="margin-bottom:14px;overflow-x:auto">
          <table>
            <thead><tr><th>Watch</th><th>Đã gửi &amp; mua</th><th>Bị lọc chặn</th><th>Lời ước tính (từ Telegram)</th></tr></thead>
            <tbody id="effByWatchBody"></tbody>
          </table>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:10px">
          <button type="button" class="ghost" data-eff-tab="sent">✅ Trùng Telegram (<span id="effCountSent">0</span>)</button>
          <button type="button" class="ghost" data-eff-tab="filtered">⚠️ Bị lọc chặn (<span id="effCountFiltered">0</span>)</button>
          <button type="button" class="ghost" data-eff-tab="seenOnly">👀 Chỉ seen (<span id="effCountSeen">0</span>)</button>
          <button type="button" class="ghost" data-eff-tab="missed">❌ Chưa bắt được (<span id="effCountMissed">0</span>)</button>
        </div>
        <div style="max-height:360px;overflow:auto;border:1px solid #232a36;border-radius:6px">
          <table>
            <thead><tr><th>Ngày mua</th><th>Item ID</th><th>Tên sản phẩm</th><th>Giá mua</th><th>Lời ước tính</th><th>Nguồn / Lý do</th></tr></thead>
            <tbody id="effTableBody"></tbody>
          </table>
        </div>
      </div>
    </details>
  </section>

  <h2>Cấu hình</h2>
  <section class="card">
    <form class="inline" id="settingsForm">
      <label>Mật khẩu bot Telegram
        <input type="password" id="botToken" placeholder="" autocomplete="new-password">
      </label>
      <label>Groq API Key (tóm tắt AI)
        <input type="password" id="groqApiKey" placeholder="gsk_... (tùy chọn)" autocomplete="new-password">
      </label>
      <label>Alert chat id
        <input type="text" id="alertChatId">
      </label>
      <label>Admin user ids
        <input type="text" id="adminUserIds">
      </label>
      <label>VIP Group Chat ID
        <input type="text" id="vipGroupChatId" placeholder="-5084425247">
      </label>
      <label>Profile check Seller IDs (dấu phẩy)
        <input type="text" id="profileCheckSellerIds" placeholder="558578894">
      </label>
      <label>Giờ check Profile (0-23)
        <input type="text" id="profileCheckHour" placeholder="9">
      </label>
      <label>Country code
        <input type="text" id="countryCode">
      </label>
      <label>Budget/phút
        <input type="text" id="budgetPerMinute">
      </label>
      <label>Cửa sổ mới (phút)
        <input type="text" id="freshWindowMin">
      </label>
      <label>Poll min (giây)
        <input type="text" id="pollMinSec">
      </label>
      <label>Poll max (giây)
        <input type="text" id="pollMaxSec">
      </label>
      <label>Nghỉ từ giờ
        <input type="text" id="quietHoursStart">
      </label>
      <label>Nghỉ tới giờ
        <input type="text" id="quietHoursEnd">
      </label>
      <label>Múi giờ nghỉ
        <input type="text" id="quietTimezone">
      </label>
      <label>Pin tối thiểu (% · 0=tắt)
        <input type="text" id="minBatteryPercent" placeholder="80">
      </label>
      <label class="full">Chuẩn hóa từ đồng nghĩa &amp; Thu gọn tiêu đề (mỗi dòng: từ_gốc=từ_rút_gọn, bỏ trống sau = để xóa)
        <textarea id="titleAbbreviations" placeholder="apple watch=AW&#10;アップルウォッチ=AW&#10;ミッドナイト="></textarea>
      </label>
      <label class="full">Từ khóa cảnh báo lỗi / junk (mỗi dòng: từ_khóa=nhãn)
        <textarea id="defectKeywords" placeholder="ジャンク=ジャンク/Junk"></textarea>
      </label>
      <button type="submit">Lưu</button>
      <button type="button" class="ghost" id="testBtn">Gửi tin nhắn thử</button>
      <button type="button" class="ghost" id="checkProfileBtn">📋 Check Profile ngay</button>
    </form>
    <p class="err" id="settingsMsg"></p>
  </section>

  <h2>Watches</h2>
  <section class="card">
    <form class="inline" id="addForm">
      <label>URL tìm kiếm Mercari
        <input type="url" id="watchUrl" style="width:440px" placeholder="https://jp.mercari.com/search?keyword=...">
      </label>
      <label>Lọc bắt buộc (dấu phẩy)
        <input type="text" id="watchInclude" placeholder="apple watch se3, 40mm">
      </label>
      <label>Loại trừ (dấu phẩy)
        <input type="text" id="watchExclude" placeholder="ジャンク, 液晶割れ">
      </label>
      <button type="submit">Thêm</button>
    </form>
  </section>
  <section class="card">
    <table>
      <thead><tr><th>ID</th><th>Tên</th><th>Từ khóa / giá</th><th>Bật</th><th>Tốc độ quét (s)</th><th>Lần chạy cuối</th><th>Lỗi cuối</th><th></th></tr></thead>
      <tbody id="watchesBody"></tbody>
    </table>
  </section>

  <h2>Bảng Giá Trần Sản Phẩm (Max Price)</h2>
  <section class="card">
    <details class="seller-box" id="priceTableBox">
      <summary style="color:#7ab8ff"><span>📊 Bảng Giá Trần Chung cho TẤT CẢ các Watch (Đang bật: <span id="activePriceCount">0</span> dòng)</span></summary>
      <div class="seller-inner">
        <p class="muted" style="margin:0 0 12px;font-size:12px">Bảng giá trần duy nhất tự động áp dụng cho tất cả các Watch. Điền <b>Giá trần Base (¥)</b> cho các dòng muốn săn (để trống/0 = bỏ qua). Hệ thống tự cộng thêm tiền khi gặp GB cao hơn Base hoặc bản Cellular.</p>
        <div class="inline" style="display:flex;gap:10px;flex-wrap:wrap;margin-bottom:14px;padding-bottom:12px;border-bottom:1px solid #232a36">
          <label>Lên 128GB (+¥)<input type="number" id="modGb128" style="width:120px" min="0" step="500"></label>
          <label>Lên 256GB (+¥)<input type="number" id="modGb256" style="width:120px" min="0" step="500"></label>
          <label>Lên 512GB (+¥)<input type="number" id="modGb512" style="width:120px" min="0" step="500"></label>
          <label>Lên 1TB/2TB (+¥)<input type="number" id="modGb1024" style="width:120px" min="0" step="500"></label>
          <label>Cellular / SIMフリー (+¥)<input type="number" id="modCellular" style="width:140px" min="0" step="500"></label>
        </div>
        <table>
          <thead><tr><th>Tên dòng máy</th><th>Từ khóa nhận diện (ngăn bằng |)</th><th>Base</th><th>Giá trần Base Wi-Fi (¥)</th><th></th></tr></thead>
          <tbody id="priceTableBody"></tbody>
        </table>
        <div style="display:flex;gap:10px;margin-top:12px">
          <button type="button" id="savePriceTableBtn">💾 Lưu Bảng Giá Trần</button>
          <button type="button" class="ghost" id="addPriceRowBtn">+ Thêm dòng sản phẩm</button>
        </div>
      </div>
    </details>
  </section>

  <h2>Blocked &amp; VIP Sellers</h2>
  <section class="card">
    <details class="seller-box" id="reportsBox" style="margin-bottom:14px">
      <summary style="color:#ffd27d"><span>🚩 Duyệt Từ Khóa Report AI (Chờ duyệt: <span id="reportPendingCount">0</span> · Đang chặn chung: <span id="globalExcludeCount">0</span>)</span></summary>
      <div class="seller-inner">
        <p class="muted" style="margin:0 0 10px;font-size:12px">Khi bạn bấm <b>🚩 Report SP</b> trên Telegram, AI sẽ gợi ý từ khóa tại đây. Bấm <b>✅ Duyệt</b> để tự động chặn mọi sản phẩm chứa từ khóa đó trên tất cả các Watch.</p>
        <table>
          <thead><tr><th>Từ khóa gợi ý</th><th>Lý do AI</th><th>Sản phẩm đã report</th><th></th></tr></thead>
          <tbody id="reportSuggestionsBody"></tbody>
        </table>
        <div style="margin-top:14px;padding-top:12px;border-top:1px solid #232a36">
          <div style="font-size:12px;color:#9aa5b5;margin-bottom:8px">Từ khóa đang chặn chung (áp dụng mọi Watch):</div>
          <div id="globalExcludeTags" style="margin-bottom:8px"></div>
          <form class="inline" id="addGlobalExcludeForm">
            <input type="text" id="globalExcludeInput" placeholder="Thêm từ khóa chặn (vd: 空箱, ケースのみ)" style="width:280px">
            <button type="submit" class="danger">Thêm chặn</button>
          </form>
        </div>
      </div>
    </details>
    <details class="seller-box" id="pendingBlockBox" style="margin-bottom:14px">
      <summary style="color:#ff9aae"><span>🛡️ Duyệt Chặn Người Bán Spam ≥3 bài cùng loại/15p (Chờ duyệt: <span id="pendingBlockCount">0</span>)</span></summary>
      <div class="seller-inner">
        <p class="muted" style="margin:0 0 10px;font-size:12px">Khi 1 người bán đăng cùng 1 loại sản phẩm từ 3 bài trở lên trong 15 phút (trừ VIP/đã Block), hệ thống tự đưa vào đây chờ bạn duyệt.</p>
        <table>
          <thead><tr><th>Seller ID</th><th>Loại SP</th><th>Các bài đã đăng</th><th>Phát hiện</th><th></th></tr></thead>
          <tbody id="pendingBlockBody"></tbody>
        </table>
      </div>
    </details>
    <input type="text" id="sellerSearch" placeholder="Tìm theo Seller ID..." style="width:280px;margin-bottom:14px">
    <div class="two-col">
      <details class="seller-box" id="blockedBox">
        <summary style="color:#ff9aae"><span>🚫 Blocked Sellers (<span id="blockedCount">0</span>)</span></summary>
        <div class="seller-inner">
          <form class="inline" id="addBlockedForm" style="margin-bottom:10px">
            <input type="text" id="blockedInput" placeholder="Seller ID hoặc link profile" style="flex:1;min-width:180px">
            <button type="submit" class="danger">Block</button>
          </form>
          <table>
            <thead><tr><th>Seller ID</th><th>Thời gian</th><th></th></tr></thead>
            <tbody id="blockedBody"></tbody>
          </table>
        </div>
      </details>
      <details class="seller-box" id="vipBox">
        <summary style="color:#ffd27d"><span>⭐ VIP Sellers (<span id="vipCount">0</span>)</span></summary>
        <div class="seller-inner">
          <form class="inline" id="addVipForm" style="margin-bottom:10px">
            <input type="text" id="vipInput" placeholder="Seller ID hoặc link profile" style="flex:1;min-width:180px">
            <button type="submit">Thêm VIP</button>
          </form>
          <table>
            <thead><tr><th>Seller ID</th><th>Thời gian</th><th></th></tr></thead>
            <tbody id="vipBody"></tbody>
          </table>
        </div>
      </details>
    </div>
  </section>

  <h2>Alerts (AW · iPad · MacBook · Magic Keyboard)</h2>
  <section class="card" id="alertsCard"></section>
</main>
<div id="toast"></div>
<script>${WATCHER_ALERTS_SCRIPT}\n${WATCHER_PAGE_SCRIPT}\n${WATCHER_EFFECTIVENESS_SCRIPT}\n${WATCHER_PENDING_BLOCK_SCRIPT}</script>
</body>
</html>
`;
