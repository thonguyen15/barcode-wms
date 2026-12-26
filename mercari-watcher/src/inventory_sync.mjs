/** Mark UNKNOWN warehouse items matching seller serial/package codes as IN_STOCK. */
export async function markInventoryInStockByCodes(
  client,
  codes,
  { actor = "profile-checker", nowIso = new Date().toISOString() } = {},
) {
  const unique = [...new Set((codes || []).map((c) => String(c || "").trim().toUpperCase()).filter(Boolean))];
  if (!unique.length) return { matched: [], updated: [], alreadyInStock: [] };
  const matchedMap = new Map();
  try {
    for (let i = 0; i < unique.length; i += 40) {
      const chunk = unique.slice(i, i + 40);
      const placeholders = chunk.map(() => "?").join(", ");
      const rs = await client.execute({
        sql: `SELECT id, package_id, name, serial_clean, inventory_status
              FROM items
              WHERE is_deleted = 0
                AND (COALESCE(is_order, 0) = 0 OR COALESCE(status, '') != 'ORDERED')
                AND (UPPER(COALESCE(serial_clean, '')) IN (${placeholders})
                     OR UPPER(COALESCE(package_id, '')) IN (${placeholders}))`,
        args: [...chunk, ...chunk],
      });
      for (const r of rs.rows) {
        matchedMap.set(Number(r.id), {
          id: Number(r.id),
          packageId: String(r.package_id || ""),
          name: String(r.name || ""),
          serialClean: String(r.serial_clean || ""),
          inventoryStatus: String(r.inventory_status || "UNKNOWN").toUpperCase(),
        });
      }
    }
  } catch {
    return { matched: [], updated: [], alreadyInStock: [] };
  }
  const matched = [...matchedMap.values()];
  const updated = [];
  const alreadyInStock = [];
  for (const row of matched) {
    if (row.inventoryStatus === "UNKNOWN") {
      await client.execute({
        sql: `UPDATE items
              SET inventory_status = 'IN_STOCK', last_inventory_at = ?, last_inventory_by = ?, updated_at = ?
              WHERE id = ? AND UPPER(COALESCE(inventory_status, 'UNKNOWN')) = 'UNKNOWN'`,
        args: [nowIso, actor, nowIso, row.id],
      });
      try {
        await client.execute({
          sql: "INSERT INTO inventory_logs (item_id, action, actor, created_at) VALUES (?, 'IN_STOCK', ?, ?)",
          args: [row.id, actor, nowIso],
        });
      } catch {}
      updated.push(row);
    } else if (row.inventoryStatus === "IN_STOCK") {
      alreadyInStock.push(row);
    }
  }
  return { matched, updated, alreadyInStock };
}
