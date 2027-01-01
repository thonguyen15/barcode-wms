import { ensureOnce, getDb } from "./db.mjs";
import { detectCategory, nowISO } from "./items_common.mjs";
import { isCategoryCompatible, isMvdMatch, normCategoryKey } from "./order_utils.mjs";

export { normCategoryKey };
export const UNMERGEABLE_STATUSES = new Set(["CREATED", "WAIT", "CHECKED"]);

const MERGE_COLUMNS = [
  ["original_order_name", "TEXT"],
  ["original_order_category", "TEXT"],
  ["original_order_package_id", "TEXT"],
  ["original_order_mvd", "TEXT"],
  ["original_order_note", "TEXT"],
];

/** Ensure merge-backup columns exist on the items table once per isolate. */
export async function ensureOrderMergeColumns(db) {
  await ensureOnce(db, "order_merge_cols", async () => {
    let existing = null;
    try {
      const { rows } = await db.execute("PRAGMA table_info(items)");
      if (Array.isArray(rows) && rows.length) {
        existing = new Set(rows.map((r) => String(r.name || "").toLowerCase()));
      }
    } catch {}
    for (const [name, type] of MERGE_COLUMNS) {
      if (existing && existing.has(name)) continue;
      try {
        await db.execute(`ALTER TABLE items ADD COLUMN ${name} ${type}`);
      } catch {}
    }
  });
}

/** Find the unique suggested pending order for an arrived item, filtering by MVD and category. */
export async function findSuggestedOrdersForArrived(db, arrivedItem) {
  const mvd = String(arrivedItem?.mvd || "").trim();
  if (!mvd) return { status: "none" };

  const { rows } = await db.execute(
    "SELECT * FROM items WHERE is_order = 1 AND is_deleted = 0 AND mvd IS NOT NULL AND TRIM(mvd) != '' ORDER BY order_date DESC, id DESC LIMIT 500",
  );
  const matchingMvdRows = rows.filter((o) => isMvdMatch(o.mvd, mvd));
  const openHits = matchingMvdRows.filter((o) => o.status === "ORDERED");
  if (openHits.length === 0) {
    const mergedSibling = matchingMvdRows.find((o) => o.status !== "ORDERED") || null;
    return mergedSibling ? { status: "already_merged_mvd", sibling: mergedSibling } : { status: "none" };
  }

  const itemCat = normCategoryKey(arrivedItem.category);
  const specificItemCat = itemCat && itemCat !== "else" ? itemCat : "";
  const exactCat = specificItemCat ? openHits.filter((o) => normCategoryKey(o.category) === specificItemCat) : [];
  if (exactCat.length === 1) return { status: "matched", order: exactCat[0] };
  if (exactCat.length >= 2) {
    return {
      status: "conflict_same_category",
      count: exactCat.length,
      category: String(arrivedItem.category || exactCat[0].category || "").trim(),
      orders: exactCat,
    };
  }

  const compatible = openHits.filter((o) => isCategoryCompatible(itemCat, o.category));
  if (compatible.length === 0) {
    return {
      status: "mismatch_category",
      count: openHits.length,
      itemCategory: String(arrivedItem.category || "").trim(),
      orderCategories: [...new Set(openHits.map((o) => String(o.category || "").trim()).filter(Boolean))],
      orders: openHits,
    };
  }
  if (compatible.length === 1) return { status: "matched", order: compatible[0] };

  const orderCats = [...new Set(compatible.map((o) => normCategoryKey(o.category)).filter(Boolean))];
  if (orderCats.length === 1) {
    return {
      status: "conflict_same_category",
      count: compatible.length,
      category: String(compatible[0].category || "").trim(),
      orders: compatible,
    };
  }
  return { status: "conflict_ambiguous", count: compatible.length, orders: compatible };
}

/** Atomically merge an arrived warehouse item into an open calendar order, swapping QR and Telegram refs. */
export async function executeOrderMerge(env, db, order, arrived, actor, { statusOverride = null } = {}) {
  await ensureOrderMergeColumns(db);
  const t = nowISO();
  const profit = (order.sold_price || 0) * 0.9 - (order.buy_price || 0) - (order.ship_fee || 0);
  const mergedName = arrived.name || order.name;
  const mergedCategory = arrived.category || (await detectCategory(env, mergedName));
  const mergedStatus =
    statusOverride || (UNMERGEABLE_STATUSES.has(arrived.status) ? arrived.status : "CREATED");
  const mergedPosted = Math.max(Number(order.is_posted || 0), Number(arrived.is_posted || 0));
  const parkSuffix = `${arrived.id}_${Date.now()}`;

  await db.batch([
    {
      sql: "UPDATE items SET is_deleted = 1, deleted_at = ?, deleted_by = ?, merged_from_id = NULL, package_id = ?, token = ? WHERE id = ?",
      args: [t, actor, `__park_pkg_${parkSuffix}`, `__park_tok_${parkSuffix}`, arrived.id],
    },
    {
      sql: `
        UPDATE items
        SET
          original_order_name = COALESCE(NULLIF(original_order_name, ''), name),
          original_order_category = COALESCE(NULLIF(original_order_category, ''), category),
          original_order_package_id = COALESCE(NULLIF(original_order_package_id, ''), package_id),
          original_order_mvd = COALESCE(mvd, ''),
          original_order_note = COALESCE(note, 'no'),
          package_id = ?,
          token = ?,
          name = ?,
          mvd = CASE WHEN mvd IS NULL OR mvd = '' THEN ? ELSE mvd END,
          serial_raw = ?,
          serial_clean = ?,
          condition = ?,
          battery = ?,
          coverage = ?,
          note = ?,
          status = ?,
          inventory_status = ?,
          is_posted = ?,
          tg_chat_id = COALESCE(NULLIF(?, ''), tg_chat_id),
          tg_msg_id = COALESCE(NULLIF(?, ''), tg_msg_id),
          post_task_chat_id = COALESCE(NULLIF(?, ''), post_task_chat_id),
          post_task_msg_id = COALESCE(NULLIF(?, ''), post_task_msg_id),
          category = ?,
          profit = ?,
          merged_from_id = ?,
          updated_at = ?
        WHERE id = ?
      `,
      args: [
        arrived.package_id,
        arrived.token,
        mergedName,
        arrived.mvd,
        arrived.serial_raw,
        arrived.serial_clean,
        arrived.condition,
        arrived.battery,
        arrived.coverage,
        arrived.note,
        mergedStatus,
        arrived.inventory_status || "UNKNOWN",
        mergedPosted,
        arrived.tg_chat_id || "",
        arrived.tg_msg_id || "",
        arrived.post_task_chat_id || "",
        arrived.post_task_msg_id || "",
        mergedCategory,
        profit,
        arrived.id,
        t,
        order.id,
      ],
    },
    {
      sql: "UPDATE items SET package_id = ?, token = ? WHERE id = ?",
      args: [order.package_id, order.token, arrived.id],
    },
    {
      sql: "INSERT INTO status_logs(item_id, from_status, to_status, actor, created_at) VALUES(?, ?, ?, ?, ?)",
      args: [order.id, order.status, mergedStatus, actor, t],
    },
  ]);

  return {
    mergedOrderId: order.id,
    mergedStatus,
    originalOrderName: order.name,
    hasTelegram: Boolean((arrived.tg_chat_id && arrived.tg_msg_id) || (order.tg_chat_id && order.tg_msg_id)),
  };
}

/** Atomically unmerge a merged calendar order and restore both order and warehouse item to their original data. */
export async function executeOrderUnmerge(db, order, physicalItem, actor, { physicalStatusOverride = null } = {}) {
  await ensureOrderMergeColumns(db);
  const t = nowISO();
  const profit = (order.sold_price || 0) * 0.9 - (order.buy_price || 0) - (order.ship_fee || 0);
  const qrWasSwapped = Boolean(
    physicalItem &&
      order.original_order_package_id &&
      physicalItem.package_id === order.original_order_package_id,
  );
  const restoredStatus =
    physicalStatusOverride ||
    (physicalItem && UNMERGEABLE_STATUSES.has(physicalItem.status) ? physicalItem.status : "CREATED");
  const restoredPosted = Math.max(Number(order.is_posted || 0), Number(physicalItem?.is_posted || 0));
  const restoredTgChat = order.tg_chat_id || physicalItem?.tg_chat_id || null;
  const restoredTgMsg = order.tg_msg_id || physicalItem?.tg_msg_id || null;
  const restoredPostChat = order.post_task_chat_id || physicalItem?.post_task_chat_id || null;
  const restoredPostMsg = order.post_task_msg_id || physicalItem?.post_task_msg_id || null;
  const restoredPkg = qrWasSwapped ? physicalItem.package_id : order.package_id;
  const restoredTok = qrWasSwapped ? physicalItem.token : order.token;
  const restoredOrderMvd =
    order.original_order_mvd !== null && order.original_order_mvd !== undefined ? order.original_order_mvd : order.mvd;
  const restoredOrderNote =
    order.original_order_note !== null && order.original_order_note !== undefined ? order.original_order_note : "no";

  const stmts = [];
  if (qrWasSwapped) {
    const parkSuffix = `${physicalItem.id}_${Date.now()}`;
    stmts.push({
      sql: "UPDATE items SET package_id = ?, token = ? WHERE id = ?",
      args: [`__park_pkg_${parkSuffix}`, `__park_tok_${parkSuffix}`, physicalItem.id],
    });
  }
  stmts.push({
    sql: `
      UPDATE items
      SET
        package_id = ?,
        token = ?,
        name = CASE WHEN original_order_name IS NOT NULL AND original_order_name != '' THEN original_order_name ELSE name END,
        category = CASE WHEN original_order_category IS NOT NULL AND original_order_category != '' THEN original_order_category ELSE category END,
        mvd = ?,
        note = ?,
        original_order_name = NULL,
        original_order_category = NULL,
        original_order_package_id = NULL,
        original_order_mvd = NULL,
        original_order_note = NULL,
        serial_raw = NULL,
        serial_clean = NULL,
        condition = NULL,
        battery = NULL,
        coverage = NULL,
        status = 'ORDERED',
        inventory_status = 'UNKNOWN',
        is_posted = 0,
        tg_chat_id = NULL,
        tg_msg_id = NULL,
        post_task_chat_id = NULL,
        post_task_msg_id = NULL,
        profit = ?,
        merged_from_id = NULL,
        updated_at = ?
      WHERE id = ?
    `,
    args: [restoredPkg, restoredTok, restoredOrderMvd, restoredOrderNote, profit, t, order.id],
  });
  if (physicalItem) {
    stmts.push({
      sql: `
        UPDATE items
        SET
          is_deleted = 0,
          deleted_at = NULL,
          deleted_by = NULL,
          package_id = ?,
          token = ?,
          status = ?,
          is_posted = ?,
          tg_chat_id = ?,
          tg_msg_id = ?,
          post_task_chat_id = ?,
          post_task_msg_id = ?,
          updated_at = ?
        WHERE id = ?
      `,
      args: [
        qrWasSwapped ? order.package_id : physicalItem.package_id,
        qrWasSwapped ? order.token : physicalItem.token,
        restoredStatus,
        restoredPosted,
        restoredTgChat,
        restoredTgMsg,
        restoredPostChat,
        restoredPostMsg,
        t,
        physicalItem.id,
      ],
    });
  }
  stmts.push({
    sql: "INSERT INTO status_logs(item_id, from_status, to_status, actor, created_at) VALUES(?, ?, 'ORDERED', ?, ?)",
    args: [order.id, order.status, actor, t],
  });
  await db.batch(stmts);

  return {
    unmergedOrderId: order.id,
    physicalItemId: physicalItem ? physicalItem.id : null,
    restoredStatus,
    hasTelegram: Boolean(physicalItem && restoredTgChat && restoredTgMsg),
  };
}

/** Toggle WAIT <-> CHECKED and auto-merge with the uniquely suggested pending order when moving WAIT -> CHECKED. */
export async function toggleCheckAndAutoMerge(env, itemId, actor) {
  const db = getDb(env);
  const { rows } = await db.execute({ sql: "SELECT * FROM items WHERE id = ? AND is_deleted = 0", args: [itemId] });
  const item = rows[0];
  if (!item) return { ok: false, httpStatus: 404, error: "Not found" };
  const isMergedCreated =
    item.status === "CREATED" && Number(item.is_order || 0) === 1 && Boolean(item.merged_from_id);
  if (item.status !== "WAIT" && item.status !== "CHECKED" && !isMergedCreated) {
    return {
      ok: false,
      httpStatus: 400,
      error: `Chỉ đổi trạng thái khi đang ở WAIT hoặc CHECKED (hiện tại: ${item.status})`,
    };
  }

  const updatedAt = nowISO();
  if (item.status === "CHECKED") {
    if (Number(item.is_order || 0) === 1 && item.merged_from_id) {
      const { rows: physRows } = await db.execute({
        sql: "SELECT * FROM items WHERE id = ?",
        args: [item.merged_from_id],
      });
      const physicalItem = physRows[0] || null;
      const unmerged = await executeOrderUnmerge(db, item, physicalItem, actor, {
        physicalStatusOverride: "WAIT",
      });
      return {
        ok: true,
        status: "WAIT",
        targetItemId: unmerged.physicalItemId || item.id,
        notionItemId: unmerged.unmergedOrderId,
        merged: false,
        unmerged: true,
        unmergedOrderId: unmerged.unmergedOrderId,
        unmergedMvd: String(item.original_order_mvd || item.mvd || "").trim(),
        unmergedLink: String(item.link || "").trim(),
        unmergedCategory: String(item.original_order_category || item.category || "").trim(),
        restoredItemId: unmerged.physicalItemId,
        conflict: false,
        alert: false,
        message: "↩️ Đã hủy khớp & chuyển lại WAIT",
      };
    }
    await db.batch([
      { sql: "UPDATE items SET status = 'WAIT', updated_at = ? WHERE id = ?", args: [updatedAt, item.id] },
      {
        sql: "INSERT INTO status_logs(item_id, from_status, to_status, actor, created_at) VALUES(?, 'CHECKED', 'WAIT', ?, ?)",
        args: [item.id, actor, updatedAt],
      },
    ]);
    return {
      ok: true,
      status: "WAIT",
      targetItemId: item.id,
      merged: false,
      conflict: false,
      alert: false,
      message: "⏳ Đã chuyển lại WAIT",
    };
  }

  if (Number(item.is_order || 0) === 0 && item.mvd) {
    const resolvedItem = item.category ? item : { ...item, category: await detectCategory(env, item.name) };
    const suggestion = await findSuggestedOrdersForArrived(db, resolvedItem);
    if (suggestion.status === "matched") {
      const merged = await executeOrderMerge(env, db, suggestion.order, item, actor, { statusOverride: "CHECKED" });
      const label = String(merged.originalOrderName || suggestion.order.name || `#${merged.mergedOrderId}`);
      return {
        ok: true,
        status: "CHECKED",
        targetItemId: merged.mergedOrderId,
        merged: true,
        mergedOrderId: merged.mergedOrderId,
        mergedOrderName: label,
        mergedMvd: suggestion.order.mvd || item.mvd,
        conflict: false,
        alert: true,
        message: `✅ Đã CHECKED & khớp với: ${label}`,
      };
    }

    if (suggestion.status === "already_merged_mvd") {
      if (item.status === "WAIT") {
        await db.batch([
          { sql: "UPDATE items SET status = 'CREATED', link = '', updated_at = ? WHERE id = ?", args: [updatedAt, item.id] },
          {
            sql: "INSERT INTO status_logs(item_id, from_status, to_status, actor, created_at) VALUES(?, 'WAIT', 'CREATED', ?, ?)",
            args: [item.id, actor, updatedAt],
          },
        ]);
      }
      return {
        ok: true,
        status: "CREATED",
        targetItemId: item.id,
        merged: false,
        conflict: true,
        conflictReason: "already_merged_mvd",
        alert: true,
        message: "⚠️ Đơn cùng MVD đã khớp rồi — hãy thêm mới item này trên trang Đối chiếu",
      };
    }

    if (suggestion.status === "mismatch_category") {
      if (item.status === "WAIT") {
        await db.batch([
          { sql: "UPDATE items SET status = 'CREATED', link = '', updated_at = ? WHERE id = ?", args: [updatedAt, item.id] },
          {
            sql: "INSERT INTO status_logs(item_id, from_status, to_status, actor, created_at) VALUES(?, 'WAIT', 'CREATED', ?, ?)",
            args: [item.id, actor, updatedAt],
          },
        ]);
      }
      const orderCatStr = suggestion.orderCategories?.join("/") || "khác";
      return {
        ok: true,
        status: "CREATED",
        targetItemId: item.id,
        merged: false,
        conflict: true,
        conflictReason: "mismatch_category",
        alert: true,
        message: `⚠️ Khác loại hàng (${suggestion.itemCategory || "item"} ≠ ${orderCatStr}) — không khớp`,
      };
    }

    if (suggestion.status === "conflict_same_category") {
      const catLabel = suggestion.category ? ` (${suggestion.category})` : "";
      return {
        ok: true,
        status: item.status,
        targetItemId: item.id,
        merged: false,
        conflict: true,
        conflictReason: "same_category",
        alert: true,
        message: `⚠️ Có ${suggestion.count} đơn chờ cùng loại hàng${catLabel} — hãy khớp trên Web`,
      };
    }
    if (suggestion.status === "conflict_ambiguous") {
      return {
        ok: true,
        status: item.status,
        targetItemId: item.id,
        merged: false,
        conflict: true,
        conflictReason: "ambiguous",
        alert: true,
        message: `⚠️ Có ${suggestion.count} đơn trùng MVD không rõ loại — hãy khớp trên Web`,
      };
    }

    await db.batch([
      { sql: "UPDATE items SET status = 'CHECKED', updated_at = ? WHERE id = ?", args: [updatedAt, item.id] },
      {
        sql: "INSERT INTO status_logs(item_id, from_status, to_status, actor, created_at) VALUES(?, 'WAIT', 'CHECKED', ?, ?)",
        args: [item.id, actor, updatedAt],
      },
    ]);
    return {
      ok: true,
      status: "CHECKED",
      targetItemId: item.id,
      merged: false,
      conflict: false,
      alert: false,
      message: "✅ Đã chuyển sang CHECKED!",
    };
  }

  await db.batch([
    { sql: "UPDATE items SET status = 'CHECKED', updated_at = ? WHERE id = ?", args: [updatedAt, item.id] },
    {
      sql: "INSERT INTO status_logs(item_id, from_status, to_status, actor, created_at) VALUES(?, ?, 'CHECKED', ?, ?)",
      args: [item.id, item.status, actor, updatedAt],
    },
  ]);
  return {
    ok: true,
    status: "CHECKED",
    targetItemId: item.id,
    merged: false,
    conflict: false,
    alert: false,
    message: "✅ Đã chuyển sang CHECKED!",
  };
}
