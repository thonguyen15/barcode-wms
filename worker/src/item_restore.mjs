import { nowISO } from "./items_common.mjs";

const ALLOWED_RESTORE_STATUSES = new Set([
  "CREATED",
  "WAIT",
  "CHECKED",
  "ORDERED",
  "SOLD",
  "SHIPPED",
  "RETURN",
  "RETURNED",
  "HENBIN",
  "REQUEST_RETURN",
]);

/** List soft-deleted items eligible for restore, excluding merge-archived physical rows. */
export async function listTrashItems(db, { q = "", limit = 200 } = {}) {
  const search = String(q || "").trim();
  const safeLimit = Math.max(1, Math.min(500, Number(limit) || 200));
  const where = [
    "items.is_deleted = 1",
    "COALESCE(items.package_id, '') NOT LIKE '__park_pkg_%'",
    "NOT EXISTS (SELECT 1 FROM items owner WHERE owner.merged_from_id = items.id)",
  ];
  const args = [];
  if (search) {
    where.push("(items.package_id LIKE ? OR items.serial_clean LIKE ? OR items.name LIKE ? OR items.mvd LIKE ?)");
    const like = `%${search}%`;
    args.push(like, like, like, like);
  }
  const { rows } = await db.execute({
    sql: `SELECT items.id, items.package_id, items.name, items.serial_clean, items.mvd, items.category,
                 items.status, items.is_order, items.order_date, items.buy_price, items.sold_price, items.profit,
                 items.is_posted, items.link, items.deleted_at, items.deleted_by, items.updated_at
          FROM items
          WHERE ${where.join(" AND ")}
          ORDER BY COALESCE(items.deleted_at, items.updated_at) DESC, items.id DESC
          LIMIT ${safeLimit}`,
    args,
  });
  return rows;
}

/** Determine the best status to restore when recovering a soft-deleted item. */
export async function resolveRestoredStatus(db, item) {
  const cur = String(item?.status || "").trim().toUpperCase();
  if (cur && cur !== "DELETED" && ALLOWED_RESTORE_STATUSES.has(cur)) return cur;

  const { rows } = await db.execute({
    sql: "SELECT from_status, to_status FROM status_logs WHERE item_id = ? ORDER BY id DESC LIMIT 10",
    args: [item.id],
  });
  for (const log of rows) {
    const toSt = String(log.to_status || "").trim().toUpperCase();
    const fromSt = String(log.from_status || "").trim().toUpperCase();
    if (toSt === "DELETED" && ALLOWED_RESTORE_STATUSES.has(fromSt)) return fromSt;
    if (ALLOWED_RESTORE_STATUSES.has(toSt)) return toSt;
  }

  if (Number(item.is_order || 0) === 1) {
    if (item.merged_from_id || Number(item.promoted_from_arrived || 0) === 1) return "CHECKED";
    return "ORDERED";
  }
  if (item.shipped_at) return "SHIPPED";
  return "CREATED";
}

/** Restore a soft-deleted item safely after checking merge-park and duplicate-serial guards. */
export async function restoreDeletedItem(db, itemId, actor) {
  const numId = Number(itemId);
  if (!Number.isFinite(numId) || numId <= 0) {
    return { ok: false, httpStatus: 400, error: "Invalid item id" };
  }
  const { rows } = await db.execute({
    sql: "SELECT * FROM items WHERE id = ? AND is_deleted = 1",
    args: [numId],
  });
  const item = rows[0];
  if (!item) {
    return { ok: false, httpStatus: 404, error: "Không tìm thấy sản phẩm trong thùng rác" };
  }
  if (String(item.package_id || "").startsWith("__park_pkg_")) {
    return { ok: false, httpStatus: 400, error: "Item này đã được sát nhập vào đơn khác — không thể khôi phục trực tiếp" };
  }
  const { rows: mergedOwners } = await db.execute({
    sql: "SELECT id, package_id, is_deleted FROM items WHERE merged_from_id = ? LIMIT 1",
    args: [item.id],
  });
  if (mergedOwners[0]) {
    const ownerDeleted = Number(mergedOwners[0].is_deleted || 0) === 1;
    return {
      ok: false,
      httpStatus: 400,
      error: ownerDeleted
        ? `Item này thuộc đơn đã sát nhập #${mergedOwners[0].id} — hãy khôi phục đơn #${mergedOwners[0].id} thay vì khôi phục trực tiếp`
        : `Item này đang được sát nhập vào đơn #${mergedOwners[0].id} — hãy dùng 'Hủy sát nhập' trên trang Đối chiếu`,
    };
  }
  if (item.serial_clean) {
    const { rows: dupRows } = await db.execute({
      sql: "SELECT id, package_id FROM items WHERE LOWER(serial_clean) = LOWER(?) AND is_deleted = 0 AND id != ? LIMIT 1",
      args: [item.serial_clean, item.id],
    });
    if (dupRows[0]) {
      return {
        ok: false,
        httpStatus: 409,
        error: `Serial ${item.serial_clean} đang tồn tại ở sản phẩm khác (${dupRows[0].package_id})`,
      };
    }
  }

  const restoredStatus = await resolveRestoredStatus(db, item);
  const t = nowISO();
  await db.batch([
    {
      sql: "UPDATE items SET is_deleted = 0, deleted_at = NULL, deleted_by = NULL, status = ?, updated_at = ? WHERE id = ? AND is_deleted = 1",
      args: [restoredStatus, t, item.id],
    },
    {
      sql: "INSERT INTO status_logs(item_id, from_status, to_status, actor, created_at) VALUES(?, ?, ?, ?, ?)",
      args: [item.id, item.status || "DELETED", restoredStatus, actor, t],
    },
  ]);

  return {
    ok: true,
    item: { ...item, is_deleted: 0, deleted_at: null, deleted_by: null, status: restoredStatus, updated_at: t },
    restoredStatus,
  };
}
