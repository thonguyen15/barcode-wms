import { Hono } from "hono";
import { getDb } from "../db.mjs";
import { escapeTelegramHtml as escTg } from "../format_utils.mjs";
import { detectCategory, genToken, nextPackageId, nowISO } from "../items_common.mjs";
import {
  extractProductCode,
  extractTrackingCode,
  fetchProductMetaFromLink,
  findMatchedOrderByMvd,
  normalizeProductLink,
  parseAndNormalizeDate,
  resolveShipFee,
} from "../order_utils.mjs";
import { ensureTrackingColumns } from "../shipment_tracker.mjs";
import { renderLabel } from "../label/index.mjs";
import { buildGetListingButton, loadTitleShortenRules } from "../listing_template.mjs";
import { sendTelegramMessage, sendTelegramPhoto, tgApi } from "../telegram.mjs";
import { syncTelegramButtons } from "../telegram_callbacks.mjs";
import { syncOrderToNotion } from "../notion_sync.mjs";
import { resyncWarehouseItemsByMvd, syncMatchedWarehouseItemsByMvd } from "../tg_sync.mjs";

function buildCaption(captionData, linkSuffix, noteText) {
  const data = { ...captionData, note: noteText };
  return `<code>${escTg(JSON.stringify(data))}</code>${linkSuffix}`;
}

function trimCaption(captionData, linkSuffix, note) {
  let captionNote = note || "";
  let caption = buildCaption(captionData, linkSuffix, captionNote);
  for (let i = 0; i < 60 && caption.length > 1024 && captionNote.length > 0; i++) {
    captionNote = captionNote.slice(0, Math.max(0, captionNote.length - (caption.length - 1024) - 8));
    caption = buildCaption(captionData, linkSuffix, captionNote);
  }
  if (caption.length > 1024) caption = caption.slice(0, 1021) + "...";
  return caption;
}

export const externalRoutes = new Hono();

externalRoutes.post("/external/create", async (c) => {
  const apiKey = c.req.header("x-api-key");
  if (!apiKey || apiKey !== c.env.SHORTCUT_API_KEY) {
    return c.json({ error: "Unauthorized. Missing or invalid x-api-key header." }, 401);
  }

  try {
    const body = await c.req.json().catch(() => ({}));
    const fields = {
      name: (body.name ?? "").trim(),
      serial_raw: (body.serial ?? "").trim(),
      condition: (body.condition ?? "Unknown").trim(),
      mvd: (body.mvd ?? "").trim(),
      note: (body.note ?? "").trim(),
      battery: (body.battery ?? "").trim(),
      coverage: (body.coverage ?? "").trim(),
    };
    fields.serial_clean = (fields.serial_raw.match(/[A-Z0-9]{4,}/i)?.[0] ?? "").trim().toUpperCase();

    const db = getDb(c.env);
    if (fields.serial_clean) {
      const { rows: existRows } = await db.execute({
        sql: "SELECT package_id FROM items WHERE LOWER(serial_clean) = LOWER(?) AND is_deleted = 0 LIMIT 1",
        args: [fields.serial_clean],
      });
      if (existRows[0]) {
        return c.json({ error: "Sản phẩm đã tồn tại.", package_id: existRows[0].package_id }, 409);
      }
    }

    const package_id = await nextPackageId(c.env);
    const token = genToken();
    const t = nowISO();
    const category = await detectCategory(c.env, fields.name);
    const mvdMatch = await findMatchedOrderByMvd(db, fields.mvd, { category });
    const initialStatus = mvdMatch.matched ? "WAIT" : "CREATED";
    const matchedLink = mvdMatch.link || "";

    try {
      await db.execute({
        sql: "INSERT INTO items (package_id, token, name, serial_raw, serial_clean, condition, mvd, note, battery, coverage, link, status, inventory_status, created_at, updated_at, is_deleted, created_by, category) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'UNKNOWN', ?, ?, 0, 'shortcut', ?)",
        args: [
          package_id,
          token,
          fields.name,
          fields.serial_raw,
          fields.serial_clean,
          fields.condition,
          fields.mvd,
          fields.note,
          fields.battery,
          fields.coverage,
          matchedLink,
          initialStatus,
          t,
          t,
          category,
        ],
      });
    } catch (err) {
      if (String(err.message || "").toLowerCase().includes("unique")) {
        return c.json({ error: "Sản phẩm đã tồn tại." }, 409);
      }
      throw err;
    }

    const { rows: itemRows } = await db.execute({ sql: "SELECT id FROM items WHERE token = ?", args: [token] });
    const newItem = itemRows[0];

    const mvdCode = extractTrackingCode(fields.mvd || "");
    const labelBuffer = await renderLabel({ ...fields, mvd: mvdCode }, token);

    const detailUrl =
      matchedLink && /^https?:\/\//i.test(matchedLink)
        ? matchedLink
        : c.env.APP_URL
          ? `${c.env.APP_URL}/scan.html?token=${token}`
          : "";
    const linkSuffix = detailUrl ? `\n\n🔗 <a href="${escTg(detailUrl)}">Xem chi tiết</a>` : "";
    const captionData = {
      mvd: mvdCode,
      name: fields.name || "",
      serial: fields.serial_clean || "",
      condition: fields.condition || "",
      battery: fields.battery || "",
      coverage: fields.coverage || "",
      note: fields.note || "",
    };
    const caption = trimCaption(captionData, linkSuffix, fields.note);

    console.log(`[SHORTCUT] Caption length: ${caption.length} (max 1024)`);

    const titleRules = await loadTitleShortenRules(c.env);
    const firstRow = [
      { text: initialStatus === "WAIT" ? "⏳ WAIT" : "⬜ CREATED", callback_data: "none" },
      { text: "↩️", callback_data: `request_return_tg:${newItem.id}` },
      buildGetListingButton({ ...fields, id: newItem.id }, titleRules),
    ];
    const replyMarkup = {
      inline_keyboard: [
        firstRow,
        [
          { text: "🔴 Post", callback_data: `posted:${newItem.id}` },
          { text: "🗑️", callback_data: `request_delete_tg:${newItem.id}` },
          { text: "🔴 Log", callback_data: `meru:${newItem.id}` },
        ],
      ],
    };

    const tgMsg = await sendTelegramPhoto(c.env, labelBuffer, caption, replyMarkup).catch((err) => {
      console.error("Shortcut Telegram notify failed:", err);
      return null;
    });
    if (!tgMsg) {
      console.error("[SHORTCUT] Failed to send Telegram photo for token:", token);
      await sendTelegramMessage(
        c.env,
        `⚠️ <b>[SHORTCUT] Gửi tem nhãn thất bại</b>\n📦 ID: <code>${package_id}</code>\n<code>${escTg(JSON.stringify(captionData))}</code>`,
        c.env.TELEGRAM_CHAT_ID,
      );
    } else {
      console.log("[SHORTCUT] Telegram photo sent successfully, message_id:", tgMsg.message_id);
    }

    if (tgMsg) {
      await db.execute({
        sql: "UPDATE items SET tg_chat_id = ?, tg_msg_id = ? WHERE id = ?",
        args: [String(tgMsg.chat.id), String(tgMsg.message_id), newItem.id],
      });
    }

    return c.json({ ok: true, package_id, token });
  } catch (err) {
    console.error("Shortcut API failed:", err);
    return c.json({ error: err.message || "Shortcut processing failed" }, 500);
  }
});

externalRoutes.post("/external/mark-posted", async (c) => {
  const apiKey = c.req.header("x-api-key");
  if (!apiKey || apiKey !== c.env.SHORTCUT_API_KEY) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  const body = await c.req.json().catch(() => ({}));
  const serial = (body.serial ?? "").trim();
  if (!serial || serial.length < 4) {
    return c.json({ error: "Missing or too short serial" }, 400);
  }

  try {
    const { rows } = await getDb(c.env).execute({
      sql: "SELECT * FROM items WHERE (LOWER(serial_clean) = LOWER(?) OR serial_raw = ?) AND is_deleted = 0 LIMIT 1",
      args: [serial, serial],
    });
    const item = rows[0];
    if (!item) {
      return c.json({ ok: false, error: `Serial not found: ${serial}` });
    }
    if (item.is_posted) {
      return c.json({ ok: true, already: true, message: `Already posted: ${item.package_id} (${item.serial_clean})` });
    }

    const updated_at = nowISO();
    await getDb(c.env).batch([
      { sql: "UPDATE items SET is_posted = 1, updated_at = ? WHERE id = ?", args: [updated_at, item.id] },
      {
        sql: "INSERT INTO edit_logs(item_id, actor, changes_json, created_at) VALUES(?,?,?,?)",
        args: [item.id, "Shortcut", JSON.stringify({ is_posted: 1, method: "shortcut" }), updated_at],
      },
    ]);

    c.executionCtx.waitUntil(syncTelegramButtons(c.env, item.id).catch((e) => console.error("Sync TG mark-posted failed:", e)));
    c.executionCtx.waitUntil(syncOrderToNotion(c.env, item.id));

    try {
      const msg = `✅ <b>Đã đăng (Shortcut)</b>\n📦 ID: <code>${item.package_id}</code>\n🏷️ ${escTg(item.name)}\n🔢 Serial: <code>${item.serial_clean || "-"}</code>`;
      await tgApi(c.env, "sendMessage", { chat_id: c.env.DELETE_GROUP_CHAT_ID, text: msg, parse_mode: "HTML" });
    } catch (err) {
      console.error("TG notify mark-posted failed:", err);
    }

    return c.json({ ok: true, message: `Marked as posted: ${item.package_id} — ${item.name} (${item.serial_clean})` });
  } catch (err) {
    return c.json({ error: err.message }, 500);
  }
});

/** Shortcut API: create a calendar order from an external POST. */
externalRoutes.post("/external/create-order", async (c) => {
  const apiKey = c.req.header("x-api-key");
  if (!apiKey || apiKey !== c.env.SHORTCUT_API_KEY) {
    return c.json({ error: "Unauthorized. Missing or invalid x-api-key header." }, 401);
  }

  try {
    const body = await c.req.json().catch(() => ({}));
    let name = String(body.name ?? "").trim();
    const link = normalizeProductLink(body.link ?? "");

    const rawBuyPrice = body.buy_price;
    const hasBuyPrice = rawBuyPrice !== undefined && rawBuyPrice !== null && String(rawBuyPrice).trim() !== "";
    let buy_price = hasBuyPrice ? parseFloat(rawBuyPrice) : null;

    const rawSoldPrice = body.sold_price;
    const parsedSoldPrice =
      rawSoldPrice !== undefined && rawSoldPrice !== null && String(rawSoldPrice).trim() !== ""
        ? parseFloat(rawSoldPrice)
        : 0;
    const sold_price = Number.isFinite(parsedSoldPrice) ? parsedSoldPrice : 0;

    if (link && (!name || !hasBuyPrice)) {
      const meta = await fetchProductMetaFromLink(link);
      if (!name && meta.title) name = meta.title;
      if (!hasBuyPrice && meta.price !== null) buy_price = meta.price;
    }

    buy_price = Number.isFinite(buy_price) ? buy_price : 0;

    if (!name) {
      return c.json({ error: "Product name is required (or could not extract title from link)" }, 400);
    }

    const order_date = parseAndNormalizeDate(body.order_date);
    const package_id = await nextPackageId(c.env);
    const token = genToken();
    const t = nowISO();
    const rawShipFee = body.ship_fee;
    const parsedShipFee =
      rawShipFee !== undefined && rawShipFee !== null && String(rawShipFee).trim() !== ""
        ? parseFloat(rawShipFee)
        : null;
    const db = getDb(c.env);
    const ship_fee = Number.isFinite(parsedShipFee) ? parsedShipFee : await resolveShipFee(db, name);
    const profit = sold_price * 0.9 - buy_price - ship_fee;
    const ins = await db.execute({
      sql: `
        INSERT INTO items (
          package_id, token, name, buy_price, sold_price, ship_fee, profit, link, is_order, order_date,
          status, inventory_status, created_at, updated_at, is_deleted, created_by, category
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, 'ORDERED', 'UNKNOWN', ?, ?, 0, 'shortcut', ?)
      `,
      args: [
        package_id, token, name, buy_price, sold_price, ship_fee, profit, link, order_date,
        t, t, await detectCategory(c.env, name),
      ],
    });
    const createdId = Number(ins.lastInsertRowid);
    if (createdId) c.executionCtx.waitUntil(syncOrderToNotion(c.env, createdId));

    return c.json({ ok: true, id: createdId, package_id, token, name, buy_price, ship_fee, profit });
  } catch (e) {
    console.error("Create order API failed:", e);
    return c.json({ error: e.message || "Create order failed" }, 500);
  }
});

/** Shortcut API: update the shipping MVD (and optional ship fee) of an order. */
externalRoutes.post("/external/update-order-shipment", async (c) => {
  const apiKey = c.req.header("x-api-key");
  if (!apiKey || apiKey !== c.env.SHORTCUT_API_KEY) {
    return c.json({ error: "Unauthorized. Missing or invalid x-api-key header." }, 401);
  }

  try {
    const body = await c.req.json().catch(() => ({}));
    const { order_id, name, token, mvd, link, product_code, code } = body;
    const rawShipFee = body.ship_fee;
    const parsedShipFee =
      rawShipFee !== undefined && rawShipFee !== null && String(rawShipFee).trim() !== ""
        ? parseFloat(rawShipFee)
        : null;
    const ship_fee = Number.isFinite(parsedShipFee) ? parsedShipFee : null;

    const updated_mvd = String(mvd ?? "").trim();
    if (!updated_mvd) return c.json({ error: "Tracking number (mvd) is required" }, 400);

    const rawCodeInput = String(product_code ?? code ?? "").trim();
    const extractedCode = extractProductCode(rawCodeInput) || extractProductCode(link);

    const db = getDb(c.env);
    await ensureTrackingColumns(db);
    let matchedOrders = [];
    if (order_id) {
      const { rows } = await db.execute({
        sql: "SELECT * FROM items WHERE is_order = 1 AND is_deleted = 0 AND id = ? LIMIT 1",
        args: [order_id],
      });
      matchedOrders = rows;
    } else if (token) {
      const { rows } = await db.execute({
        sql: "SELECT * FROM items WHERE is_order = 1 AND is_deleted = 0 AND token = ? LIMIT 1",
        args: [token],
      });
      matchedOrders = rows;
    } else if (rawCodeInput || link) {
      if (extractedCode) {
        const { rows } = await db.execute({
          sql: "SELECT * FROM items WHERE is_order = 1 AND is_deleted = 0 AND LOWER(COALESCE(link, '')) LIKE ? ORDER BY created_at DESC",
          args: [`%${extractedCode}%`],
        });
        matchedOrders = rows.filter((r) => extractProductCode(r.link) === extractedCode);
      }
      if (!matchedOrders.length && link && String(link).trim()) {
        const { rows } = await db.execute({
          sql: "SELECT * FROM items WHERE is_order = 1 AND is_deleted = 0 AND link = ? ORDER BY created_at DESC",
          args: [String(link).trim()],
        });
        matchedOrders = rows;
      }
      if (!matchedOrders.length && rawCodeInput) {
        const { rows } = await db.execute({
          sql: "SELECT * FROM items WHERE is_order = 1 AND is_deleted = 0 AND LOWER(COALESCE(link, '')) LIKE ? ORDER BY created_at DESC",
          args: [`%${rawCodeInput.toLowerCase()}%`],
        });
        matchedOrders = rows;
      }
    } else if (name) {
      const { rows } = await db.execute({
        sql: "SELECT * FROM items WHERE is_order = 1 AND is_deleted = 0 AND name = ? ORDER BY created_at DESC LIMIT 1",
        args: [name],
      });
      matchedOrders = rows;
    } else {
      const { rows } = await db.execute(
        "SELECT * FROM items WHERE is_order = 1 AND is_deleted = 0 AND (mvd IS NULL OR mvd = '') ORDER BY created_at DESC LIMIT 1",
      );
      if (rows[0]) {
        const fallbackCode = extractProductCode(rows[0].link);
        if (fallbackCode) {
          const sib = await db.execute({
            sql: "SELECT * FROM items WHERE is_order = 1 AND is_deleted = 0 AND (mvd IS NULL OR mvd = '') AND LOWER(COALESCE(link, '')) LIKE ?",
            args: [`%${fallbackCode}%`],
          });
          matchedOrders = sib.rows.filter((r) => extractProductCode(r.link) === fallbackCode);
        }
        if (!matchedOrders.length) matchedOrders = rows;
      }
    }

    const order = matchedOrders[0] || null;
    if (!order) {
      return c.json(
        { error: extractedCode ? `Order not found for product code: ${extractedCode}` : "Order not found" },
        404,
      );
    }

    const allSameMvd = matchedOrders.every((o) => String(o.mvd ?? "").trim() === updated_mvd);
    if (allSameMvd) {
      return c.json({
        ok: true,
        already_updated: true,
        updated_count: 0,
        message: `Đơn hàng đã có sẵn MVD này: ${updated_mvd}`,
        order_id: order.id,
        package_id: order.package_id,
        name: order.name,
        product_code: extractedCode || extractProductCode(order.link),
        mvd: updated_mvd,
      });
    }

    const t = nowISO();
    const stmts = [];
    let firstProfit = 0;
    const hadPrevMvd = matchedOrders.some((o) => {
      const prev = String(o.mvd ?? "").trim();
      return Boolean(prev && prev !== updated_mvd);
    });
    for (let i = 0; i < matchedOrders.length; i++) {
      const item = matchedOrders[i];
      const nextShipFee = ship_fee !== null ? ship_fee : item.ship_fee || (await resolveShipFee(db, item.name));
      const nextProfit = (item.sold_price || 0) * 0.9 - (item.buy_price || 0) - nextShipFee;
      if (i === 0) firstProfit = nextProfit;
      stmts.push({
        sql: `UPDATE items
              SET mvd = ?, ship_fee = ?, profit = ?, updated_at = ?,
                  tracking_carrier = NULL, tracking_status = NULL, tracking_notified_status = NULL,
                  tracking_updated_at = NULL, tracking_checked_at = NULL, notified_delivered_at = NULL
              WHERE id = ?`,
        args: [updated_mvd, nextShipFee, nextProfit, t, item.id],
      });
    }
    const prevMvds = [...new Set(matchedOrders.map((o) => String(o.mvd ?? "").trim()).filter((v) => v && v !== updated_mvd))];
    await db.batch(stmts);
    if (prevMvds.length) {
      c.executionCtx.waitUntil(Promise.all(prevMvds.map((pm) => resyncWarehouseItemsByMvd(c.env, pm))));
    }
    c.executionCtx.waitUntil(syncMatchedWarehouseItemsByMvd(c.env, updated_mvd, order.link || ""));
    c.executionCtx.waitUntil(Promise.all(matchedOrders.map((o) => syncOrderToNotion(c.env, o.id))));

    return c.json({
      ok: true,
      already_updated: false,
      overwritten: hadPrevMvd,
      updated_count: matchedOrders.length,
      message: hadPrevMvd
        ? `Đã ghi đè MVD mới (${matchedOrders.length} món): ${updated_mvd}`
        : `Đã cập nhật MVD thành công (${matchedOrders.length} món): ${updated_mvd}`,
      order_id: order.id,
      package_id: order.package_id,
      name: matchedOrders.map((o) => o.name).join(" + "),
      product_code: extractedCode || extractProductCode(order.link),
      mvd: updated_mvd,
      profit: firstProfit,
    });
  } catch (e) {
    console.error("Update shipment API failed:", e);
    return c.json({ error: e.message || "Update shipment failed" }, 500);
  }
});
