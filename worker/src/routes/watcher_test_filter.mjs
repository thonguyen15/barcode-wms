import { Hono } from "hono";
import { getDb } from "../db.mjs";
import {
  evaluateItemAgainstConfig,
  extractItemIdFromInput,
  fetchMercariItemForTest,
} from "../watcher_test_filter_core.mjs";

export const watcherTestFilterRoutes = new Hono();

watcherTestFilterRoutes.post("/watcher/test-filter", async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const itemId = extractItemIdFromInput(body.url || body.itemId || "");
  if (!itemId) return c.json({ error: "Link hoặc mã sản phẩm Mercari không hợp lệ (cần m...)" }, 400);

  const db = getDb(c.env);
  const [settingsRs, blockedRs, vipRs] = await Promise.all([
    db.execute("SELECT key, value FROM mercari_settings"),
    db.execute("SELECT seller_id FROM mercari_blocked_sellers").catch(() => ({ rows: [] })),
    db.execute("SELECT seller_id FROM mercari_vip_sellers").catch(() => ({ rows: [] })),
  ]);

  const settings = {};
  for (const row of settingsRs.rows) settings[String(row.key)] = String(row.value);
  const blockedSellers = new Set(blockedRs.rows.map((r) => String(r.seller_id)));
  const vipSellers = new Set(vipRs.rows.map((r) => String(r.seller_id)));

  let watchFilter = { include: "", exclude: "", priceRules: "", useMaxPriceTable: false };
  const watchId = Number(body.watchId || 0);
  if (watchId > 0 && settings[`watch_filter:${watchId}`]) {
    try {
      const parsed = JSON.parse(settings[`watch_filter:${watchId}`]);
      watchFilter = {
        include: typeof parsed.include === "string" ? parsed.include : "",
        exclude: typeof parsed.exclude === "string" ? parsed.exclude : "",
        priceRules: typeof parsed.priceRules === "string" ? parsed.priceRules : "",
        useMaxPriceTable: Boolean(parsed.useMaxPriceTable),
      };
    } catch {}
  }

  const fetched = await fetchMercariItemForTest(itemId, {
    countryCode: settings.country_code || "JP",
  });
  if (!fetched.ok) return c.json({ error: fetched.error }, 502);

  const result = evaluateItemAgainstConfig({
    item: fetched.item,
    blockedSellers,
    vipSellers,
    watchFilter,
    settings,
  });
  return c.json(result);
});
