import { detectAppleModelCode } from "../../mercari-watcher/src/apple_model_codes.mjs";
import { normalizeJapaneseProductText, shortenTitle } from "../../mercari-watcher/src/description_filter.mjs";
import { detectStorageGb, evaluateMaxPriceTable, parseMaxPriceTable } from "../../mercari-watcher/src/max_price_table.mjs";

const DEFAULT_TABLE = parseMaxPriceTable("");

const BAND_ONLY_RE = /バンドのみ|ベルトのみ|ストラップのみ|\bband\s*only\b|\bstrap\s*only\b/;
const BAND_WORD_RE =
  /\bband\b|\bstrap\b|\bloop\b|\bbracelet\b|バンド|ベルト|ループ|ミラネーゼ|アルパイン|トレイル|オーシャン|ブレイデッド|スポーツバンド|スポーツループ|ソロループ|レザーリンク|マグネティックリンク|モダンバックル|クラシックバックル|リンクブレスレット/;
const WATCH_BODY_RE =
  /series\s*\d|\bs\d{1,2}\b|\bse\s*[123]?\b|\bultra\s*[123]?\b|\bgps\b|cellular|セルラー|本体|bt\s*\d+%/;

/** Normalize a category name across DB rules and reconcile categories. */
export function normalizeReconcileCategory(cat) {
  const s = String(cat || "").trim().toLowerCase().replace(/[\s_-]+/g, "");
  if (!s) return "else";
  if (s === "aw" || s === "watch" || s === "applewatch") return "Apple Watch";
  if (s === "band" || s === "strap" || s === "watchband") return "Band";
  if (s === "mk" || s === "magickeyboard" || s === "keyboard") return "Keyboard";
  if (s === "pen" || s === "applepencil" || s === "pencil") return "Pencil";
  if (s === "mba" || s === "mbp" || s === "mac" || s === "macbook") return "MacBook";
  if (s === "ipad") return "iPad";
  if (s === "iphone") return "iPhone";
  return s;
}

/** Classify a product name into Apple Watch, Band, Pencil, iPad, Keyboard, MacBook, or else. */
export function classifyProductCategory(name) {
  const n = String(name || "").normalize("NFKC").toLowerCase();
  if (BAND_ONLY_RE.test(n) || (BAND_WORD_RE.test(n) && !WATCH_BODY_RE.test(n))) return "Band";
  if (/apple\s*pencil|アップルペンシル|\bpencil\b|ペンシル/.test(n)) return "Pencil";
  if (/magic\s*keyboard|smart\s*keyboard|マジックキーボード|キーボード|\bkeyboard\b|\bmk\b/.test(n)) return "Keyboard";
  if (/apple\s*watch|アップルウォッチ|\baw\b/.test(n)) return "Apple Watch";
  if (/macbook|マックブック|\bmba\b|\bmbp\b/.test(n)) return "MacBook";
  if (/ipad|アイパッド/.test(n)) return "iPad";
  const code = detectAppleModelCode(name);
  if (code) {
    if (code.rowId.startsWith("aw-")) return "Apple Watch";
    if (code.rowId.startsWith("mk-")) return "Keyboard";
    if (code.rowId.startsWith("mb")) return "MacBook";
    if (code.rowId.startsWith("ipad-")) return "iPad";
  }
  return "else";
}

/** Extract canonical model signature (rowId + optional storage) for deep comparison. */
export function detectModelSignature(name) {
  const text = String(name || "").trim();
  if (!text) return { modelKey: "", tokens: [] };
  const code = detectAppleModelCode(text);
  const evalTable = {
    ...DEFAULT_TABLE,
    rows: DEFAULT_TABLE.rows.map((r) => ({ ...r, maxPrice: r.maxPrice || 1 })),
  };
  const pt = evaluateMaxPriceTable({ name: text, price: 1, tableRaw: evalTable });
  const rowId = pt.row?.id || code?.rowId || "";
  const gb = detectStorageGb(text) ?? code?.gb ?? null;
  const modelKey = rowId ? (gb ? `${rowId}:${gb}gb` : rowId) : "";
  const tokens = normalizeJapaneseProductText(shortenTitle(text), { glueNumbers: true })
    .split(" ")
    .filter((t) => t.length >= 2);
  return { modelKey, rowId, gb, tokens };
}

/** Allocate total buy price across 1 or more items proportionally by expected sell price. */
export function allocateBuyPrices(totalBuyPrice, items) {
  const total = Math.max(0, Math.round(Number(totalBuyPrice) || 0));
  if (!Array.isArray(items) || !items.length) return [];
  if (items.length === 1) {
    const own = Math.max(0, Math.round(Number(items[0].buy_price ?? items[0].buyPrice) || 0));
    return [{ ...items[0], buyPrice: own || total }];
  }
  const explicit = items.map((it) => Math.max(0, Math.round(Number(it.buy_price ?? it.buyPrice) || 0)));
  if (explicit.every((v) => v > 0)) {
    return items.map((it, i) => ({ ...it, buyPrice: explicit[i] }));
  }
  const weights = items.map((it) => Math.max(0, Number(it.expected_sell_price ?? it.expectedSellPrice) || 0));
  const weightSum = weights.reduce((a, b) => a + b, 0);
  let remaining = total;
  return items.map((it, idx) => {
    if (idx === items.length - 1) {
      return { ...it, buyPrice: Math.max(0, remaining) };
    }
    const share = weightSum > 0 ? Math.round((total * weights[idx]) / weightSum) : Math.round(total / items.length);
    const allocated = Math.min(remaining, Math.max(0, share));
    remaining -= allocated;
    return { ...it, buyPrice: allocated };
  });
}

function modelSimilarityScore(orderItem, arrivedItem) {
  const oSig = detectModelSignature(orderItem.name);
  const aSig = detectModelSignature(arrivedItem.name);
  let score = 0;
  if (oSig.modelKey && aSig.modelKey && oSig.modelKey === aSig.modelKey) score += 100;
  else if (oSig.rowId && aSig.rowId && oSig.rowId === aSig.rowId) score += 70;
  const aSet = new Set(aSig.tokens);
  for (const t of oSig.tokens) {
    if (aSet.has(t)) score += 5;
  }
  return score;
}

/** Reconcile arrived warehouse items against purchase order items sharing the same MVD. */
export function matchArrivedItems(orderItems, arrivedItems) {
  const pending = (orderItems || []).map((o) => ({
    ...o,
    category: normalizeReconcileCategory(o.category || classifyProductCategory(o.name)),
  }));
  const arrived = (arrivedItems || []).map((a) => ({
    ...a,
    category: normalizeReconcileCategory(a.category && a.category !== "else" ? a.category : classifyProductCategory(a.name)),
  }));

  const matches = [];
  const usedOrderIds = new Set();
  const usedArrivedIdx = new Set();

  if (pending.length === 1 && arrived.length === 1) {
    matches.push({
      orderItem: pending[0],
      arrivedItem: arrived[0],
      status: "AUTO_MATCHED",
      note: "Khớp 1-1 theo MVD",
    });
    return { matches, unmatchedOrders: [], unmatchedArrived: [] };
  }

  for (let ai = 0; ai < arrived.length; ai += 1) {
    const arr = arrived[ai];
    const sameCatOrders = pending.filter((o) => !usedOrderIds.has(o.id) && o.category === arr.category);
    const sameCatArrived = arrived.filter((x, idx) => !usedArrivedIdx.has(idx) && x.category === arr.category);
    if (sameCatOrders.length === 1 && sameCatArrived.length === 1) {
      usedOrderIds.add(sameCatOrders[0].id);
      usedArrivedIdx.add(ai);
      matches.push({
        orderItem: sameCatOrders[0],
        arrivedItem: arr,
        status: "AUTO_MATCHED",
        note: `Khớp theo loại hàng (${arr.category})`,
      });
    }
  }

  const remainingArrivedIndices = arrived.map((_, i) => i).filter((i) => !usedArrivedIdx.has(i));
  for (const ai of remainingArrivedIndices) {
    const arr = arrived[ai];
    const candidates = pending.filter((o) => !usedOrderIds.has(o.id) && o.category === arr.category);
    if (!candidates.length) continue;
    const scored = candidates
      .map((o) => ({ o, score: modelSimilarityScore(o, arr) }))
      .sort((a, b) => b.score - a.score);
    const best = scored[0];
    const tied = scored.length > 1 && scored[1].score === best.score;
    usedOrderIds.add(best.o.id);
    usedArrivedIdx.add(ai);
    matches.push({
      orderItem: best.o,
      arrivedItem: arr,
      status: !tied && best.score >= 70 ? "AUTO_MATCHED" : "NEEDS_REVIEW",
      note:
        !tied && best.score >= 70
          ? `Khớp theo loại (${arr.category}) + model`
          : `Cùng loại (${arr.category}) — cần duyệt tay model`,
    });
  }

  const unmatchedOrders = pending.filter((o) => !usedOrderIds.has(o.id));
  const unmatchedArrived = arrived.filter((_, i) => !usedArrivedIdx.has(i));
  return { matches, unmatchedOrders, unmatchedArrived };
}
