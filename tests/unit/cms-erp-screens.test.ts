import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { contentState, isPostKind } from "@/app/erp/website/labels";
import { websiteAccess } from "@/app/erp/website/access";
import { DONE_MESSAGES, isDoneCode } from "@/app/erp/website/done-notice";
import { HIGHLIGHT_ROWS, sectionContentFromForm } from "@/app/erp/website/section-form-data";
import { NAV_ITEMS, visibleNavItems } from "@/components/erp/nav-items";
import { normalizeGrant, ROLES } from "@/lib/rbac/catalog";
import { buildPermissionMap, hasPermission, scopeFor, type AuthContext } from "@/lib/rbac/authorize";
import { parseSectionContent, SECTION_TYPES } from "@/modules/cms/sections";

/** Phase 8B-M3 — ERP website screens: form → section content, states, access, navigation, wiring. */

const fd = (o: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(o)) f.set(k, v);
  return f;
};

describe("section editor form → content (validated by the strict section schemas)", () => {
  it("every section type: a filled-in form produces valid content", () => {
    const filled: Record<string, Record<string, string>> = {
      hero: { heading: "Welcome", subheading: "", imageFileId: "", imageAlt: "", ctaLabel: "", ctaHref: "" },
      rich_text: { heading: "", body: "## About\n\nText" },
      highlights: { heading: "Why us", item0Title: "Labs", item0Text: "Science labs", item3Title: "Sports", item3Text: "Big ground" },
      latest_posts: { heading: "", kind: "EVENT", count: "3" },
      downloads: { heading: "Forms", category: "" },
      gallery: { heading: "", count: "6" },
      call_to_action: { heading: "Admissions open", text: "", ctaLabel: "Apply", ctaHref: "/admissions" },
      contact_details: { heading: "", showMap: "on" },
    };
    for (const t of SECTION_TYPES) {
      const content = sectionContentFromForm(t, fd(filled[t]!));
      const r = parseSectionContent(t, content);
      expect(r.success, `${t}: ${JSON.stringify(content)}`).toBe(true);
    }
  });
  it("empty optional text is absent; a button needs both fields; highlight rows skip blanks", () => {
    expect(sectionContentFromForm("hero", fd({ heading: "Hi", subheading: " ", ctaLabel: "", ctaHref: "" }))).toEqual({ heading: "Hi" });
    expect(sectionContentFromForm("hero", fd({ heading: "Hi", ctaLabel: "Go", ctaHref: "" }))).toEqual({ heading: "Hi", cta: { label: "Go", href: "" } });
    expect(parseSectionContent("hero", { heading: "Hi", cta: { label: "Go", href: "" } }).success).toBe(false); // half a button is refused
    const h = sectionContentFromForm("highlights", fd({ item1Title: "A", item1Text: "B" }));
    expect(h).toEqual({ items: [{ title: "A", text: "B" }] });
    expect(HIGHLIGHT_ROWS).toBe(8);
    expect(sectionContentFromForm("contact_details", fd({}))).toEqual({ showMap: false });
  });
  it("unsafe links and missing image descriptions are refused at save", () => {
    expect(parseSectionContent("call_to_action", sectionContentFromForm("call_to_action", fd({ heading: "x", ctaLabel: "Go", ctaHref: "javascript:alert(1)" }))).success).toBe(false);
    expect(parseSectionContent("hero", sectionContentFromForm("hero", fd({ heading: "x", imageFileId: "f1", imageAlt: "" }))).success).toBe(false);
    expect(parseSectionContent("latest_posts", sectionContentFromForm("latest_posts", fd({ kind: "NOTICE", count: "abc" }))).success).toBe(false);
  });
});

describe("content state shown to staff", () => {
  const now = new Date("2026-12-16T10:00:00Z");
  const h = (n: number) => new Date(now.getTime() + n * 3600_000);
  it("draft / scheduled / live / ended / archived", () => {
    expect(contentState("DRAFT", null, null, now)).toBe("DRAFT");
    expect(contentState("PUBLISHED", h(1), null, now)).toBe("SCHEDULED");
    expect(contentState("PUBLISHED", h(-1), null, now)).toBe("LIVE");
    expect(contentState("PUBLISHED", h(-2), h(-1), now)).toBe("EXPIRED");
    expect(contentState("ARCHIVED", h(-2), null, now)).toBe("ARCHIVED");
    expect(isPostKind("EVENT")).toBe(true);
    expect(isPostKind("toString")).toBe(false);
  });
});

const ctxOf = (roleKey: string, portal: AuthContext["portal"] = null): AuthContext => {
  const role = ROLES.find((r) => r.key === roleKey)!;
  const rows = role.grants.map(normalizeGrant).map((g) => ({ roleKey, isSystem: false, permissionKey: g.key, scope: g.scope }));
  return { userId: "u", username: "u", displayName: "u", roleKeys: [roleKey], isSuperAdmin: roleKey === "SUPER_ADMIN", permissions: buildPermissionMap(rows), sessionId: "s", portal, mustChangePassword: false };
};

describe("access on the website screens (mirrors the services; table-driven over every role)", () => {
  it("each role's read / edit / publish follows its cms.* grants; portal accounts get nothing", () => {
    for (const r of ROLES) {
      const keys = new Set(r.grants.map((g) => normalizeGrant(g).key));
      const a = websiteAccess(ctxOf(r.key));
      const su = r.key === "SUPER_ADMIN";
      expect(a.read, r.key).toBe(su || keys.has("cms.read"));
      expect(a.edit, r.key).toBe(a.read && (su || keys.has("cms.edit")));
      expect(a.publish, r.key).toBe(a.read && (su || keys.has("cms.publish")));
      // Changing live content needs both rights.
      expect(a.canEdit("PUBLISHED"), r.key).toBe(a.edit && a.publish);
      expect(a.canEdit("DRAFT"), r.key).toBe(a.edit);
    }
    const parent = websiteAccess(ctxOf("PARENT", { kind: "GUARDIAN" } as AuthContext["portal"]));
    expect([parent.read, parent.edit, parent.publish]).toEqual([false, false, false]);
  });
  it("the Website menu link shows exactly for cms.read holders", () => {
    expect(NAV_ITEMS.some((n) => n.href === "/erp/website")).toBe(true);
    for (const r of ROLES) {
      const ctx = ctxOf(r.key);
      const shown = visibleNavItems((k) => hasPermission(ctx, k), (k) => scopeFor(ctx, k)).some((n) => n.href === "/erp/website");
      expect(shown, r.key).toBe(r.key === "SUPER_ADMIN" || r.grants.some((g) => normalizeGrant(g).key === "cms.read"));
    }
  });
});

const ROOT = join(__dirname, "..", "..");
const walk = (d: string): string[] => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f)]));
const screens = walk(join(ROOT, "src", "app", "erp", "website")).filter((f) => f.endsWith("page.tsx"));

describe("wiring (source)", () => {
  it("every website screen checks access server-side before loading data", () => {
    expect(screens.length).toBeGreaterThanOrEqual(11);
    for (const f of screens) {
      const src = readFileSync(f, "utf8");
      expect(src, f).toMatch(/await requireAuth\(\)/);
      expect(src, f).toMatch(/websiteAccess\(ctx\)(\.(read|edit))?/);
      expect(src, f).toMatch(/return <NotPermitted \/>/);
      expect(src, f).not.toMatch(/@\/lib\/db|prisma\./);
      expect(src, f).not.toMatch(/dangerouslySetInnerHTML|force-static/);
    }
  });
  it("every server action authenticates and validates with a strict schema before calling a service", () => {
    const src = readFileSync(join(ROOT, "src", "app", "erp", "website", "actions.ts"), "utf8");
    const exported = [...src.matchAll(/export async function (\w+)\(/g)].map((m) => m[1]);
    expect(exported.length).toBeGreaterThanOrEqual(29);
    for (const name of exported) {
      const body = src.slice(src.indexOf(`export async function ${name}(`)).split("\nexport ")[0]!;
      expect(body, name).toMatch(/\b(run|runThenGo)\(\w+Schema,/);
    }
    expect(src).not.toMatch(/@\/lib\/db|prisma\./);
  });
  it("upload forms post to the CMS upload routes, which answer plain form posts with a 303 to a fixed ERP path", () => {
    const lib = readFileSync(join(ROOT, "src", "lib", "http", "cms-upload.ts"), "utf8");
    expect(lib).toMatch(/status: 303/);
    expect(lib).toMatch(/\?upload=\$\{code\}/);
    for (const r of ["posts/[id]/cover", "albums/[id]/images"]) expect(readFileSync(join(ROOT, "src", "app", "api", "v1", "cms", ...r.split("/"), "route.ts"), "utf8")).toMatch(/PATH_ID\.test\(id\) \? `\/erp\/website\//);
  });
});

describe("status-change results survive the re-render (e2e 2026-12-16 finding)", () => {
  it("only known done codes show a message", () => {
    expect(Object.keys(DONE_MESSAGES).sort()).toEqual(["archived", "published", "scheduled", "unpublished"]);
    for (const c of Object.keys(DONE_MESSAGES)) expect(isDoneCode(c)).toBe(true);
    for (const c of ["", "PUBLISHED", "toString", "__proto__", ["published"], undefined]) expect(isDoneCode(c)).toBe(false);
  });

  it("every publish / archive / take-off action redirects back to its own screen with ?done=<code>", () => {
    const src = readFileSync(join(ROOT, "src", "app", "erp", "website", "actions.ts"), "utf8").replace(/\r\n/g, "\n");
    const names = ["publishPageAction", "unpublishPageAction", "publishPostAction", "archivePostAction", "publishDownloadAction", "archiveDownloadAction", "publishAlbumAction", "archiveAlbumAction"];
    for (const n of names) {
      const body = src.slice(src.indexOf(`export async function ${n}(`)).split("\nexport ")[0]!;
      expect(body, n).toMatch(/return runThenGo\(/);
      expect(body, n).toMatch(/back\("(pages|posts|downloads|gallery)", d\.id, /);
    }
  });

  it("every record screen shows the result banner", () => {
    for (const area of ["pages", "posts", "downloads", "gallery"]) {
      expect(readFileSync(join(ROOT, "src", "app", "erp", "website", area, "[id]", "page.tsx"), "utf8"), area).toMatch(/<DoneNotice code=\{sp\.done\} \/>/);
    }
  });
});
