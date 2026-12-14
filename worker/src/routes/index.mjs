import { Hono } from "hono";
import { adminRoutes } from "./admin.mjs";
import { authRoutes } from "./auth.mjs";
import { deleteFlowRoutes } from "./delete_flow.mjs";
import { externalRoutes } from "./external.mjs";
import { inventoryRoutes } from "./inventory.mjs";
import { itemRoutes } from "./items.mjs";
import { labelRoutes } from "./label.mjs";
import { orderRoutes } from "./orders.mjs";
import { publicRoutes } from "./public_scan.mjs";
import { reconcileRoutes } from "./reconcile.mjs";
import { telegramRoutes } from "./telegram.mjs";
import { watcherRoutes } from "./watcher.mjs";

export const routes = new Hono()
  .route("/", authRoutes)
  .route("/", itemRoutes)
  .route("/", orderRoutes)
  .route("/", reconcileRoutes)
  .route("/", publicRoutes)
  .route("/", inventoryRoutes)
  .route("/", externalRoutes)
  .route("/", telegramRoutes)
  .route("/", adminRoutes)
  .route("/", deleteFlowRoutes)
  .route("/", labelRoutes)
  .route("/", watcherRoutes);
