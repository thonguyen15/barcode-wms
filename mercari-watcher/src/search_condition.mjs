const SORT_MAP = {
  created_time: "SORT_CREATED_TIME",
  num_likes: "SORT_NUM_LIKES",
  score: "SORT_SCORE",
  price: "SORT_PRICE",
};

const STATUS_MAP = {
  on_sale: "STATUS_ON_SALE",
  trading: "STATUS_TRADING",
  sold_out: "STATUS_SOLD_OUT",
};

const SHIPPING_METHOD_MAP = {
  anonymous: "SHIPPING_METHOD_ANONYMOUS",
  japan_post: "SHIPPING_METHOD_JAPAN_POST",
  no_option: "SHIPPING_METHOD_NO_OPTION",
};

const UUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

function csvToInts(value) {
  if (value == null) return [];
  return value.split(",").map(Number);
}

function statusListFrom(value) {
  if (value == null) return [];
  const list = value
    .split("|")
    .join(",")
    .split(",")
    .map((s) => STATUS_MAP[s] ?? "STATUS_DEFAULT");
  const withTrading = list.includes("STATUS_SOLD_OUT")
    ? [...list, "STATUS_TRADING"]
    : list;
  return [...new Set(withTrading)];
}

function sizeIdFrom(value) {
  if (!value) return [];
  const tokens = value.split(",");
  const [first, ...rest] = tokens;
  if (first && first.includes("g")) {
    return rest.length ? rest : [first];
  }
  return tokens;
}

function attributesFromQuery(params) {
  const out = [];
  for (const [key, value] of params.entries()) {
    if ((key === "date" || UUID_RE.test(key)) && !!value) {
      out.push({ id: key, values: value.split(",") });
    }
  }
  return out;
}

/** Parse a Mercari search URL into the searchCondition the entities:search API expects. */
export function parseMercariSearchUrl(rawUrl) {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== "https:" || parsed.host !== "jp.mercari.com") {
    throw new Error("URL phải là https://jp.mercari.com/...");
  }
  const q = parsed.searchParams;
  return {
    keyword: q.get("keyword") ?? "",
    excludeKeyword: q.get("exclude_keyword") ?? "",
    sort: SORT_MAP[q.get("sort")] ?? "SORT_DEFAULT",
    order: q.get("order") === "asc" ? "ORDER_ASC" : "ORDER_DESC",
    status: statusListFrom(q.get("status")),
    sizeId: sizeIdFrom(q.get("size_id")),
    categoryId: csvToInts(q.get("category_id")),
    brandId: csvToInts(q.get("brand_id")),
    sellerId: q.get("seller_id")?.split(",") ?? [],
    priceMin: Number(q.get("price_min")) || 0,
    priceMax: Number(q.get("price_max")) || 0,
    itemConditionId: csvToInts(q.get("item_condition_id")),
    shippingPayerId: csvToInts(q.get("shipping_payer_id")),
    shippingFromArea: csvToInts(q.get("shipping_from_area")),
    shippingMethod:
      q.get("shipping_method")
        ?.split(",")
        .map((s) => SHIPPING_METHOD_MAP[s] ?? "SHIPPING_METHOD_DEFAULT") ?? [],
    colorId: csvToInts(q.get("color_id")),
    hasCoupon: !!q.get("has_coupon"),
    createdAfterDate: undefined,
    attributes: attributesFromQuery(q),
    itemTypes:
      q.get("item_types")
        ?.split(",")
        .map((s) => (s === "beyond" ? "ITEM_TYPE_BEYOND" : "ITEM_TYPE_MERCARI")) ?? [],
    skuIds: q.get("sku_ids")?.split(",") ?? [],
    shopIds: q.get("shop_ids")?.split(",") ?? [],
    excludeShippingMethodIds: [],
  };
}
