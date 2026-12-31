import { getCookie } from "hono/cookie";
import { createMiddleware } from "hono/factory";
import { resolveUser, SESSION_COOKIE } from "./auth.mjs";

const LOGIN_PAGE = "/login.html";
const LIST_PAGE = "/list.html";
const ADMIN_PAGES = new Map([
  ["/reconcile.html", LIST_PAGE],
  ["/watcher.html", LIST_PAGE],
  ["/settings.html", LIST_PAGE],
]);
const SUPER_ADMIN_PAGES = new Set(["/watcher.html", "/settings.html"]);

/** Send visitors without a session to the login page before an HTML page is served. */
export const pageGuard = createMiddleware(async (c, next) => {
  const pathname = c.req.path;
  if (pathname === "/" || pathname === LOGIN_PAGE) {
    const user = await resolveUser(c.env, getCookie(c, SESSION_COOKIE));
    if (user) return c.redirect(LIST_PAGE, 302);
    return pathname === "/" ? c.redirect(LOGIN_PAGE, 302) : next();
  }
  if (!pathname.endsWith(".html")) return next();
  const user = await resolveUser(c.env, getCookie(c, SESSION_COOKIE));
  if (!user) return c.redirect(LOGIN_PAGE, 302);
  if (SUPER_ADMIN_PAGES.has(pathname)) {
    const superAdmin = c.env.SUPER_ADMIN_USER || c.env.ADMIN_USER;
    if (user.role !== "admin" || user.username !== superAdmin) return c.redirect(LIST_PAGE, 302);
    return next();
  }
  const redirect = user.role !== "admin" ? ADMIN_PAGES.get(pathname) : undefined;
  if (redirect) return c.redirect(redirect, 302);
  return next();
});
