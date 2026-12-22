import { describe, expect, it } from "vitest";
import { assistantSettingsSchema, readAssistantSettings } from "@/lib/ai/assistant-settings";
import { CHUNK_MAX, chunkKnowledge, MAX_CHUNKS } from "@/modules/assistant/assistant.rules";
import { faqFieldsSchema, knowledgeActiveSchema, knowledgeFieldsSchema, updateKnowledgeSchema } from "@/modules/assistant/assistant.schemas";

// Phase 9-M1: pure rules and schemas of the assistant's knowledge admin (synthetic text only).

describe("chunkKnowledge", () => {
  it("keeps short paragraphs together and prefixes every passage with the title", () => {
    const c = chunkKnowledge("Admissions", "Admissions open in April.\n\nForms are available at the office.");
    expect(c).toEqual(["Admissions: Admissions open in April.\nForms are available at the office."]);
  });

  it("splits long text into passages no longer than CHUNK_MAX, at sentence ends where possible", () => {
    const sentence = "Synthetic sentence about the school library and its opening hours. ";
    const c = chunkKnowledge("Library", sentence.repeat(60));
    expect(c.length).toBeGreaterThan(2);
    for (const p of c) {
      expect(p.startsWith("Library: ")).toBe(true);
      expect(p.length).toBeLessThanOrEqual(CHUNK_MAX);
    }
    expect(c.slice(0, -1).every((p) => p.trimEnd().endsWith("."))).toBe(true);
    // nothing lost: every word of the source is in some passage
    expect(c.map((p) => p.replace("Library: ", "")).join(" ").split(/\s+/).filter(Boolean).length).toBe(sentence.repeat(60).split(/\s+/).filter(Boolean).length);
  });

  it("hard-cuts a paragraph without spaces and signals overflow past MAX_CHUNKS", () => {
    expect(chunkKnowledge("T", "x".repeat(3000)).every((p) => p.length <= CHUNK_MAX)).toBe(true);
    const huge = Array.from({ length: 200 }, (_, i) => `Paragraph ${i} ${"word ".repeat(150)}`).join("\n\n");
    expect(chunkKnowledge("Big", huge).length).toBe(MAX_CHUNKS + 1); // the service refuses anything above MAX_CHUNKS
  });

  it("ignores blank paragraphs and normalises whitespace", () => {
    expect(chunkKnowledge(" Fees ", "\r\n\r\n  Fee   details\tbelow.  \r\n\r\n\r\n")).toEqual(["Fees: Fee details below."]);
  });
});

describe("assistant form schemas", () => {
  it("trims and requires title and body; strict (no extra fields)", () => {
    expect(knowledgeFieldsSchema.parse({ title: "  Timings ", body: " 8 to 2 " })).toEqual({ title: "Timings", body: "8 to 2" });
    expect(knowledgeFieldsSchema.safeParse({ title: " ", body: "x" }).success).toBe(false);
    expect(knowledgeFieldsSchema.safeParse({ title: "t", body: "x", status: "PUBLISHED" }).success).toBe(false);
    expect(updateKnowledgeSchema.parse({ id: "k1", version: "3", title: "t", body: "b" }).version).toBe(3);
  });

  it("isActive accepts real booleans and exactly 'true' / 'false' — never turns 'false' into true", () => {
    expect(knowledgeActiveSchema.parse({ id: "k", version: 1, isActive: "false" }).isActive).toBe(false);
    expect(knowledgeActiveSchema.parse({ id: "k", version: 1, isActive: "true" }).isActive).toBe(true);
    expect(knowledgeActiveSchema.parse({ id: "k", version: 1, isActive: false }).isActive).toBe(false);
    expect(knowledgeActiveSchema.safeParse({ id: "k", version: 1, isActive: "off" }).success).toBe(false);
  });

  it("FAQ keywords: comma separated, lower case, de-duplicated, capped", () => {
    expect(faqFieldsSchema.parse({ question: "Q?", answer: "A", keywords: " Bus, bus ,TRANSPORT,, " }).keywords).toEqual(["bus", "transport"]);
    expect(faqFieldsSchema.safeParse({ question: "Q?", answer: "A", keywords: Array.from({ length: 31 }, (_, i) => `k${i}`).join(",") }).success).toBe(false);
    expect(faqFieldsSchema.parse({ question: "Q?", answer: "A" }).keywords).toEqual([]);
  });
});

describe("assistant settings (features.assistant)", () => {
  it("defaults to OFF with neutral texts that name no school facts", () => {
    const d = readAssistantSettings(null);
    expect(d.enabled).toBe(false);
    expect(d.fallbackText).toMatch(/school office/);
    expect(d.instructions).toBe("");
  });

  it("reads a valid block, ignores other feature keys, and falls back to defaults on an invalid block", () => {
    const ok = readAssistantSettings({ website: { mapEmbedUrl: null }, assistant: { enabled: true, fallbackText: "Call the office." } });
    expect(ok).toMatchObject({ enabled: true, fallbackText: "Call the office." });
    expect(readAssistantSettings({ assistant: { enabled: "yes" } }).enabled).toBe(false);
    expect(readAssistantSettings({ assistant: { enabled: true, extra: 1 } }).enabled).toBe(false); // strict
  });

  it("caps text lengths and requires non-empty fallback / personal texts", () => {
    expect(assistantSettingsSchema.safeParse({ fallbackText: "" }).success).toBe(false);
    expect(assistantSettingsSchema.safeParse({ instructions: "x".repeat(1501) }).success).toBe(false);
  });
});
