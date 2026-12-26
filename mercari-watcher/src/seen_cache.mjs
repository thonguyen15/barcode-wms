const DEFAULT_MAX_SIZE = 25000;

/** Create a bounded in-memory cache of mercari_seen_items rows to avoid repeat Turso PK lookups. */
export function createSeenCache(maxSize = DEFAULT_MAX_SIZE) {
  const map = new Map();

  function set(itemId, row) {
    const k = String(itemId);
    if (map.has(k)) map.delete(k);
    map.set(k, row);
    if (map.size > maxSize) {
      const oldest = map.keys().next().value;
      if (oldest !== undefined) map.delete(oldest);
    }
  }

  function get(itemId) {
    return map.get(String(itemId)) || null;
  }

  function updatePrice(itemId, price) {
    const k = String(itemId);
    const cur = map.get(k);
    if (cur) map.set(k, { ...cur, price: Number(price || 0) });
  }

  function removeMany(itemIds) {
    for (const id of itemIds || []) map.delete(String(id));
  }

  function pruneBefore(beforeIso) {
    for (const [k, v] of map.entries()) {
      if (v.firstSeenAt && v.firstSeenAt < beforeIso) map.delete(k);
    }
  }

  return { set, get, updatePrice, removeMany, pruneBefore };
}
