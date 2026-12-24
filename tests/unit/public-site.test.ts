import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { contactProfile } from "@/app/(public)/site-data";
import { buildCsp } from "@/lib/csp";
import { normalizeGrant, ROLES } from "@/lib/rbac/catalog";
import { buildPermissionMap, type AuthContext } from "@/lib/rbac/authorize";
import { SYSTEM_PAGES } from "@/modules/cms/cms.rules";
import { SECTION_TYPES } from "@/modules/cms/sections";
import { FALLBACK_PROFILE } from "@/modules/settings/settings.public";
import { normalizeMapInput, readWebsiteSettings, SOCIAL_NETWORKS, websiteSettingsFormSchema, websiteSettingsSchema } from "@/modules/settings/settings.schemas";
import { canEditWebsiteSettings } from "@/modules/settings/settings.service";
import { MapEmbed } from "@/components/public/map-embed";
import { HeroSection } from "@/components/public/sections/hero-section";
import { SiteFooter } from "@/components/public/site-footer";
import { SiteHeader } from "@/components/public/site-header";

/** Phase 8C-M1 — public layout, system pages, contact map (P8-O3) and website settings. Offline; no database. */
const ROOT = join(__dirname, "..", "..");
const MAP = "https://www.google.com/maps/embed?pb=!1m18!1m12!1m3!1d1!2d77.2!3d28.6";
const form = (over: Record<string, string> = {}) => ({ mapEmbedUrl: "", ...Object.fromEntries(SOCIAL_NETWORKS.map((n) => [`social_${n}`, ""])), ...over });

describe("website settings (features.website)", () => {
  it("takes Google's whole <iframe> snippet and keeps only its src; empty means no map", () => {
    expect(normalizeMapInput(`<iframe src="${MAP.replace(/&/g, "&amp;")}&amp;z=3" width="600" height="450" style="border:0;" allowfullscreen="" loading="lazy"></iframe>`)).toBe(`${MAP}&z=3`);
    expect(normalizeMapInput(`<iframe src='${MAP}'></iframe>`)).toBe(MAP);
    expect(normalizeMapInput(`  ${MAP}  `)).toBe(MAP);
    expect(normalizeMapInput("   ")).toBeNull();
  });

  it("saves a Google embed and https social links; refuses any other frame address", () => {
    const ok = websiteSettingsFormSchema.safeParse(form({ mapEmbedUrl: `<iframe src="${MAP}"></iframe>`, social_facebook: "https://facebook.com/demo-school" }));
    expect(ok.success && ok.data).toEqual({ mapEmbedUrl: MAP, socialLinks: [{ network: "facebook", url: "https://facebook.com/demo-school" }] });
    for (const bad of [
      "http://www.google.com/maps/embed?pb=1",
      "https://maps.google.com/maps/embed?pb=1",
      "https://www.google.com.evil.test/maps/embed?pb=1",
      "https://evil.test/?u=https://www.google.com/maps/embed",
      "https://user@www.google.com/maps/embed?pb=1",
      "https://www.google.com:8443/maps/embed?pb=1",
      "https://www.google.com/search?q=maps",
      "javascript:alert(1)",
      `<iframe src="javascript:alert(1)"></iframe>`,
      `<iframe srcdoc="<script>alert(1)</script>"></iframe>`,
    ]) {
      const r = websiteSettingsFormSchema.safeParse(form({ mapEmbedUrl: bad }));
      expect(r.success, bad).toBe(false);
      if (!r.success) expect(r.error.issues[0]!.path).toEqual(["mapEmbedUrl"]);
    }
  });

  it("refuses non-https social links (named field) and unknown form fields", () => {
    for (const bad of ["http://facebook.com/x", "javascript:alert(1)", "facebook.com/x", "https://user:pw@facebook.com/x"]) {
      const r = websiteSettingsFormSchema.safeParse(form({ social_youtube: bad }));
      expect(r.success, bad).toBe(false);
      if (!r.success) expect(r.error.issues[0]!.path).toEqual(["social_youtube"]);
    }
    expect(websiteSettingsFormSchema.safeParse({ ...form(), extra: "x" }).success).toBe(false);
    expect(websiteSettingsSchema.safeParse({ socialLinks: [{ network: "x", url: "https://x.com/a" }, { network: "x", url: "https://x.com/b" }] }).success).toBe(false);
  });

  it("a missing or tampered stored block reads as 'no map, no links' (never rendered as stored)", () => {
    const none = { mapEmbedUrl: null, socialLinks: [] };
    expect(readWebsiteSettings(null)).toEqual(none);
    expect(readWebsiteSettings({ portal: {} })).toEqual(none);
    expect(readWebsiteSettings({ website: { mapEmbedUrl: "https://evil.test/frame" } })).toEqual(none);
    expect(readWebsiteSettings({ website: { mapEmbedUrl: MAP, socialLinks: [{ network: "facebook", url: "javascript:alert(1)" }] } })).toEqual(none);
    expect(readWebsiteSettings({ website: { mapEmbedUrl: MAP } })).toEqual({ mapEmbedUrl: MAP, socialLinks: [] });
  });

  it("only cms.publish holders may save (table-driven over every role); portal accounts never", () => {
    const ctxOf = (roleKey: string, portal: AuthContext["portal"] = null): AuthContext => {
      const role = ROLES.find((r) => r.key === roleKey)!;
      const rows = role.grants.map(normalizeGrant).map((g) => ({ roleKey, isSystem: false, permissionKey: g.key, scope: g.scope }));
      return { userId: "u", username: "u", displayName: "u", roleKeys: [roleKey], isSuperAdmin: roleKey === "SUPER_ADMIN", permissions: buildPermissionMap(rows), sessionId: "s", portal, mustChangePassword: false };
    };
    for (const r of ROLES) expect(canEditWebsiteSettings(ctxOf(r.key)), r.key).toBe(r.key === "SUPER_ADMIN" || r.grants.some((g) => normalizeGrant(g).key === "cms.publish"));
    expect(canEditWebsiteSettings(ctxOf("SCHOOL_ADMIN", { kind: "GUARDIAN" } as AuthContext["portal"]))).toBe(false);
  });
});

describe("CSP and the map (P8-O3)", () => {
  it("frames only https://www.google.com; nothing may frame this site", () => {
    const csp = buildCsp({ nonce: "n", dev: false, https: true });
    expect(csp).toMatch(/(^|; )frame-src https:\/\/www\.google\.com(;|$)/);
    expect(csp).toMatch(/frame-ancestors 'none'/);
    expect(csp).not.toMatch(/frame-src[^;]*\*/);
  });

  it("the embed is sandboxed (no top navigation, no forms), lazy and sends no referrer", () => {
    const html = renderToStaticMarkup(createElement(MapEmbed, { src: MAP, title: "Map: Demo Public School" }));
    expect(html).toContain('sandbox="allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox"');
    expect(html).not.toMatch(/allow-top-navigation|allow-forms/);
    expect(html).toMatch(/referrerpolicy="no-referrer"/i);
    expect(html).toContain('loading="lazy"');
    expect(html).toContain('title="Map: Demo Public School"');
  });
});

describe("public layout pieces", () => {
  it("contact details come from settings only: address lines built from the profile, nothing invented when unset", () => {
    expect(contactProfile(FALLBACK_PROFILE)).toEqual({ name: "School", addressLines: [], phones: [], email: null });
    const p = contactProfile({ ...FALLBACK_PROFILE, name: "Demo Public School", address: { line1: "1 Example Road", line2: null, city: "Sampletown", state: "Example State", pinCode: "000000", country: "India" }, phones: ["+91 00000 00000"] });
    expect(p.addressLines).toEqual(["1 Example Road", "Sampletown, Example State 000000", "India"]);
  });

  it("header: skip link, sign-in, two-level menu without JavaScript; external new-tab links get noopener", () => {
    const html = renderToStaticMarkup(
      createElement(SiteHeader, { schoolName: "Demo Public School", logoSrc: null, menu: [{ label: "About", href: "/about", openInNewTab: false, children: [{ label: "Board", href: "https://example.org/board", openInNewTab: true }] }] }),
    );
    expect(html).toContain('href="#main"');
    expect(html).toContain('href="/login"');
    expect(html).toContain("<details");
    expect(html).toMatch(/href="https:\/\/example\.org\/board"[^>]* target="_blank" rel="noopener noreferrer"/);
    expect(html).not.toContain("<script");
  });

  it("footer: verify link always; social links open safely; empty menus render nothing extra", () => {
    const html = renderToStaticMarkup(createElement(SiteFooter, { profile: { name: "Demo Public School", addressLines: [], phones: [], email: null }, menu: [], social: [{ label: "Facebook", url: "https://facebook.com/demo" }] }));
    expect(html).toContain('href="/verify"');
    expect(html).toMatch(/href="https:\/\/facebook\.com\/demo"[^>]* target="_blank" rel="noopener noreferrer"/);
    expect(html).not.toContain("footer-links");
  });

  it("a banner first on the page is its h1; later banners are h2", () => {
    expect(renderToStaticMarkup(createElement(HeroSection, { heading: "Welcome", first: true }))).toContain("<h1");
    expect(renderToStaticMarkup(createElement(HeroSection, { heading: "Welcome", first: false }))).toContain("<h2");
  });
});

describe("public pages (source)", () => {
  const walk = (d: string): string[] => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f)]));
  const publicFiles = [...walk(join(ROOT, "src", "app", "(public)")), ...walk(join(ROOT, "src", "components", "public"))].filter((f) => /\.tsx?$/.test(f));
  const read = (f: string) => readFileSync(f, "utf8");

  it("read published data only: never the CMS edit services or the database client; no injected HTML; no static pages", () => {
    for (const f of publicFiles) {
      const src = read(f);
      expect(src, f).not.toMatch(/cms\.service|cms-posts\.service|cms-gallery\.service|@\/lib\/db["']|generated\/prisma/);
      expect(src, f).not.toMatch(/dangerouslySetInnerHTML/);
      expect(src, f).not.toMatch(/force-static/);
    }
  });

  it("every section type has a renderer", () => {
    const src = read(join(ROOT, "src", "app", "(public)", "page-sections.tsx"));
    for (const t of SECTION_TYPES) expect(src, t).toContain(`case "${t}":`);
  });

  it("the system pages exist as routes and the old placeholder home is gone", () => {
    for (const slug of SYSTEM_PAGES.map((p) => p.slug).filter((s) => s !== "home")) expect(read(join(ROOT, "src", "app", "(public)", slug, "page.tsx")), slug).toMatch(slug === "contact" ? /getPublishedPage\("contact"\)/ : new RegExp(`slug="${slug}"`));
    expect(() => statSync(join(ROOT, "src", "app", "page.tsx"))).toThrow();
    expect(read(join(ROOT, "src", "app", "(public)", "layout.tsx"))).toContain('<main id="main"');
    expect(read(join(ROOT, "src", "app", "(public)", "verify", "page.tsx"))).not.toContain("<main");
  });
});
