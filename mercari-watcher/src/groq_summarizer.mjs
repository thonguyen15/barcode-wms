const GROQ_CHAT_URL = "https://api.groq.com/openai/v1/chat/completions";
const DEFAULT_MODEL = "openai/gpt-oss-20b";
const TIMEOUT_MS = 3000;
const MIN_DESC_LEN = 25;
const MAX_INPUT_CHARS = 1200;

const SYSTEM_PROMPT =
  "Bạn là trợ lý săn hàng Mercari Nhật. Tóm tắt mô tả sản phẩm sang tiếng Việt cực gọn trong 1-2 dòng (tối đa 180 ký tự). " +
  "Chỉ nêu: ngoại hình/trầy xước, phụ kiện (hộp/cáp/dây), tình trạng hoạt động/lỗi ẩn/khóa, pin (nếu có). " +
  "Không lặp lại tên sản phẩm hay giá, không chào hỏi, không dùng markdown.";

const REPORT_PROMPT =
  "Bạn là trợ lý lọc tin rác Mercari Nhật cho người săn mua máy Apple (iPad, Apple Watch, MacBook, Magic Keyboard). " +
  "Người dùng vừa bấm REPORT bài đăng này vì đây là tin không muốn mua (phụ kiện rời, hộp rỗng, vỏ/ốp/dây, hàng lỗi/khóa/hư, hàng nhái/tương thích, máy demo, đời quá cũ...). " +
  "Hãy đề xuất 2 đến 5 từ khóa loại trừ (tiếng Nhật hoặc tiếng Anh xuất hiện trong bài) ngắn gọn, cụ thể để chặn các bài tương tự sau này. " +
  "TUYỆT ĐỐI KHÔNG đề xuất tên hãng/dòng máy chung như Apple, iPad, Apple Watch, MacBook, Magic Keyboard, Wi-Fi, GPS, 美品, 本体. " +
  'Chỉ trả về JSON mảng: [{"keyword":"...","reason":"lý do ngắn tiếng Việt"}]. Không giải thích thêm.';

const FALLBACK_EXCLUDE_PATTERNS = [
  ["空箱", "Chỉ bán hộp rỗng"],
  ["箱のみ", "Chỉ bán hộp"],
  ["化粧箱のみ", "Chỉ bán hộp"],
  ["ケースのみ", "Chỉ bán ốp/hộp"],
  ["バンドのみ", "Chỉ bán dây đeo"],
  ["ベルトのみ", "Chỉ bán dây đeo"],
  ["ケーブルのみ", "Chỉ bán cáp sạc"],
  ["充電器のみ", "Chỉ bán củ/cáp sạc"],
  ["互換", "Hàng tương thích / không chính hãng"],
  ["社外品", "Phụ kiện bên thứ 3"],
  ["保護フィルム", "Miếng dán màn hình"],
  ["ガラスフィルム", "Kính cường lực"],
  ["カバー", "Ốp lưng / vỏ bọc"],
  ["ジャンク", "Hàng lỗi / Junk"],
  ["部品取り", "Bán lấy linh kiện"],
  ["アクティベーションロック", "Khóa iCloud"],
  ["デモ機", "Máy trưng bày / Demo"],
  ["モックアップ", "Mô hình trưng bày"],
];

const BLOCKED_GENERIC_KEYWORDS = new Set([
  "apple", "ipad", "apple watch", "aw", "macbook", "magic keyboard",
  "iphone", "airpods", "wifi", "wi-fi", "gps", "cellular", "美品", "本体", "中古",
]);

function fallbackKeywordSuggestions(text, existingSet) {
  const nfkc = String(text || "").normalize("NFKC");
  const out = [];
  for (const [keyword, reason] of FALLBACK_EXCLUDE_PATTERNS) {
    if (out.length >= 5) break;
    if (existingSet.has(keyword.toLowerCase())) continue;
    if (nfkc.includes(keyword)) out.push({ keyword, reason });
  }
  return out;
}

/** Suggest specific exclude keywords from a reported Mercari item via Groq AI (with local fallback). */
export async function suggestExcludeKeywords({
  apiKey,
  name = "",
  description = "",
  attributes = [],
  existingKeywords = [],
  model = DEFAULT_MODEL,
  fetchImpl = fetch,
  timeoutMs = 8000,
} = {}) {
  const existingSet = new Set(
    (existingKeywords || []).map((k) => String(k || "").normalize("NFKC").trim().toLowerCase()).filter(Boolean),
  );
  const attrLines = Array.isArray(attributes)
    ? attributes.map((a) => `${a.name}: ${a.value}`).join(", ")
    : "";
  const combined = `${name}\n${description}\n${attrLines}`;
  const key = String(apiKey || "").trim();
  if (!key) return fallbackKeywordSuggestions(combined, existingSet);

  const userContent = [
    name ? `Tiêu đề: ${String(name).slice(0, 160)}` : "",
    attrLines ? `Thuộc tính: ${attrLines.slice(0, 240)}` : "",
    description ? `Mô tả:\n${String(description).slice(0, MAX_INPUT_CHARS)}` : "",
  ]
    .filter(Boolean)
    .join("\n");

  try {
    const res = await fetchImpl(GROQ_CHAT_URL, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model,
        temperature: 0.1,
        max_tokens: 350,
        reasoning_effort: "low",
        messages: [
          { role: "system", content: REPORT_PROMPT },
          { role: "user", content: userContent },
        ],
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return fallbackKeywordSuggestions(combined, existingSet);
    const data = await res.json();
    const raw = String(data?.choices?.[0]?.message?.content || "").replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
    const match = raw.match(/\[[\s\S]*\]/);
    if (!match) return fallbackKeywordSuggestions(combined, existingSet);
    const parsed = JSON.parse(match[0]);
    if (!Array.isArray(parsed)) return fallbackKeywordSuggestions(combined, existingSet);
    const seen = new Set(existingSet);
    const out = [];
    for (const entry of parsed) {
      const kw = String(entry?.keyword || "").normalize("NFKC").trim();
      const lower = kw.toLowerCase();
      if (!kw || kw.length < 2 || kw.length > 40 || BLOCKED_GENERIC_KEYWORDS.has(lower) || seen.has(lower)) continue;
      seen.add(lower);
      out.push({ keyword: kw, reason: String(entry?.reason || "AI đề xuất lọc").trim().slice(0, 120) });
      if (out.length >= 5) break;
    }
    return out.length ? out : fallbackKeywordSuggestions(combined, existingSet);
  } catch {
    return fallbackKeywordSuggestions(combined, existingSet);
  }
}

/** Summarize a Japanese Mercari item description into 1-2 concise Vietnamese lines via Groq. */
export async function summarizeDescription({
  apiKey,
  name = "",
  description = "",
  attributes = [],
  model = DEFAULT_MODEL,
  fetchImpl = fetch,
  timeoutMs = TIMEOUT_MS,
} = {}) {
  const key = String(apiKey || "").trim();
  const desc = String(description || "").trim();
  if (!key || desc.length < MIN_DESC_LEN) return "";
  const attrLines = Array.isArray(attributes)
    ? attributes.map((a) => `${a.name}: ${a.value}`).join(", ")
    : "";
  const userContent = [
    name ? `Tiêu đề: ${String(name).slice(0, 120)}` : "",
    attrLines ? `Thuộc tính: ${attrLines.slice(0, 200)}` : "",
    `Mô tả:\n${desc.slice(0, MAX_INPUT_CHARS)}`,
  ]
    .filter(Boolean)
    .join("\n");

  try {
    const res = await fetchImpl(GROQ_CHAT_URL, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${key}`,
      },
      body: JSON.stringify({
        model,
        temperature: 0.1,
        max_tokens: 220,
        reasoning_effort: "low",
        messages: [
          { role: "system", content: SYSTEM_PROMPT },
          { role: "user", content: userContent },
        ],
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return "";
    const data = await res.json();
    const raw = String(data?.choices?.[0]?.message?.content || "");
    const text = raw.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
    return text.replace(/\n{3,}/g, "\n").slice(0, 260);
  } catch {
    return "";
  }
}
