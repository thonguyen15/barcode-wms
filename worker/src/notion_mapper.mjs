import { extractTrackingCode, normalizeProductLink, resolveTrackingHref } from "./order_utils.mjs";

/** Extract a canonical hyphenated Notion UUID from a raw ID or Notion page/database URL. */
export function extractNotionId(input) {
  const s = String(input || "").trim();
  if (!s) return "";
  const hyphenated = s.match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i);
  if (hyphenated) return hyphenated[1].toLowerCase();
  const compact = s.match(/([0-9a-f]{32})/i);
  if (!compact) return "";
  const h = compact[1].toLowerCase();
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

function normPropKey(name) {
  return String(name || "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s_-]+/g, "");
}

/** Find a Notion database property matching any alias and allowed type. */
export function findNotionProperty(properties, aliases, allowedTypes) {
  const entries = Object.entries(properties || {});
  for (const alias of aliases) {
    const target = normPropKey(alias);
    const exact = entries.find(([k, v]) => normPropKey(k) === target && allowedTypes.includes(v.type));
    if (exact) return { name: exact[0], type: exact[1].type };
  }
  for (const alias of aliases) {
    const target = normPropKey(alias);
    const partial = entries.find(([k, v]) => normPropKey(k).startsWith(target) && allowedTypes.includes(v.type));
    if (partial) return { name: partial[0], type: partial[1].type };
  }
  return null;
}

/** Parse a Notion month page title like "12/2026" or "2026-12" into "YYYY-MM". */
export function parseMonthKey(title) {
  const s = String(title || "").trim();
  const mdy = s.match(/^(\d{1,2})\s*[/.-]\s*(\d{4})$/);
  if (mdy) return `${mdy[2]}-${String(Number(mdy[1])).padStart(2, "0")}`;
  const ymd = s.match(/^(\d{4})\s*[/.-]\s*(\d{1,2})$/);
  if (ymd) return `${ymd[1]}-${String(Number(ymd[2])).padStart(2, "0")}`;
  return "";
}

function richTextValue(text) {
  const s = String(text || "").trim().slice(0, 1900);
  return { rich_text: s ? [{ text: { content: s } }] : [] };
}

function formatTextOrSelect(type, text) {
  const s = String(text || "").trim();
  if (type === "select") return { select: s ? { name: s.slice(0, 100) } : null };
  if (type === "status") return { status: s ? { name: s.slice(0, 100) } : null };
  return richTextValue(s);
}

/** Map a WMS calendar order row onto matching writable Notion database properties. */
export function buildNotionProperties(item, schema, { monthRelation = null } = {}) {
  const props = schema?.properties || {};
  const out = {};
  const mapped = [];

  const titleEntry = Object.entries(props).find(([, v]) => v.type === "title");
  if (titleEntry) {
    const baseName = String(item.name || item.package_id || `#${item.id}`).trim();
    const serial = String(item.serial_clean || item.serial_raw || "").trim();
    const fullTitle =
      serial && !baseName.toUpperCase().includes(serial.toUpperCase()) ? `${baseName} - ${serial}` : baseName;
    out[titleEntry[0]] = { title: [{ text: { content: fullTitle.slice(0, 200) } }] };
    mapped.push(titleEntry[0]);
  }

  const dateProp = findNotionProperty(props, ["date", "order_date", "orderdate", "ngaydat", "ngàyđặt"], ["date"]);
  if (dateProp && item.order_date) {
    out[dateProp.name] = { date: { start: String(item.order_date).slice(0, 10) } };
    mapped.push(dateProp.name);
  }

  const buyProp = findNotionProperty(props, ["price_tag", "buy_price", "buyprice", "giamua", "giámua"], ["number"]);
  if (buyProp) {
    out[buyProp.name] = { number: Number(item.buy_price || 0) };
    mapped.push(buyProp.name);
  }

  const sellProp = findNotionProperty(
    props,
    ["predict_sold_price", "predict_sell", "predict_sell_price", "predicts", "sold_price", "sell_price", "giaban", "giábán"],
    ["number"],
  );
  if (sellProp) {
    out[sellProp.name] = { number: Number(item.sold_price || 0) };
    mapped.push(sellProp.name);
  }

  const shipProp = findNotionProperty(
    props,
    ["shipping_fee", "shipping", "ship_fee", "shipfee", "phiship", "phíship"],
    ["select", "number"],
  );
  if (shipProp) {
    const fee = Math.round(Number(item.ship_fee || 0));
    out[shipProp.name] =
      shipProp.type === "select" ? { select: fee > 0 ? { name: String(fee) } : null } : { number: fee };
    mapped.push(shipProp.name);
  }

  const urlProp = findNotionProperty(props, ["url", "link", "linksp"], ["url", "rich_text"]);
  if (urlProp) {
    const normUrl = normalizeProductLink(item.link || "");
    const validUrl = /^https?:\/\//i.test(normUrl) ? normUrl : null;
    out[urlProp.name] = urlProp.type === "url" ? { url: validUrl } : richTextValue(normUrl);
    mapped.push(urlProp.name);
  }

  const postedProp = findNotionProperty(props, ["posted", "is_posted", "dangban"], ["checkbox"]);
  if (postedProp) {
    out[postedProp.name] = { checkbox: Boolean(Number(item.is_posted || 0)) };
    mapped.push(postedProp.name);
  }

  const isSold = item.status === "SOLD" || item.status === "SHIPPED";
  const soldProp = findNotionProperty(props, ["sold", "is_sold", "daban"], ["checkbox"]);
  if (soldProp) {
    out[soldProp.name] = { checkbox: isSold };
    mapped.push(soldProp.name);
  }

  const soldDateProp = findNotionProperty(props, ["sold_date", "solddate", "ngayban"], ["date"]);
  if (soldDateProp) {
    const soldYmd = isSold ? String(item.shipped_at || item.updated_at || "").slice(0, 10) : "";
    out[soldDateProp.name] = { date: /^\d{4}-\d{2}-\d{2}$/.test(soldYmd) ? { start: soldYmd } : null };
    mapped.push(soldDateProp.name);
  }

  const statusProp = findNotionProperty(props, ["status", "trangthai", "trạngthái"], ["select", "status", "rich_text"]);
  if (statusProp) {
    out[statusProp.name] = formatTextOrSelect(statusProp.type, item.status || "ORDERED");
    mapped.push(statusProp.name);
  }

  const catProp = findNotionProperty(props, ["product_property", "category", "loai", "loại"], ["select", "rich_text"]);
  if (catProp) {
    let catVal = String(item.category || "").trim();
    const opts = props[catProp.name]?.select?.options;
    if (catProp.type === "select" && Array.isArray(opts) && opts.length && catVal) {
      const targetKey = normPropKey(catVal);
      const exact = opts.find((o) => normPropKey(o.name) === targetKey);
      const bandOpt =
        targetKey === "band" ? opts.find((o) => normPropKey(o.name) === "applewatchband") : null;
      if (exact) catVal = exact.name;
      else if (bandOpt) catVal = bandOpt.name;
      else if (opts.some((o) => o.name === "else")) catVal = "else";
    }
    out[catProp.name] = formatTextOrSelect(catProp.type, catVal);
    mapped.push(catProp.name);
  }

  const kindProp = findNotionProperty(props, ["properties"], ["select"]);
  if (kindProp) {
    out[kindProp.name] = { select: { name: "stock" } };
    mapped.push(kindProp.name);
  }

  if (monthRelation?.propName && monthRelation?.pageId) {
    out[monthRelation.propName] = { relation: [{ id: monthRelation.pageId }] };
    mapped.push(monthRelation.propName);
  }

  const mvdProp = findNotionProperty(props, ["mvd", "tracking", "mavandon"], ["rich_text", "url"]);
  if (mvdProp) {
    const code = extractTrackingCode(item.mvd || "");
    const href = resolveTrackingHref(item.mvd || "", item.tracking_carrier || "");
    out[mvdProp.name] = mvdProp.type === "url" ? { url: href || null } : richTextValue(code);
    mapped.push(mvdProp.name);
  }

  const serialProp = findNotionProperty(props, ["serial", "serial_clean", "sn"], ["rich_text"]);
  if (serialProp) {
    out[serialProp.name] = richTextValue(item.serial_clean || item.serial_raw || "");
    mapped.push(serialProp.name);
  }

  const batProp = findNotionProperty(props, ["battery", "pin"], ["rich_text"]);
  if (batProp) {
    out[batProp.name] = richTextValue(item.battery || "");
    mapped.push(batProp.name);
  }

  const condProp = findNotionProperty(props, ["condition", "tinhtrang", "tìnhtrạng"], ["rich_text"]);
  if (condProp) {
    out[condProp.name] = richTextValue(item.condition || "");
    mapped.push(condProp.name);
  }

  const noteProp = findNotionProperty(props, ["note", "ghichu", "ghichú"], ["rich_text"]);
  if (noteProp) {
    const noteText = String(item.note || "").trim();
    out[noteProp.name] = richTextValue(noteText.toLowerCase() === "no" ? "" : noteText);
    mapped.push(noteProp.name);
  }

  const wmsIdProp = findNotionProperty(props, ["wms_id", "wmsid"], ["number", "rich_text"]);
  if (wmsIdProp) {
    out[wmsIdProp.name] = wmsIdProp.type === "number" ? { number: Number(item.id) } : richTextValue(String(item.id));
    mapped.push(wmsIdProp.name);
  }

  return { properties: out, mapped };
}
