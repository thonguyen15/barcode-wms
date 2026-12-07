const GROQ_CHAT_URL = "https://api.groq.com/openai/v1/chat/completions";
const DEFAULT_MODEL = "openai/gpt-oss-20b";
const TIMEOUT_MS = 3000;
const MIN_DESC_LEN = 25;
const MAX_INPUT_CHARS = 1200;

const SYSTEM_PROMPT =
  "Bạn là trợ lý săn hàng Mercari Nhật. Tóm tắt mô tả sản phẩm sang tiếng Việt cực gọn trong 1-2 dòng (tối đa 180 ký tự). " +
  "Chỉ nêu: ngoại hình/trầy xước, phụ kiện (hộp/cáp/dây), tình trạng hoạt động/lỗi ẩn/khóa, pin (nếu có). " +
  "Không lặp lại tên sản phẩm hay giá, không chào hỏi, không dùng markdown.";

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
