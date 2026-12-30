import test from "node:test";
import assert from "node:assert/strict";
import { listTrashItems, resolveRestoredStatus, restoreDeletedItem } from "../src/item_restore.mjs";

function makeTrashDb(initialItems = [], initialLogs = []) {
  const items = initialItems.map((r) => ({ ...r }));
  const statusLogs = initialLogs.map((r, idx) => ({ id: r.id ?? idx + 1, ...r }));
  const executed = [];

  const runStmt = (stmt) => {
    const sql = typeof stmt === "string" ? stmt : stmt.sql;
    const args = typeof stmt === "string" ? [] : stmt.args || [];
    executed.push({ sql, args });

    if (/SELECT items\.id, items\.package_id[\s\S]*FROM items/i.test(sql)) {
      const mergedFromActive = new Set(
        items
          .filter((r) => Number(r.is_deleted || 0) === 0 && r.merged_from_id != null)
          .map((r) => Number(r.merged_from_id)),
      );
      let rows = items.filter(
        (r) =>
          Number(r.is_deleted || 0) === 1 &&
          !String(r.package_id || "").startsWith("__park_pkg_") &&
          !mergedFromActive.has(Number(r.id)),
      );
      if (args.length === 4) {
        const needle = String(args[0]).replace(/^%|%$/g, "").toLowerCase();
        rows = rows.filter((r) =>
          [r.package_id, r.serial_clean, r.name, r.mvd].some((v) => String(v || "").toLowerCase().includes(needle)),
        );
      }
      rows.sort((a, b) => {
        const ta = String(a.deleted_at || a.updated_at || "");
        const tb = String(b.deleted_at || b.updated_at || "");
        if (tb !== ta) return tb.localeCompare(ta);
        return Number(b.id) - Number(a.id);
      });
      const limitMatch = sql.match(/LIMIT\s+(\d+)/i);
      const limit = limitMatch ? Number(limitMatch[1]) : rows.length;
      return { rows: rows.slice(0, limit) };
    }

    if (/SELECT \* FROM items WHERE id = \? AND is_deleted = 1/i.test(sql)) {
      const row = items.find((r) => Number(r.id) === Number(args[0]) && Number(r.is_deleted || 0) === 1);
      return { rows: row ? [{ ...row }] : [] };
    }

    if (/SELECT id, package_id FROM items WHERE merged_from_id = \? AND is_deleted = 0/i.test(sql)) {
      const row = items.find((r) => Number(r.merged_from_id) === Number(args[0]) && Number(r.is_deleted || 0) === 0);
      return { rows: row ? [{ id: row.id, package_id: row.package_id }] : [] };
    }

    if (/SELECT id, package_id FROM items WHERE LOWER\(serial_clean\) = LOWER\(\?\) AND is_deleted = 0 AND id != \?/i.test(sql)) {
      const serial = String(args[0] || "").toLowerCase();
      const skipId = Number(args[1]);
      const row = items.find(
        (r) =>
          Number(r.is_deleted || 0) === 0 &&
          Number(r.id) !== skipId &&
          String(r.serial_clean || "").toLowerCase() === serial,
      );
      return { rows: row ? [{ id: row.id, package_id: row.package_id }] : [] };
    }

    if (/SELECT from_status, to_status FROM status_logs WHERE item_id = \?/i.test(sql)) {
      const rows = statusLogs
        .filter((l) => Number(l.item_id) === Number(args[0]))
        .sort((a, b) => Number(b.id) - Number(a.id))
        .slice(0, 10);
      return { rows };
    }

    if (/UPDATE items SET is_deleted = 0/i.test(sql)) {
      const [status, updatedAt, id] = args;
      const target = items.find((r) => Number(r.id) === Number(id) && Number(r.is_deleted || 0) === 1);
      if (target) {
        target.is_deleted = 0;
        target.deleted_at = null;
        target.deleted_by = null;
        target.status = status;
        target.updated_at = updatedAt;
      }
      return { rows: [], rowsAffected: target ? 1 : 0 };
    }

    if (/INSERT INTO status_logs/i.test(sql)) {
      const [item_id, from_status, to_status, actor, created_at] = args;
      statusLogs.push({ id: statusLogs.length + 1, item_id, from_status, to_status, actor, created_at });
      return { rows: [], rowsAffected: 1 };
    }

    return { rows: [] };
  };

  return {
    items,
    statusLogs,
    executed,
    async execute(stmt) {
      return runStmt(stmt);
    },
    async batch(stmts) {
      return stmts.map(runStmt);
    },
  };
}

test("listTrashItems excludes active rows, parked merge rows, and active merged_from_id rows", async () => {
  const db = makeTrashDb([
    { id: 1, package_id: "2026110001", name: "Active iPad", serial_clean: "AAA111", is_deleted: 0 },
    { id: 2, package_id: "2026110002", name: "Deleted MacBook", serial_clean: "MAC222", mvd: "111222", is_deleted: 1, deleted_at: "2026-12-30T01:00:00Z" },
    { id: 3, package_id: "__park_pkg_123", name: "Parked Physical", serial_clean: "PRK333", is_deleted: 1, deleted_at: "2026-12-30T02:00:00Z" },
    { id: 4, package_id: "2026110004", name: "Merged Physical", serial_clean: "MRG444", is_deleted: 1, deleted_at: "2026-12-30T03:00:00Z" },
    { id: 5, package_id: "ORD-005", name: "Active Merged Order", is_order: 1, merged_from_id: 4, is_deleted: 0 },
    { id: 6, package_id: "ORD-006", name: "Deleted Calendar Order", is_order: 1, is_deleted: 1, deleted_at: "2026-12-30T04:00:00Z" },
  ]);

  const all = await listTrashItems(db);
  assert.deepEqual(
    all.map((r) => r.id),
    [6, 2],
  );

  const searchBySerial = await listTrashItems(db, { q: "mac222" });
  assert.deepEqual(
    searchBySerial.map((r) => r.id),
    [2],
  );

  const limited = await listTrashItems(db, { limit: 1 });
  assert.equal(limited.length, 1);
  assert.equal(limited[0].id, 6);
});

test("resolveRestoredStatus recovers prior status from item, status_logs, or sensible fallback", async () => {
  const db = makeTrashDb(
    [],
    [
      { id: 1, item_id: 10, from_status: "CREATED", to_status: "WAIT" },
      { id: 2, item_id: 10, from_status: "WAIT", to_status: "DELETED" },
      { id: 3, item_id: 11, from_status: "CREATED", to_status: "SOLD" },
    ],
  );

  assert.equal(await resolveRestoredStatus(db, { id: 9, status: "ORDERED", is_order: 1 }), "ORDERED");
  assert.equal(await resolveRestoredStatus(db, { id: 10, status: "DELETED", is_order: 0 }), "WAIT");
  assert.equal(await resolveRestoredStatus(db, { id: 11, status: "DELETED", is_order: 0 }), "SOLD");
  assert.equal(await resolveRestoredStatus(db, { id: 12, status: "DELETED", is_order: 1 }), "ORDERED");
  assert.equal(await resolveRestoredStatus(db, { id: 13, status: "DELETED", is_order: 1, promoted_from_arrived: 1 }), "CHECKED");
  assert.equal(await resolveRestoredStatus(db, { id: 14, status: "DELETED", is_order: 0, shipped_at: "2026-12-01T00:00:00Z" }), "SHIPPED");
  assert.equal(await resolveRestoredStatus(db, { id: 15, status: "DELETED", is_order: 0 }), "CREATED");
});

test("restoreDeletedItem enforces guards and restores valid deleted items and orders", async () => {
  const db = makeTrashDb(
    [
      { id: 20, package_id: "__park_pkg_99", name: "Parked", is_deleted: 1, status: "DELETED" },
      { id: 21, package_id: "2026110021", name: "Merged Physical", is_deleted: 1, status: "DELETED" },
      { id: 22, package_id: "ORD-22", name: "Owner Order", is_order: 1, merged_from_id: 21, is_deleted: 0, status: "CHECKED" },
      { id: 23, package_id: "2026110023", name: "Active Dup Serial", serial_clean: "DUP999", is_deleted: 0, status: "CREATED" },
      { id: 24, package_id: "2026110024", name: "Deleted Dup Serial", serial_clean: "dup999", is_deleted: 1, status: "DELETED" },
      { id: 25, package_id: "2026110025", name: "MacBook Pro M1", serial_clean: "C02UNIQUE", is_deleted: 1, deleted_at: "2026-12-30T01:00:00Z", deleted_by: "tho", status: "DELETED" },
      { id: 26, package_id: "ORD-26", name: "Deleted Order", is_order: 1, serial_clean: null, is_deleted: 1, status: "ORDERED" },
    ],
    [{ id: 1, item_id: 25, from_status: "CREATED", to_status: "DELETED" }],
  );

  const badId = await restoreDeletedItem(db, "abc", "tho");
  assert.equal(badId.ok, false);
  assert.equal(badId.httpStatus, 400);

  const missing = await restoreDeletedItem(db, 999, "tho");
  assert.equal(missing.ok, false);
  assert.equal(missing.httpStatus, 404);

  const parked = await restoreDeletedItem(db, 20, "tho");
  assert.equal(parked.ok, false);
  assert.equal(parked.httpStatus, 400);

  const merged = await restoreDeletedItem(db, 21, "tho");
  assert.equal(merged.ok, false);
  assert.equal(merged.httpStatus, 400);
  assert.match(merged.error, /Hủy sát nhập/);

  const dup = await restoreDeletedItem(db, 24, "tho");
  assert.equal(dup.ok, false);
  assert.equal(dup.httpStatus, 409);

  const okItem = await restoreDeletedItem(db, 25, "tho");
  assert.equal(okItem.ok, true);
  assert.equal(okItem.restoredStatus, "CREATED");
  const updated25 = db.items.find((r) => r.id === 25);
  assert.equal(updated25.is_deleted, 0);
  assert.equal(updated25.deleted_at, null);
  assert.equal(updated25.deleted_by, null);
  assert.equal(updated25.status, "CREATED");
  const lastLog25 = db.statusLogs.filter((l) => l.item_id === 25).at(-1);
  assert.equal(lastLog25.from_status, "DELETED");
  assert.equal(lastLog25.to_status, "CREATED");
  assert.equal(lastLog25.actor, "tho");

  const okOrder = await restoreDeletedItem(db, 26, "tho");
  assert.equal(okOrder.ok, true);
  assert.equal(okOrder.restoredStatus, "ORDERED");
  assert.equal(db.items.find((r) => r.id === 26).is_deleted, 0);
});
