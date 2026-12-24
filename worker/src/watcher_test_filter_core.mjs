import { detectAppleModelCode } from "../../mercari-watcher/src/apple_model_codes.mjs";
import {
  extractItemInfo,
  isBatteryBelowMin,
  matchesDescriptionFilter,
  parseMinBattery,
  shortenTitle,
} from "../../mercari-watcher/src/description_filter.mjs";
import {
  detectCellular,
  detectProductInfoConflict,
  detectStorageGb,
  evaluateMaxPriceTable,
  parseMaxPriceTable,
} from "../../mercari-watcher/src/max_price_table.mjs";

const ITEM_DETAIL_URL = "https://api.mercari.jp/items/get";
const SEARCH_URL = "https://api.mercari.jp/v2/entities:search";

function bytesToBase64Url(bytes) {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function jsonToBase64Url(obj) {
  return bytesToBase64Url(new TextEncoder().encode(JSON.stringify(obj)));
}

async function buildWebDpop(htu, htm) {
  const keyPair = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"],
  );
  const { alg: _a, ext: _e, key_ops: _k, ...jwk } = await crypto.subtle.exportKey("jwk", keyPair.publicKey);
  const header = jsonToBase64Url({ typ: "dpop+jwt", alg: "ES256", jwk });
  const payload = jsonToBase64Url({
    iat: Math.floor(Date.now() / 1000),
    jti: crypto.randomUUID(),
    htu,
    htm,
    uuid: crypto.randomUUID(),
  });
  const input = `${header}.${payload}`;
  const sig = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    keyPair.privateKey,
    new TextEncoder().encode(input),
  );
  return `${input}.${bytesToBase64Url(new Uint8Array(sig))}`;
}

/** Extract a Mercari item ID (m...) from a full URL or raw ID string. */
export function extractItemIdFromInput(raw) {
  const text = String(raw || "").trim();
  const m = text.match(/\b(m\d{5,})\b/i);
  return m ? m[1] : "";
}

/** Fetch live Mercari item details and auction flag using Web Crypto DPoP. */
export async function fetchMercariItemForTest(itemId, { countryCode = "JP", fetchImpl = fetch } = {}) {
  const dpop = await buildWebDpop(ITEM_DETAIL_URL, "GET");
  const baseHeaders = {
    accept: "application/json, text/plain, */*",
    "X-Platform": "web",
    "X-Country-Code": countryCode || "JP",
    DPoP: dpop,
    origin: "https://jp.mercari.com",
    referer: `https://jp.mercari.com/item/${encodeURIComponent(itemId)}`,
    "user-agent":
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
    "accept-language": "ja",
  };
  const res = await fetchImpl(`${ITEM_DETAIL_URL}?id=${encodeURIComponent(itemId)}&include_item_attributes=true`, {
    method: "GET",
    headers: baseHeaders,
  });
  if (res.status !== 200) {
    return { ok: false, error: `Mercari API trả về HTTP ${res.status}` };
  }
  const parsed = await res.json();
  const d = parsed?.data || {};
  const rawAttrs = Array.isArray(d.item_attributes) ? d.item_attributes : [];
  const attributes = [];
  for (const a of rawAttrs) {
    if (!a || a.show_on_ui === false || !a.text) continue;
    const vals = Array.isArray(a.values) ? a.values.map((v) => String(v?.text ?? "").trim()).filter(Boolean) : [];
    if (vals.length) attributes.push({ name: String(a.text).trim(), value: vals.join(", ") });
  }
  const sellerId = String(d.seller?.id || "").trim();
  let isAuction = Boolean(d.auction || d.auction_info);
  if (!isAuction && d.status === "on_sale" && sellerId && d.name) {
    try {
      const searchDpop = await buildWebDpop(SEARCH_URL, "POST");
      const sRes = await fetchImpl(SEARCH_URL, {
        method: "POST",
        headers: { ...baseHeaders, "content-type": "application/json", DPoP: searchDpop },
        body: JSON.stringify({
          userId: "",
          pageSize: 20,
          pageToken: "",
          searchSessionId: crypto.randomUUID(),
          source: "BaseSerp",
          indexRouting: "INDEX_ROUTING_UNSPECIFIED",
          serviceFrom: "suruga",
          withAuction: true,
          laplaceDeviceUuid: crypto.randomUUID(),
          searchCondition: {
            keyword: String(d.name).slice(0, 20),
            sort: "SORT_CREATED_TIME",
            order: "ORDER_DESC",
            status: ["STATUS_ON_SALE"],
            sellerId: [sellerId],
          },
        }),
      });
      if (sRes.ok) {
        const sj = await sRes.json();
        const hit = (sj.items || []).find((it) => String(it.id) === itemId);
        if (hit && hit.auction) isAuction = true;
      }
    } catch { }
  }
  return {
    ok: true,
    item: {
      id: itemId,
      name: String(d.name || "").trim(),
      price: Number(d.price || 0),
      status: String(d.status || "").trim(),
      sellerId,
      description: String(d.description || "").trim(),
      attributes,
      isAuction,
    },
  };
}

function splitCsv(raw) {
  return String(raw || "")
    .split(/[\r\n,]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Evaluate a fetched Mercari item against live watcher filters and return pass/fail breakdown. */
export function evaluateItemAgainstConfig({
  item,
  blockedSellers = new Set(),
  vipSellers = new Set(),
  watchFilter = { include: "", exclude: "", priceRules: "", useMaxPriceTable: false },
  settings = {},
}) {
  const titleAbbreviations = settings.title_abbreviations ?? undefined;
  const aliasesText = titleAbbreviations ?? settings.normalize_aliases ?? undefined;
  const defectsText = settings.defect_keywords ?? undefined;
  const attrText = (item.attributes || []).map((a) => `${a.name}: ${a.value}`).join("\n");
  const fullDesc = `${item.description || ""}\n${attrText}`;
  const info = extractItemInfo(`${item.name}\n${fullDesc}`, { defectsText });
  const shortName = shortenTitle(item.name, titleAbbreviations, { stripBattery: info.batteryPercent !== null });
  const detectedGb = detectStorageGb(`${item.name}\n${fullDesc}`);
  const codeInfo = detectAppleModelCode(`${item.name}\n${fullDesc}`);
  const resolvedGb = detectedGb ?? codeInfo?.gb ?? null;
  const isCellular = detectCellular(`${item.name}\n${fullDesc}`) || Boolean(codeInfo?.cellular);

  const checks = [];
  let passed = true;

  if (item.isAuction) {
    passed = false;
    checks.push({ step: "Đấu giá (Auction)", ok: false, detail: "Là bài đấu giá → bị chặn" });
  } else {
    checks.push({ step: "Đấu giá (Auction)", ok: true, detail: `Bài bán thường (${item.status || "unknown"})` });
  }

  if (item.sellerId && blockedSellers.has(item.sellerId)) {
    passed = false;
    checks.push({ step: "Block Seller", ok: false, detail: `Seller ${item.sellerId} đang nằm trong Block list` });
  } else {
    const vipTag = item.sellerId && vipSellers.has(item.sellerId) ? " (⭐VIP)" : "";
    checks.push({ step: "Block Seller", ok: true, detail: `Seller ${item.sellerId || "—"}${vipTag} hợp lệ` });
  }

  const maxPriceTableRaw = settings.max_price_table || "";
  const conflict = detectProductInfoConflict({
    name: item.name,
    description: fullDesc,
    tableRaw: maxPriceTableRaw,
    aliasesText,
    titleAbbreviations,
  });
  const batteryConflict = Boolean(conflict && conflict.reason.startsWith("conflict:battery:"));

  const minBattery = parseMinBattery(settings.min_battery_percent);
  if (batteryConflict) {
    checks.push({ step: "Pin tối thiểu", ok: true, detail: `⚠️ ${conflict.detail} → cho qua lọc pin` });
  } else if (minBattery > 0) {
    if (isBatteryBelowMin(info, minBattery)) {
      passed = false;
      const shown = info.batteryUnder ? `<${info.batteryPercent}%` : `${info.batteryPercent}%`;
      checks.push({ step: "Pin tối thiểu", ok: false, detail: `Pin ${shown} thấp hơn ngưỡng ${minBattery}% → bị chặn` });
    } else if (info.batteryPercent !== null) {
      const shown = info.batteryUnder ? `<${info.batteryPercent}%` : `${info.batteryPercent}%`;
      checks.push({ step: "Pin tối thiểu", ok: true, detail: `Pin ${shown} đạt ngưỡng ≥ ${minBattery}%` });
    } else {
      checks.push({ step: "Pin tối thiểu", ok: true, detail: `Không ghi % pin → cho qua (ngưỡng ≥ ${minBattery}%)` });
    }
  } else {
    checks.push({ step: "Pin tối thiểu", ok: true, detail: "Đang tắt (0%)" });
  }

  const includeKeywords = splitCsv(watchFilter.include);
  const globalExcludeKeywords = splitCsv(settings.global_exclude_keywords || "");
  const excludeKeywords = [...new Set([...splitCsv(watchFilter.exclude), ...globalExcludeKeywords])];
  if (excludeKeywords.length) {
    const ex = matchesDescriptionFilter({
      name: item.name,
      description: fullDesc,
      excludeKeywords,
      aliasesText,
      defectsText,
      titleAbbreviations,
    });
    if (!ex.matched) {
      passed = false;
      checks.push({ step: "Từ khóa chặn (Exclude)", ok: false, detail: `Bị chặn: ${ex.reason}` });
    }
  }

  if (conflict) {
    checks.push({
      step: "Đồng nhất thông tin",
      ok: true,
      detail: `⚠️ ${conflict.detail} → cho qua lọc include & bảng giá (vẫn giữ lọc từ khóa chặn)`,
    });
  } else {
    if (includeKeywords.length || excludeKeywords.length) {
      const wf = matchesDescriptionFilter({
        name: item.name,
        description: fullDesc,
        price: item.price,
        includeKeywords,
        aliasesText,
        defectsText,
        titleAbbreviations,
      });
      if (!wf.matched) {
        passed = false;
        checks.push({ step: "Lọc từ khóa (Watch & Report)", ok: false, detail: `Bị chặn: ${wf.reason}` });
      } else {
        checks.push({ step: "Lọc từ khóa (Watch & Report)", ok: true, detail: "Đạt bộ lọc từ khóa" });
      }
    } else {
      checks.push({ step: "Lọc từ khóa (Watch & Report)", ok: true, detail: "Không đặt lọc từ khóa riêng" });
    }

    const parsedTable = maxPriceTableRaw ? parseMaxPriceTable(maxPriceTableRaw) : null;
    const shouldUseTable = Boolean(parsedTable && parsedTable.rows.some((r) => r.maxPrice > 0));
    if (shouldUseTable) {
      const pt = evaluateMaxPriceTable({
        name: item.name,
        description: fullDesc,
        price: item.price,
        tableRaw: parsedTable,
        aliasesText,
        titleAbbreviations,
      });
      if (!pt.matched) {
        passed = false;
        const modelInfo = pt.row ? `${pt.row.label || pt.row.id} (trần ¥${Number(pt.ceiling || 0).toLocaleString("ja-JP")})` : pt.reason;
        checks.push({ step: "Bảng Giá Trần chung", ok: false, detail: `Bị chặn: ${modelInfo} [${pt.reason}]` });
      } else {
        const modelInfo =
          pt.row && pt.ceiling
            ? `Khớp ${pt.row.label || pt.row.id} · trần ¥${Number(pt.ceiling).toLocaleString("ja-JP")}`
            : pt.reason && pt.reason.startsWith("missing_storage:")
              ? `Khớp ${pt.row?.label || pt.row?.id} nhưng không ghi dung lượng (GB) → cho qua`
              : "Không trùng model có giá trần → cho qua";
        checks.push({ step: "Bảng Giá Trần chung", ok: true, detail: `Đạt (${modelInfo})` });
      }
    } else {
      checks.push({ step: "Bảng Giá Trần chung", ok: true, detail: "Chưa bật cho Watch này" });
    }
  }

  return {
    passed,
    item: {
      id: item.id,
      name: item.name,
      shortName,
      price: item.price,
      status: item.status,
      sellerId: item.sellerId,
      batteryPercent: info.batteryPercent,
      batteryUnder: Boolean(info.batteryUnder),
      modelCode: codeInfo ? `${codeInfo.code} → ${codeInfo.label}` : null,
      storage: resolvedGb ? (resolvedGb >= 1024 ? `${resolvedGb / 1024}TB` : `${resolvedGb}GB`) : info.storage,
      isCellular,
      defects: info.defects.map((d) => d.label),
    },
    checks,
  };
}
