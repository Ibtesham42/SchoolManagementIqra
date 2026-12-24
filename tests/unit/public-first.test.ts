import { existsSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/** Public website first, separate staff sign-in (owner request 2026-12-23). Offline; sessions are stubbed. */
const h = vi.hoisted(() => ({ session: null as unknown, revoked: [] as string[] }));
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", async (orig) => ({
  ...(await orig<typeof import("next/navigation")>()),
  redirect: (to: string) => {
    throw new Error(`REDIRECT ${to}`);
  },
}));
vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({ get: () => (h.session ? { value: "synthetic-token" } : undefined), set: () => undefined, delete: () => undefined }),
}));
vi.mock("@/lib/auth/session", async (orig) => ({
  ...(await orig<typeof import("@/lib/auth/session")>()),
  validateSessionToken: async () => h.session,
  revokeSession: async (t: string) => void h.revoked.push(t),
}));

import { DEFAULT_FOOTER_MENU, DEFAULT_HEADER_MENU, menuOrDefault } from "@/app/(public)/default-menu";
import { logoutAction } from "@/app/(auth)/login/actions";
import { LoginForm } from "@/app/(auth)/login/login-form";
import AdminDashboard from "@/app/admin/dashboard/page";
import AdminPage from "@/app/admin/page";
import { SiteFooter } from "@/components/public/site-footer";
import { SiteHeader } from "@/components/public/site-header";
import { WelcomeHome } from "@/components/public/welcome-home";
import { requireAuth, requirePortal } from "@/lib/auth/context";
import { SYSTEM_PAGES } from "@/modules/cms/cms.rules";

const staff = { userId: "u1", portal: null, mustChangePassword: false };
const parent = { userId: "u2", portal: { kind: "GUARDIAN" }, mustChangePassword: false };
const APP = join(__dirname, "..", "..", "src", "app", "(public)");
const isPublicRoute = (href: string) => existsSync(join(APP, href, "page.tsx"));

beforeEach(() => {
  h.session = null;
  h.revoked = [];
});

describe("public navigation", () => {
  it("the default menu links only to public pages that exist, and reaches every standard page", () => {
    const all = [...DEFAULT_HEADER_MENU, ...DEFAULT_FOOTER_MENU].flatMap((m) => [m.href, ...m.children.map((c) => c.href)]);
    for (const href of all) expect(isPublicRoute(href), href).toBe(true);
    for (const p of SYSTEM_PAGES) expect(all, p.slug).toContain(p.slug === "home" ? "/" : `/${p.slug}`);
  });

  it("the school's own menu replaces the default", () => {
    const own = [{ label: "Ours", href: "/about", openInNewTab: false, children: [] }];
    expect(menuOrDefault(own, DEFAULT_HEADER_MENU)).toBe(own);
    expect(menuOrDefault([], DEFAULT_HEADER_MENU)).toBe(DEFAULT_HEADER_MENU);
  });

  it("the home cards lead to public pages; the header offers the family sign-in, the footer the staff one", () => {
    const home = renderToStaticMarkup(createElement(WelcomeHome, { schoolName: "Demo Public School", place: null, phone: null, photo: null, notices: [], news: [], events: [], principal: null, about: null }));
    expect(home).toMatch(/<h1[^>]*>Demo Public School<\/h1>/);
    for (const [, href] of home.matchAll(/href="([^"]+)"/g)) expect(isPublicRoute(href!.split("#")[0]!), href).toBe(true);
    const header = renderToStaticMarkup(createElement(SiteHeader, { schoolName: "Demo Public School", logoSrc: null, menu: DEFAULT_HEADER_MENU }));
    expect(header).toContain('href="/login"');
    expect(header).not.toMatch(/href="\/(admin|erp)/);
    const footer = renderToStaticMarkup(createElement(SiteFooter, { profile: { name: "Demo Public School", addressLines: [], phones: [], email: null }, menu: [], social: [] }));
    expect(footer).toContain('href="/admin/login"');
  });
});

describe("staff and family entrances", () => {
  it("no session: ERP and /admin go to /admin/login, the portal to /login", async () => {
    await expect(requireAuth()).rejects.toThrow("REDIRECT /admin/login");
    await expect(AdminPage()).rejects.toThrow("REDIRECT /admin/login");
    await expect(AdminDashboard()).rejects.toThrow("REDIRECT /admin/login");
    await expect(requireAuth({ allowPortal: true })).rejects.toThrow(/REDIRECT \/login$/);
    await expect(requirePortal()).rejects.toThrow(/REDIRECT \/login$/);
  });

  it("/admin opens the ERP for staff only: a parent goes to the portal, a pending password change comes first", async () => {
    h.session = staff;
    await expect(AdminPage()).rejects.toThrow(/REDIRECT \/erp$/);
    h.session = parent;
    await expect(AdminPage()).rejects.toThrow(/REDIRECT \/portal$/);
    h.session = { ...staff, mustChangePassword: true };
    await expect(AdminDashboard()).rejects.toThrow("REDIRECT /erp/change-password");
  });

  it("signing out ends the session and returns to the matching entrance", async () => {
    h.session = staff;
    await expect(logoutAction()).rejects.toThrow("REDIRECT /admin/login");
    h.session = parent;
    await expect(logoutAction()).rejects.toThrow(/REDIRECT \/login$/);
    expect(h.revoked).toHaveLength(2);
  });

  it("the staff form leaves out the family-only parts and keeps the same fields", () => {
    const s = renderToStaticMarkup(createElement(LoginForm, { audience: "staff" }));
    const f = renderToStaticMarkup(createElement(LoginForm));
    for (const html of [s, f]) for (const n of ["username", "password"]) expect(html).toContain(`name="${n}"`);
    expect(s).not.toMatch(/remember|\/activate/);
    expect(f).toMatch(/remember/);
    expect(f).toContain("/activate");
  });
});
