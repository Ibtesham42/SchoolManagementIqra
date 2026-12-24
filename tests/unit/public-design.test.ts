import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

/** Public website design (owner request 2026-12-23): current-page marking, section links and home page excerpts. Offline. */
vi.mock("server-only", () => ({}));

import { DEFAULT_HEADER_MENU, sectionLinks } from "@/app/(public)/default-menu";
import { clip, pageExcerpt } from "@/app/(public)/excerpt";
import { boardLines } from "@/components/public/school-scene";
import { SectionLinks } from "@/components/public/section-links";
import { isCurrent } from "@/components/public/site-nav";
import { WelcomeHome } from "@/components/public/welcome-home";

const page = (sections: { type: "hero" | "rich_text"; content: unknown }[]) => ({ slug: "about", title: "About us", description: null, publishedAt: new Date(0), sections });

describe("the drawn school", () => {
  it("paints the school's name on the board in at most two lines, and leaves a very long one off", () => {
    expect(boardLines("Demo Public School")).toEqual(["Demo Public School"]);
    expect(boardLines("Sample Public Higher Secondary School")).toEqual(["Sample Public Higher", "Secondary School"]);
    expect(boardLines("A".repeat(30))).toEqual([]);
    expect(boardLines("Sample ".repeat(9))).toEqual([]);
  });
});

describe("navigation", () => {
  it("marks the page and the area it belongs to, never Home for every page, never an external link", () => {
    expect(isCurrent("/", "/")).toBe(true);
    expect(isCurrent("/", "/news")).toBe(false);
    expect(isCurrent("/news", "/news/sample-item")).toBe(true);
    expect(isCurrent("/news", "/newsletter")).toBe(false);
    expect(isCurrent("/admissions#enquiry", "/admissions")).toBe(true);
    for (const href of ["https://example.org/news", "//example.org", "mailto:a@example.org"]) expect(isCurrent(href, "/news")).toBe(false);
  });

  it("a page in a menu group links to its siblings; a page on its own shows none", () => {
    const links = sectionLinks(DEFAULT_HEADER_MENU, "/facilities");
    expect(links.map((l) => l.href)).toEqual(["/about", "/principal-message", "/history-vision", "/facilities", "/staff"]);
    const html = renderToStaticMarkup(createElement(SectionLinks, { links, path: "/facilities" }));
    expect(html.match(/aria-current="page"/g)).toHaveLength(1);
    expect(sectionLinks(DEFAULT_HEADER_MENU, "/academics")).toEqual([]);
    expect(renderToStaticMarkup(createElement(SectionLinks, { links: [], path: "/academics" }))).toBe("");
  });
});

describe("home page excerpts", () => {
  it("come only from a published page with text; markup becomes plain text", () => {
    expect(pageExcerpt(null)).toBeNull();
    expect(pageExcerpt(page([{ type: "hero", content: { heading: "Only a banner" } }]))).toBeNull();
    const e = pageExcerpt(page([{ type: "hero", content: { heading: "H", imageFileId: "f1", imageAlt: "Gate" } }, { type: "rich_text", content: { body: "**Synthetic** text." } }]));
    expect(e).toEqual({ title: "About us", text: "Synthetic text.", href: "/about", imageSrc: "/api/v1/files/f1", imageAlt: "Gate" });
  });

  it("are cut between words", () => {
    expect(clip("one two three", 13)).toBe("one two three");
    expect(clip("one two, three", 9)).toBe("one two…");
    expect(clip("abcdefghij", 4)).toBe("abcd…");
  });

  it("a part with nothing published is left out of the home page", () => {
    const html = renderToStaticMarkup(createElement(WelcomeHome, { schoolName: "Demo Public School", place: null, phone: null, photo: null, notices: [], news: [], events: [], principal: null, about: null }));
    expect(html).not.toMatch(/<img|News and events|See all/);
    expect(html.match(/<h1/g)).toHaveLength(1);
  });
});
