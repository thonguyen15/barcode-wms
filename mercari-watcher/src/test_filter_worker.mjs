import { detectAppleModelCode } from "./apple_model_codes.mjs";
import {
  extractItemInfo,
  isBatteryBelowMin,
  matchesDescriptionFilter,
  parseMinBattery,
  shortenTitle,
} from "./description_filter.mjs";
import {
  detectCellular,
  detectProductInfoConflict,
  detectStorageGb,
  evaluateMaxPriceTable,
  parseMaxPriceTable,
} from "./max_price_table.mjs";

const POLL_MS = 4000;
const REQ_PREFIX = "test_filter_req:";
const RES_PREFIX = "test_filter_res:";
const PROFILE_REQ_PREFIX = "profile_check_req:";
const PROFILE_RES_PREFIX = "profile_check_res:";

function splitCsv(raw) {
  return String(raw || "")
    .split(/[\r\n,]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Run live watcher filter evaluation for a single Mercari item ID using Lightsail's API session. */
export async function runTestFilter({
  itemId,
  watchId = 0,
  store,
  settings,
  blockedSellers,
  vipSellers,
  fetchItemStatus,
  searchMercari,
}) {
  const countryCode = settings.get("country_code") || "JP";
  const st = await fetchItemStatus(itemId, { countryCode });
  if (!st.ok) {
    return { ok: false, error: `Mercari API trả về HTTP ${st.httpStatus || "lỗi"}` };
  }

  let isAuction = false;
  if (st.status === "on_sale" && st.sellerId && st.name) {
    try {
      const searchRes = await searchMercari(
        {
          keyword: st.name.slice(0, 20),
          excludeKeyword: "",
          sort: "SORT_CREATED_TIME",
          order: "ORDER_DESC",
          status: ["STATUS_ON_SALE"],
          sellerId: [st.sellerId],
        },
        { pageSize: 20, includeAuctions: true },
      );
      const hit = (searchRes.items || []).find((it) => String(it.id) === itemId);
      if (hit && hit.auction) isAuction = true;
    } catch { }
  }

  const allSettings = await store.getAllSettings();
  let watchFilter = { include: "", exclude: "" };
  if (Number(watchId) > 0 && allSettings[`watch_filter:${Number(watchId)}`]) {
    try {
      const parsed = JSON.parse(allSettings[`watch_filter:${Number(watchId)}`]);
      watchFilter = {
        include: typeof parsed.include === "string" ? parsed.include : "",
        exclude: typeof parsed.exclude === "string" ? parsed.exclude : "",
      };
    } catch { }
  }

  const titleAbbreviations = allSettings.title_abbreviations ?? settings.get("title_abbreviations") ?? undefined;
  const aliasesText = titleAbbreviations ?? allSettings.normalize_aliases ?? undefined;
  const defectsText = allSettings.defect_keywords ?? settings.get("defect_keywords") ?? undefined;
  const attrText = (st.attributes || []).map((a) => `${a.name}: ${a.value}`).join("\n");
  const fullDesc = `${st.description || ""}\n${attrText}`;
  const info = extractItemInfo(`${st.name}\n${fullDesc}`, { defectsText });
  const shortName = shortenTitle(st.name, titleAbbreviations, { stripBattery: info.batteryPercent !== null });
  const detectedGb = detectStorageGb(`${st.name}\n${fullDesc}`);
  const codeInfo = detectAppleModelCode(`${st.name}\n${fullDesc}`);
  const resolvedGb = detectedGb ?? codeInfo?.gb ?? null;
  const isCellular = detectCellular(`${st.name}\n${fullDesc}`) || Boolean(codeInfo?.cellular);

  const checks = [];
  let passed = true;

  if (isAuction) {
    passed = false;
    checks.push({ step: "Đấu giá (Auction)", ok: false, detail: "Là bài đấu giá → bị chặn" });
  } else {
    checks.push({ step: "Đấu giá (Auction)", ok: true, detail: `Bài bán thường (${st.status || "unknown"})` });
  }

  if (st.sellerId && blockedSellers.has(st.sellerId)) {
    passed = false;
    checks.push({ step: "Block Seller", ok: false, detail: `Seller ${st.sellerId} đang nằm trong Block list` });
  } else {
    const vipTag = st.sellerId && vipSellers.has(st.sellerId) ? " (⭐VIP)" : "";
    checks.push({ step: "Block Seller", ok: true, detail: `Seller ${st.sellerId || "—"}${vipTag} hợp lệ` });
  }

  const maxPriceTableRaw = allSettings.max_price_table || "";
  const conflict = detectProductInfoConflict({
    name: st.name,
    description: fullDesc,
    tableRaw: maxPriceTableRaw,
    aliasesText,
    titleAbbreviations,
  });
  const batteryConflict = Boolean(conflict && conflict.reason.startsWith("conflict:battery:"));

  const minBattery = parseMinBattery(allSettings.min_battery_percent ?? settings.get("min_battery_percent"));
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
  const globalExcludeKeywords = splitCsv(allSettings.global_exclude_keywords ?? settings.get("global_exclude_keywords") ?? "");
  const excludeKeywords = [...new Set([...splitCsv(watchFilter.exclude), ...globalExcludeKeywords])];
  if (excludeKeywords.length) {
    const ex = matchesDescriptionFilter({
      name: st.name,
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
        name: st.name,
        description: fullDesc,
        price: st.price,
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
        name: st.name,
        description: fullDesc,
        price: st.price,
        tableRaw: parsedTable,
        aliasesText,
        titleAbbreviations,
      });
      if (!pt.matched) {
        passed = false;
        const modelInfo = pt.row
          ? `${pt.row.label || pt.row.id} (trần ¥${Number(pt.ceiling || 0).toLocaleString("ja-JP")})`
          : pt.reason;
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
    ok: true,
    passed,
    item: {
      id: st.id,
      name: st.name,
      shortName,
      price: st.price,
      status: st.status,
      sellerId: st.sellerId,
      createdUnix: Number(st.created || 0) || null,
      updatedUnix: Number(st.updated || 0) || null,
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

/** Poll mercari_status for pending test-filter requests from the Worker UI and write results back. */
export function startTestFilterLoop(deps) {
  const { store, log = () => { } } = deps;
  let running = false;
  async function tick() {
    if (running) return;
    running = true;
    try {
      const allStatus = await store.listStatusByPrefix("");
      const pending = allStatus.filter((r) => r.key.startsWith(REQ_PREFIX));
      for (const row of pending) {
        const reqId = row.key.slice(REQ_PREFIX.length);
        await store.deleteStatus(row.key);
        let req;
        try {
          req = JSON.parse(row.valueJson);
        } catch {
          continue;
        }
        let result;
        try {
          result = await runTestFilter({ ...deps, itemId: req.itemId, watchId: req.watchId });
        } catch (err) {
          result = { ok: false, error: err.message || "Lỗi test lọc" };
        }
        await store.setStatus(`${RES_PREFIX}${reqId}`, JSON.stringify(result));
        log({ level: "info", msg: "test_filter_processed", reqId, itemId: req.itemId, passed: result.passed });
      }
      if (typeof deps.runProfileCheck === "function") {
        const profPending = allStatus.filter((r) => r.key.startsWith(PROFILE_REQ_PREFIX));
        for (const row of profPending) {
          const reqId = row.key.slice(PROFILE_REQ_PREFIX.length);
          await store.deleteStatus(row.key);
          let result;
          try {
            const r = await deps.runProfileCheck();
            result = r.ran
              ? { ok: true, dateKey: r.dateKey, results: r.results }
              : {
                  ok: false,
                  error:
                    r.reason === "no_sellers"
                      ? "Chưa cấu hình Profile check Seller IDs"
                      : "Đang có lượt check profile khác chạy",
                };
          } catch (err) {
            result = { ok: false, error: err.message || "Lỗi check profile" };
          }
          await store.setStatus(`${PROFILE_RES_PREFIX}${reqId}`, JSON.stringify(result));
          log({ level: "info", msg: "profile_check_rpc_processed", reqId, ok: result.ok });
        }
      }
    } catch (err) {
      log({ level: "warn", msg: "test_filter_poll_error", err: err.message });
    } finally {
      running = false;
    }
  }
  const timer = setInterval(tick, POLL_MS);
  if (typeof timer.unref === "function") timer.unref();
  return { timer, tick };
}
