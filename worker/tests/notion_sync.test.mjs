import test from "node:test";
import assert from "node:assert/strict";
import {
  buildNotionProperties,
  extractNotionId,
  syncOrderToNotion,
} from "../src/notion_sync.mjs";

test("extractNotionId parses raw 32-hex IDs, hyphenated UUIDs, and Notion URLs", () => {
  assert.equal(
    extractNotionId("https://www.notion.so/myworkspace/WMS-Orders-1234567890abcdef1234567890abcdef?v=abc"),
    "12345678-90ab-cdef-1234-567890abcdef",
  );
  assert.equal(
    extractNotionId("12345678-90AB-CDEF-1234-567890ABCDEF"),
    "12345678-90ab-cdef-1234-567890abcdef",
  );
  assert.equal(extractNotionId("invalid"), "");
});

test("buildNotionProperties maps WMS order fields to existing Notion schema and skips formulas", () => {
  const schema = {
    id: "db-1",
    title: "Orders",
    properties: {
      Name: { type: "title" },
      date: { type: "date" },
      sold: { type: "checkbox" },
      posted: { type: "checkbox" },
      price_tag: { type: "number" },
      predict_sell: { type: "number" },
      shipping_fee: { type: "select" },
      predict_profit: { type: "formula" },
      url: { type: "url" },
      sold_date: { type: "date" },
      mvd: { type: "rich_text" },
    },
  };
  const item = {
    id: 42,
    name: "Aw se2 44",
    order_date: "2026-12-15",
    buy_price: 10000,
    sold_price: 14000,
    ship_fee: 210,
    link: "m91350206197",
    is_posted: 1,
    status: "SOLD",
    updated_at: "2026-12-19T12:00:00+09:00",
    mvd: "https://toi.kuronekoyamato.co.jp/cgi-bin/tneko?number01=623238482322",
  };

  const { properties } = buildNotionProperties(item, schema);
  assert.equal(properties.Name.title[0].text.content, "Aw se2 44");
  assert.equal(properties.date.date.start, "2026-12-15");
  assert.equal(properties.price_tag.number, 10000);
  assert.equal(properties.predict_sell.number, 14000);
  assert.deepEqual(properties.shipping_fee, { select: { name: "210" } });
  assert.equal(properties.url.url, "https://jp.mercari.com/item/m91350206197");
  assert.equal(properties.posted.checkbox, true);
  assert.equal(properties.sold.checkbox, true);
  assert.equal(properties.sold_date.date.start, "2026-12-19");
  assert.equal(properties.mvd.rich_text[0].text.content, "623238482322");
  assert.equal("predict_profit" in properties, false);
});

test("buildNotionProperties maps JP BUSINESS template fields (predict_sold_price, product_property, properties, month)", () => {
  const schema = {
    id: "db-jp",
    title: "Calendar",
    properties: {
      Name: { type: "title" },
      date: { type: "date" },
      predict_sold_price: { type: "number" },
      product_property: {
        type: "select",
        select: { options: [{ name: "ipad" }, { name: "apple_watch" }, { name: "apple_watch_band" }, { name: "else" }] },
      },
      properties: { type: "select", select: { options: [{ name: "stock" }, { name: "salary" }] } },
      month: { type: "relation", relation: { database_id: "b8dc3c6d-82de-8344-a069-8121e435745e" } },
    },
  };
  const { properties } = buildNotionProperties(
    { id: 9, name: "Watch Band", serial_clean: "XP4Y9FK4DW", order_date: "2026-12-22", sold_price: 8000, category: "band" },
    schema,
    { monthRelation: { propName: "month", pageId: "731c3c6d-82de-8327-9840-81edd441b564" } },
  );
  assert.equal(properties.Name.title[0].text.content, "Watch Band - XP4Y9FK4DW");
  assert.equal(properties.predict_sold_price.number, 8000);
  assert.deepEqual(properties.product_property, { select: { name: "apple_watch_band" } });
  assert.deepEqual(properties.properties, { select: { name: "stock" } });
  assert.deepEqual(properties.month, { relation: [{ id: "731c3c6d-82de-8327-9840-81edd441b564" }] });
});

test("syncOrderToNotion creates, updates, and archives pages and skips non-orders", async () => {
  const row = {
    id: 7,
    is_order: 1,
    is_deleted: 0,
    name: "iPad Air 5",
    order_date: "2026-12-19",
    buy_price: 45000,
    sold_price: 55000,
    ship_fee: 850,
    status: "ORDERED",
    notion_page_id: null,
  };
  const calls = [];
  const mockDb = {
    execute: async (q) => {
      const sql = typeof q === "string" ? q : q.sql;
      if (sql.includes("kv_store")) {
        return {
          rows: [
            {
              value: JSON.stringify({
                enabled: true,
                token: "ntn_test_token",
                database_id: "1234567890abcdef1234567890abcdef",
              }),
            },
          ],
        };
      }
      if (sql.includes("UPDATE items SET notion_page_id")) {
        row.notion_page_id = q.args[0];
        return { rows: [] };
      }
      if (sql.includes("SELECT * FROM items")) {
        return { rows: [row] };
      }
      return { rows: [] };
    },
  };
  const fetchImpl = async (url, opts = {}) => {
    calls.push({ url, method: opts.method || "GET", body: opts.body ? JSON.parse(opts.body) : null });
    if (url.includes("/databases/")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          id: "12345678-90ab-cdef-1234-567890abcdef",
          title: [{ plain_text: "WMS Calendar" }],
          properties: { Name: { type: "title" }, date: { type: "date" }, price_tag: { type: "number" } },
        }),
      };
    }
    if (url.endsWith("/pages") && opts.method === "POST") {
      return { ok: true, status: 200, json: async () => ({ id: "page-abc-123" }) };
    }
    return { ok: true, status: 200, json: async () => ({ id: "page-abc-123" }) };
  };
  const env = { __DB_CLIENT: mockDb };

  const created = await syncOrderToNotion(env, 7, { fetchImpl });
  assert.equal(created.ok, true);
  assert.equal(created.action, "created");
  assert.equal(row.notion_page_id, "page-abc-123");

  row.buy_price = 44000;
  const updated = await syncOrderToNotion(env, 7, { fetchImpl });
  assert.equal(updated.ok, true);
  assert.equal(updated.action, "updated");

  row.is_deleted = 1;
  const archived = await syncOrderToNotion(env, 7, { fetchImpl });
  assert.equal(archived.ok, true);
  assert.equal(archived.action, "archived");
  assert.equal(calls.at(-1).body.archived, true);

  row.is_order = 0;
  row.is_deleted = 0;
  const skipped = await syncOrderToNotion(env, 7, { fetchImpl });
  assert.equal(skipped.skipped, "not_order");
});
