const DEFAULT_WINDOW_MS = 15 * 60 * 1000;
const DEFAULT_THRESHOLD = 3;

const TYPE_RULES = [
  ["magic_keyboard", "Magic Keyboard", /(?:magic\s*keyboard|マジックキーボード|\bmk\b)/i],
  ["apple_pencil", "Apple Pencil", /(?:apple\s*pencil|アップルペンシル)/i],
  ["apple_watch", "Apple Watch", /(?:apple\s*watch|アップルウォッチ|\baw\b)/i],
  ["ipad", "iPad", /(?:ipad|アイパッド)/i],
  ["macbook", "MacBook", /(?:macbook|マックブック|\bmba\b|\bmbp\b)/i],
  ["iphone", "iPhone", /(?:iphone|アイフォン|アイフォーン)/i],
  ["airpods", "AirPods", /(?:airpods|エアポッズ)/i],
];

/** Classify a Mercari listing into a normalized product category key and display label. */
export function classifyItemType(item, watchName = "") {
  const title = String(item?.name || "").normalize("NFKC");
  for (const [key, label, re] of TYPE_RULES) {
    if (re.test(title)) return { key, label };
  }
  const watchText = String(watchName || "").normalize("NFKC").trim();
  for (const [key, label, re] of TYPE_RULES) {
    if (re.test(watchText)) return { key, label };
  }
  const fallback = watchText || "Khác";
  return { key: `watch:${fallback.toLowerCase()}`, label: fallback };
}

/** Track per-seller listings within a rolling window and flag sellers spamming same-type items. */
export function createSellerSpamTracker({ windowMs = DEFAULT_WINDOW_MS, threshold = DEFAULT_THRESHOLD } = {}) {
  const buckets = new Map();
  const reportedSig = new Map();

  function prune(nowMs) {
    const cutoff = nowMs - windowMs;
    for (const [bucketKey, itemMap] of buckets.entries()) {
      for (const [itemId, rec] of itemMap.entries()) {
        if (rec.eventMs < cutoff) itemMap.delete(itemId);
      }
      if (itemMap.size === 0) {
        buckets.delete(bucketKey);
        reportedSig.delete(bucketKey);
      }
    }
  }

  function recordItems(items, { watchName = "", nowMs = Date.now(), blockedSellers = null, vipSellers = null } = {}) {
    prune(nowMs);
    const cutoff = nowMs - windowMs;
    const touchedKeys = new Set();

    for (const item of items || []) {
      const sellerId = String(item?.sellerId || item?.shopId || "").trim();
      const itemId = String(item?.id || "").trim();
      if (!sellerId || !itemId) continue;
      if (blockedSellers && blockedSellers.has(sellerId)) continue;
      if (vipSellers && vipSellers.has(sellerId)) continue;

      const createdUnix = Number(item?.created || 0);
      const eventMs = createdUnix > 0 ? createdUnix * 1000 : nowMs;
      if (eventMs < cutoff) continue;

      const type = classifyItemType(item, watchName);
      const bucketKey = `${sellerId}::${type.key}`;
      let itemMap = buckets.get(bucketKey);
      if (!itemMap) {
        itemMap = new Map();
        buckets.set(bucketKey, itemMap);
      }
      if (!itemMap.has(itemId)) {
        itemMap.set(itemId, {
          id: itemId,
          name: String(item?.name || "").trim(),
          price: Number(item?.price || 0),
          createdUnix,
          eventMs,
          sellerId,
          itemType: type.label,
          typeKey: type.key,
        });
        touchedKeys.add(bucketKey);
      }
    }

    const flagged = [];
    for (const bucketKey of touchedKeys) {
      const itemMap = buckets.get(bucketKey);
      if (!itemMap || itemMap.size < threshold) continue;
      const list = [...itemMap.values()].sort((a, b) => b.eventMs - a.eventMs);
      const sig = list.map((x) => x.id).sort().join(",");
      if (reportedSig.get(bucketKey) === sig) continue;
      reportedSig.set(bucketKey, sig);
      flagged.push({
        sellerId: list[0].sellerId,
        itemType: list[0].itemType,
        typeKey: list[0].typeKey,
        itemCount: list.length,
        items: list.slice(0, 10).map((x) => ({
          id: x.id,
          name: x.name,
          price: x.price,
          createdUnix: x.createdUnix,
        })),
      });
    }
    return flagged;
  }

  return { recordItems };
}
