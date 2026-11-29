import { test } from "node:test";
import assert from "node:assert/strict";
import { parseMercariSearchUrl } from "../src/search_condition.mjs";

const BASE = "https://jp.mercari.com/search";

test("keyword defaults to empty string", () => {
  assert.equal(parseMercariSearchUrl(`${BASE}`).keyword, "");
});

test("keyword is read as given", () => {
  assert.equal(parseMercariSearchUrl(`${BASE}?keyword=MacBook%20Pro`).keyword, "MacBook Pro");
});

test("exclude_keyword maps to excludeKeyword", () => {
  const c = parseMercariSearchUrl(`${BASE}?keyword=x&exclude_keyword=%E3%82%B1%E3%83%BC%E3%82%B9`);
  assert.equal(c.excludeKeyword, "ケース");
});

test("unknown sort falls back to SORT_DEFAULT and a known sort maps", () => {
  assert.equal(parseMercariSearchUrl(`${BASE}?keyword=x`).sort, "SORT_DEFAULT");
  assert.equal(parseMercariSearchUrl(`${BASE}?keyword=x&sort=created_time`).sort, "SORT_CREATED_TIME");
  assert.equal(parseMercariSearchUrl(`${BASE}?keyword=x&sort=num_likes`).sort, "SORT_NUM_LIKES");
  assert.equal(parseMercariSearchUrl(`${BASE}?keyword=x&sort=score`).sort, "SORT_SCORE");
  assert.equal(parseMercariSearchUrl(`${BASE}?keyword=x&sort=price`).sort, "SORT_PRICE");
  assert.equal(parseMercariSearchUrl(`${BASE}?keyword=x&sort=bogus`).sort, "SORT_DEFAULT");
});

test("order: only asc maps to ORDER_ASC", () => {
  assert.equal(parseMercariSearchUrl(`${BASE}?keyword=x&order=asc`).order, "ORDER_ASC");
  assert.equal(parseMercariSearchUrl(`${BASE}?keyword=x&order=desc`).order, "ORDER_DESC");
  assert.equal(parseMercariSearchUrl(`${BASE}?keyword=x`).order, "ORDER_DESC");
});

test("status maps, sold_out adds trading, duplicates are removed", () => {
  assert.deepEqual(parseMercariSearchUrl(`${BASE}?keyword=x&status=sold_out`).status, [
    "STATUS_SOLD_OUT",
    "STATUS_TRADING",
  ]);
  assert.deepEqual(parseMercariSearchUrl(`${BASE}?keyword=x&status=on_sale|trading`).status, [
    "STATUS_ON_SALE",
    "STATUS_TRADING",
  ]);
  assert.deepEqual(parseMercariSearchUrl(`${BASE}?keyword=x&status=on_sale,sold_out`).status, [
    "STATUS_ON_SALE",
    "STATUS_SOLD_OUT",
    "STATUS_TRADING",
  ]);
  assert.deepEqual(parseMercariSearchUrl(`${BASE}?keyword=x&status=trading|trading`).status, ["STATUS_TRADING"]);
  assert.deepEqual(parseMercariSearchUrl(`${BASE}?keyword=x&status=bogus`).status, ["STATUS_DEFAULT"]);
  assert.deepEqual(parseMercariSearchUrl(`${BASE}?keyword=x`).status, []);
});

test("size_id: a g-group first token is dropped, a lone g token stays", () => {
  assert.deepEqual(parseMercariSearchUrl(`${BASE}?keyword=x&size_id=g751,g752`).sizeId, ["g752"]);
  assert.deepEqual(parseMercariSearchUrl(`${BASE}?keyword=x&size_id=g751`).sizeId, ["g751"]);
  assert.deepEqual(parseMercariSearchUrl(`${BASE}?keyword=x&size_id=123,456`).sizeId, ["123", "456"]);
  assert.deepEqual(parseMercariSearchUrl(`${BASE}?keyword=x`).sizeId, []);
});

test("csvToInts fields map comma lists to numbers and an empty value to [0]", () => {
  assert.deepEqual(parseMercariSearchUrl(`${BASE}?keyword=x&category_id=5,186`).categoryId, [5, 186]);
  assert.deepEqual(parseMercariSearchUrl(`${BASE}?keyword=x&category_id=`).categoryId, [0]);
  assert.deepEqual(parseMercariSearchUrl(`${BASE}?keyword=x&category_id`).categoryId, [0]);
  assert.deepEqual(parseMercariSearchUrl(`${BASE}?keyword=x&brand_id=1276`).brandId, [1276]);
  assert.deepEqual(parseMercariSearchUrl(`${BASE}?keyword=x&color_id=1,2,3`).colorId, [1, 2, 3]);
  assert.deepEqual(parseMercariSearchUrl(`${BASE}?keyword=x&item_condition_id=1,2,3,4`).itemConditionId, [1, 2, 3, 4]);
  assert.deepEqual(parseMercariSearchUrl(`${BASE}?keyword=x&shipping_payer_id=2`).shippingPayerId, [2]);
  assert.deepEqual(parseMercariSearchUrl(`${BASE}?keyword=x&shipping_from_area=13,14`).shippingFromArea, [13, 14]);
});

test("seller_id keeps string values", () => {
  assert.deepEqual(parseMercariSearchUrl(`${BASE}?keyword=x&seller_id=1,2`).sellerId, ["1", "2"]);
  assert.deepEqual(parseMercariSearchUrl(`${BASE}?keyword=x`).sellerId, []);
});

test("price bounds: empty strings and garbage become 0", () => {
  assert.equal(parseMercariSearchUrl(`${BASE}?keyword=x&price_min=&price_max=`).priceMin, 0);
  assert.equal(parseMercariSearchUrl(`${BASE}?keyword=x&price_min=&price_max=`).priceMax, 0);
  assert.equal(parseMercariSearchUrl(`${BASE}?keyword=x&price_min=5000&price_max=40000`).priceMin, 5000);
  assert.equal(parseMercariSearchUrl(`${BASE}?keyword=x&price_max=872675`).priceMax, 872675);
});

test("shipping_method maps known values and defaults unknown ones", () => {
  assert.deepEqual(
    parseMercariSearchUrl(`${BASE}?keyword=x&shipping_method=anonymous,japan_post`).shippingMethod,
    ["SHIPPING_METHOD_ANONYMOUS", "SHIPPING_METHOD_JAPAN_POST"],
  );
  assert.deepEqual(
    parseMercariSearchUrl(`${BASE}?keyword=x&shipping_method=bogus`).shippingMethod,
    ["SHIPPING_METHOD_DEFAULT"],
  );
  assert.deepEqual(parseMercariSearchUrl(`${BASE}?keyword=x`).shippingMethod, []);
});

test("item_types: beyond maps to BEYOND, anything else to MERCARI", () => {
  assert.deepEqual(parseMercariSearchUrl(`${BASE}?keyword=x&item_types=mercari,beyond`).itemTypes, [
    "ITEM_TYPE_MERCARI",
    "ITEM_TYPE_BEYOND",
  ]);
  assert.deepEqual(parseMercariSearchUrl(`${BASE}?keyword=x&item_types=bogus`).itemTypes, ["ITEM_TYPE_MERCARI"]);
  assert.deepEqual(parseMercariSearchUrl(`${BASE}?keyword=x`).itemTypes, []);
});

test("has_coupon is true for any non-empty value", () => {
  assert.equal(parseMercariSearchUrl(`${BASE}?keyword=x&has_coupon=true`).hasCoupon, true);
  assert.equal(parseMercariSearchUrl(`${BASE}?keyword=x&has_coupon=false`).hasCoupon, true);
  assert.equal(parseMercariSearchUrl(`${BASE}?keyword=x`).hasCoupon, false);
});

test("attributes collect uuid keys and date in URL order", () => {
  const c = parseMercariSearchUrl(`${BASE}?keyword=x&6a1d5f5e-0b3a-4c3e-9a1f-2d4c6b8e0a11=10,20&date=3`);
  assert.deepEqual(c.attributes, [
    { id: "6a1d5f5e-0b3a-4c3e-9a1f-2d4c6b8e0a11", values: ["10", "20"] },
    { id: "date", values: ["3"] },
  ]);
});

test("attributes ignore non-uuid keys and empty values", () => {
  const c = parseMercariSearchUrl(`${BASE}?keyword=x&sort=price&date=`);
  assert.deepEqual(c.attributes, []);
});

test("sku_ids and shop_ids keep string values", () => {
  const c = parseMercariSearchUrl(`${BASE}?keyword=x&shop_ids=9&sku_ids=77`);
  assert.deepEqual(c.skuIds, ["77"]);
  assert.deepEqual(c.shopIds, ["9"]);
});

test("excludeShippingMethodIds is always empty and createdAfterDate is undefined", () => {
  const c = parseMercariSearchUrl(`${BASE}?keyword=x`);
  assert.deepEqual(c.excludeShippingMethodIds, []);
  assert.equal(c.createdAfterDate, undefined);
});

test("a non-Mercari host is rejected", () => {
  assert.throws(() => parseMercariSearchUrl("https://example.com/search?keyword=x"), /jp\.mercari\.com/);
});

test("a plain-http URL is rejected", () => {
  assert.throws(() => parseMercariSearchUrl("http://jp.mercari.com/search?keyword=x"), /https/);
});

test("a non-http URL is rejected", () => {
  assert.throws(() => parseMercariSearchUrl("ftp://jp.mercari.com/search?keyword=x"));
});
