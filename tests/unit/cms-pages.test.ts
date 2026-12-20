import { describe, expect, it } from "vitest";
import { canonical, snapshotOf } from "@/modules/cms/cms.service";
import { getPublishedPage, toPublicPage } from "@/modules/cms/cms.public";
import { TtlCache } from "@/lib/ttl-cache";

/** Phase 8B-M1 — publish snapshot and public page read (pure parts; DB behaviour in tests/integration/cms-pages.test.ts). */

describe("publish snapshot", () => {
  it("keeps visible sections in order and drops hidden ones (a hidden draft never goes live)", () => {
    const snap = snapshotOf({ title: "Home", description: null }, [
      { type: "hero", isVisible: true, content: { heading: "Welcome" } },
      { type: "rich_text", isVisible: false, content: { body: "secret draft" } },
      { type: "highlights", isVisible: true, content: { items: [{ title: "a", text: "b" }] } },
    ]);
    expect(snap.sections.map((s) => s.type)).toEqual(["hero", "highlights"]);
    expect(JSON.stringify(snap)).not.toContain("secret draft");
  });
  it("canonical JSON ignores key order (unpublished-changes flag)", () => {
    expect(canonical({ b: 1, a: [{ y: 2, x: 1 }] })).toBe(canonical({ a: [{ x: 1, y: 2 }], b: 1 }));
    expect(canonical({ a: 1 })).not.toBe(canonical({ a: 2 }));
  });
});

describe("public page read", () => {
  const at = new Date("2026-12-16T00:00:00Z");
  it("re-validates snapshot sections and drops anything that no longer matches", () => {
    const p = toPublicPage(
      "home",
      {
        title: "Home",
        description: "Welcome",
        sections: [
          { type: "hero", content: { heading: "Hi" } },
          { type: "hero", content: { heading: "x", cta: { label: "Go", href: "javascript:alert(1)" } } },
          { type: "unknown_type", content: {} },
          { type: "rich_text", content: { body: "ok", extra: "not allowed" } },
          null,
        ],
      },
      at,
    );
    expect(p?.sections).toEqual([{ type: "hero", content: { heading: "Hi" } }]);
    expect(p?.description).toBe("Welcome");
  });
  it("a malformed snapshot is no page", () => {
    expect(toPublicPage("x", null, at)).toBeNull();
    expect(toPublicPage("x", [], at)).toBeNull();
    expect(toPublicPage("x", { sections: [] }, at)).toBeNull();
  });
  it("a malformed slug is answered without any database work (unit runs have no database)", async () => {
    expect(await getPublishedPage("../etc/passwd")).toBeNull();
    expect(await getPublishedPage("UPPER")).toBeNull();
    expect(await getPublishedPage("a".repeat(81))).toBeNull();
  });
  it("TtlCache.delete removes one entry", () => {
    const c = new TtlCache<number>(1000, 4);
    c.set("a", 1, 0);
    c.set("b", 2, 0);
    c.delete("a");
    expect(c.get("a", 1)).toBeUndefined();
    expect(c.get("b", 1)).toBe(2);
  });
});
