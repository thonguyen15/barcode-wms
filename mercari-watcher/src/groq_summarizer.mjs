const GROQ_CHAT_URL = "https://api.groq.com/openai/v1/chat/completions";
const GEMINI_MODEL = "gemini-2.5-flash-lite";
const DEFAULT_MODEL = "openai/gpt-oss-20b";
const FALLBACK_GROQ_MODELS = ["openai/gpt-oss-20b", "openai/gpt-oss-120b", "qwen/qwen3.8-27b"];
const DEFAULT_COOLDOWN_MS = 5 * 60 * 1000;
const MAX_COOLDOWN_MS = 15 * 60 * 1000;
const TIMEOUT_MS = 3500;
const MIN_DESC_LEN = 25;
const MAX_INPUT_CHARS = 1200;
const modelCooldownUntil = new Map();

/** Clear in-memory Groq model rate-limit cooldown state. */
export function resetModelCooldowns() {
  modelCooldownUntil.clear();
}

async function callAiText({
  apiKey = "",
  geminiApiKey = "",
  model = DEFAULT_MODEL,
  systemPrompt,
  userContent,
  maxTokens = 220,
  fetchImpl = fetch,
  timeoutMs = TIMEOUT_MS,
}) {
  const groqKey = String(apiKey || "").trim();
  const gemKey = String(geminiApiKey || "").trim();
  if (groqKey) {
    const candidates = model && model !== DEFAULT_MODEL ? [model] : FALLBACK_GROQ_MODELS;
    const now = Date.now();
    const available = candidates.filter((m) => (modelCooldownUntil.get(m) || 0) <= now);
    const queue = available.length ? available : candidates;
    for (const m of queue) {
      try {
        const payload = {
          model: m,
          temperature: 0.1,
          max_tokens: maxTokens,
          messages: [
            { role: "system", content: systemPrompt },
            { role: "user", content: userContent },
          ],
        };
        if (m.startsWith("openai/gpt-oss-")) payload.reasoning_effort = "low";
        const res = await fetchImpl(GROQ_CHAT_URL, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${groqKey}` },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (res.ok) {
          const data = await res.json();
          const raw = String(data?.choices?.[0]?.message?.content || "").replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
          if (raw) return raw;
          continue;
        }
        if (res.status === 429 || res.status === 404 || res.status >= 500) {
          const retrySec = Number(res.headers?.get?.("retry-after") || 0);
          const waitMs = retrySec > 0 ? Math.min(retrySec * 1000, MAX_COOLDOWN_MS) : DEFAULT_COOLDOWN_MS;
          modelCooldownUntil.set(m, Date.now() + waitMs);
          continue;
        }
        break;
      } catch {
        continue;
      }
    }
  }
  if (gemKey) {
    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${encodeURIComponent(gemKey)}`;
      const res = await fetchImpl(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemPrompt }] },
          contents: [{ parts: [{ text: userContent }] }],
          generationConfig: { temperature: 0.1, maxOutputTokens: maxTokens },
        }),
        signal: AbortSignal.timeout(timeoutMs + 1000),
      });
      if (res.ok) {
        const data = await res.json();
        return String(data?.candidates?.[0]?.content?.parts?.[0]?.text || "").replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
      }
    } catch {}
  }
  return "";
}

const SYSTEM_PROMPT =
  "Bạn là trợ lý săn hàng Mercari Nhật. Tóm tắt mô tả sản phẩm sang tiếng Việt cực gọn trong 1-2 dòng (tối đa 180 ký tự). " +
  "Chỉ nêu: ngoại hình/trầy xước, phụ kiện (hộp/cáp/dây), tình trạng hoạt động/lỗi ẩn/khóa, pin (nếu có). " +
  "Không lặp lại tên sản phẩm hay giá, không chào hỏi, không dùng markdown.";

const REPORT_PROMPT =
  "Extract 1-3 specific exclude keywords from the Mercari product TITLE for a buyer who ONLY wants genuine Apple devices (iPad, Apple Watch, MacBook, Magic Keyboard). " +
  "1) If it is a non-Apple brand/product (e.g. HEADWOLF TITAN, Alldocube, Teclast, Lenovo, Xiaomi, Galaxy, Garmin, COACH, PORTER) or a specific non-Apple item type completely unrelated to Apple hardware (e.g. トートバッグ, ショルダーバッグ, リュック, スニーカー, 財布, ぬいぐるみ), prioritize those exact specific names from the TITLE. " +
  "2) If it is an empty box, standalone accessory, compatible/3rd-party item, or junk/locked/demo (空箱, 箱のみ, ケースのみ, バンドのみ, 互換, 社外品, ジャンク, 部品取り, デモ機), extract those exact specific terms. " +
  "NEVER suggest broad/ambiguous words that could appear in genuine Apple listings: Apple, iPad, Apple Watch, MacBook, Magic Keyboard, Wi-Fi, GPS, 美品, 本体, 中古, bare バッグ, ケース, カバー, バンド, ケーブル, 充電器, フィルム, 箱, タブレット, or bundled phrases like カバー付/ケース付/箱付/バッグ付. Prefer specific compound nouns (e.g. トートバッグ, NOT bare バッグ). " +
  'Return ONLY a JSON array: [{"keyword":"...","reason":"lý do ngắn tiếng Việt"}].';

const FALLBACK_EXCLUDE_PATTERNS = [
  ["トートバッグ", "Túi tote (không phải đồ Apple)"],
  ["ショルダーバッグ", "Túi đeo chéo (không phải đồ Apple)"],
  ["ハンドバッグ", "Túi xách tay (không phải đồ Apple)"],
  ["ボストンバッグ", "Túi du lịch (không phải đồ Apple)"],
  ["ビジネスバッグ", "Cặp công sở (không phải đồ Apple)"],
  ["リュック", "Ba lô (không phải đồ Apple)"],
  ["バックパック", "Ba lô (không phải đồ Apple)"],
  ["空箱", "Chỉ bán hộp rỗng"],
  ["箱のみ", "Chỉ bán hộp"],
  ["化粧箱のみ", "Chỉ bán hộp"],
  ["ケースのみ", "Chỉ bán ốp/hộp"],
  ["カバーのみ", "Chỉ bán vỏ/ốp"],
  ["バンドのみ", "Chỉ bán dây đeo"],
  ["ベルトのみ", "Chỉ bán dây đeo"],
  ["ケーブルのみ", "Chỉ bán cáp sạc"],
  ["充電器のみ", "Chỉ bán củ/cáp sạc"],
  ["互換", "Hàng tương thích / không chính hãng"],
  ["社外品", "Phụ kiện bên thứ 3"],
  ["保護フィルム", "Miếng dán màn hình"],
  ["ガラスフィルム", "Kính cường lực"],
  ["ジャンク", "Hàng lỗi / Junk"],
  ["部品取り", "Bán lấy linh kiện"],
  ["アクティベーションロック", "Khóa iCloud"],
  ["デモ機", "Máy trưng bày / Demo"],
  ["モックアップ", "Mô hình trưng bày"],
];

const BLOCKED_GENERIC_KEYWORDS = new Set([
  "apple", "ipad", "apple watch", "aw", "macbook", "magic keyboard",
  "iphone", "airpods", "wifi", "wi-fi", "gps", "cellular", "美品", "本体", "中古",
  "バッグ", "ケース", "カバー", "バンド", "ベルト", "ケーブル", "充電器", "フィルム", "箱",
  "タブレット", "パソコン", "時計", "スマートウォッチ", "ペン",
]);
const APPLE_TARGET_RE = /(?:apple|ipad|アイパッド|iphone|アイフォン|macbook|マックブック|アップルウォッチ|magic\s*keyboard|マジックキーボード|airpods|pencil)/i;
const GENERIC_LATIN_STOP = new Set(["pro", "air", "mini", "max", "plus", "ultra", "wifi", "lte", "gps", "sim", "gb", "tb", "inch", "usb", "new", "set", "box", "case", "cover", "band", "tablet"]);

function extractNonAppleTitleKeywords(name, existingSet) {
  const title = String(name || "").normalize("NFKC").trim();
  if (!title || APPLE_TARGET_RE.test(title)) return [];
  const out = [];
  const seen = new Set(existingSet);
  const cleaned = title.replace(/[（(【\[「『][^）)】\]」』]*[）)】\]」』]/g, " ");
  const phraseMatch = cleaned.match(/\b([A-Za-z][A-Za-z0-9-]{2,}(?:\s+[A-Za-z][A-Za-z0-9-]{1,}){0,2})\b/);
  if (phraseMatch) {
    const words = phraseMatch[1].split(/\s+/).filter((w) => !GENERIC_LATIN_STOP.has(w.toLowerCase()));
    const candidates = words.length >= 2 ? [words.slice(0, 2).join(" "), words[0]] : words.length === 1 ? [words[0]] : [];
    for (const kw of candidates) {
      const lower = kw.toLowerCase();
      if (kw.length < 3 || BLOCKED_GENERIC_KEYWORDS.has(lower) || seen.has(lower)) continue;
      seen.add(lower);
      out.push({ keyword: kw, reason: "Thương hiệu / dòng máy không phải Apple" });
    }
  }
  return out;
}

function fallbackKeywordSuggestions(name, text, existingSet) {
  const out = extractNonAppleTitleKeywords(name, existingSet);
  const seen = new Set([...existingSet, ...out.map((o) => o.keyword.toLowerCase())]);
  const nfkc = String(text || "").normalize("NFKC");
  for (const [keyword, reason] of FALLBACK_EXCLUDE_PATTERNS) {
    if (out.length >= 5) break;
    if (seen.has(keyword.toLowerCase())) continue;
    if (nfkc.includes(keyword)) {
      seen.add(keyword.toLowerCase());
      out.push({ keyword, reason });
    }
  }
  return out;
}

/** Suggest specific exclude keywords from a reported Mercari item via Groq AI (with local fallback). */
export async function suggestExcludeKeywords({
  apiKey,
  geminiApiKey = "",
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
  const gemKey = String(geminiApiKey || "").trim();
  if (!key && !gemKey) return fallbackKeywordSuggestions(name, combined, existingSet);

  const userContent = [
    name ? `Title: ${String(name).slice(0, 160)}` : "",
    attrLines ? `Attributes: ${attrLines.slice(0, 200)}` : "",
    description ? `Description:\n${String(description).slice(0, 600)}` : "",
  ]
    .filter(Boolean)
    .join("\n");

  try {
    const raw = await callAiText({
      apiKey: key,
      geminiApiKey: gemKey,
      model,
      systemPrompt: REPORT_PROMPT,
      userContent,
      maxTokens: 600,
      fetchImpl,
      timeoutMs,
    });
    const match = raw.match(/\[[\s\S]*\]/);
    if (!match) return fallbackKeywordSuggestions(name, combined, existingSet);
    const parsed = JSON.parse(match[0]);
    if (!Array.isArray(parsed)) return fallbackKeywordSuggestions(name, combined, existingSet);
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
    return out.length ? out : fallbackKeywordSuggestions(name, combined, existingSet);
  } catch {
    return fallbackKeywordSuggestions(name, combined, existingSet);
  }
}

/** Summarize a Japanese Mercari item description into 1-2 concise Vietnamese lines via Groq or Gemini fallback. */
export async function summarizeDescription({
  apiKey,
  geminiApiKey = "",
  name = "",
  description = "",
  attributes = [],
  model = DEFAULT_MODEL,
  fetchImpl = fetch,
  timeoutMs = TIMEOUT_MS,
} = {}) {
  const key = String(apiKey || "").trim();
  const gemKey = String(geminiApiKey || "").trim();
  const desc = String(description || "").trim();
  if ((!key && !gemKey) || desc.length < MIN_DESC_LEN) return "";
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

  const text = await callAiText({
    apiKey: key,
    geminiApiKey: gemKey,
    model,
    systemPrompt: SYSTEM_PROMPT,
    userContent,
    maxTokens: 220,
    fetchImpl,
    timeoutMs,
  });
  return text ? text.replace(/\n{3,}/g, "\n").slice(0, 260) : "";
}
