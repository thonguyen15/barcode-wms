export { parseMercariSearchUrl } from "../../mercari-watcher/src/search_condition.mjs";

/** Build the Mercari item page URL from an item id like m12345678901. */
export function mercariItemUrl(itemId) {
  return `https://jp.mercari.com/item/${itemId}`;
}

/** Mask a secret so only its last four characters stay visible. */
export function maskSecret(value) {
  if (!value) return "";
  const tail = value.slice(-4);
  return `••••${tail}`;
}
