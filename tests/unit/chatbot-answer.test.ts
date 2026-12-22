import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { configuredProvider, getLLMProvider, type LLMProvider } from "@/lib/ai/provider";
import { answerQuestion, GUARDRAILS, MAX_QUESTION_CHARS, type AnswerDeps, type RankedPassage } from "@/chatbot/answer";
import { matchFaq, type Faq } from "@/chatbot/faq";
import { containsPersonalIdentifier, isPersonalQuestion, redactPersonal } from "@/chatbot/privacy";
import { searchQuery } from "@/chatbot/store";

// Phase 9 (PHASE_9_PLAN §2, §4): search-first public assistant core. Synthetic data only.

const faqs: Faq[] = [
  { id: "faq-timings", question: "What are the school timings?", answer: "The school is open 8:00 to 14:00, Monday to Saturday.", keywords: ["hours", "open", "closing time"] },
  { id: "faq-uniform", question: "Where can I buy the uniform?", answer: "Uniforms are sold at the school office.", keywords: ["dress", "uniform shop"] },
];
const passage = (id: string, rank: number, text = `Synthetic passage ${id} about admissions for class 1.`): RankedPassage => ({ id, title: `Title ${id}`, text, rank });
const settings = { fallbackText: "Please contact the school office.", personalText: "For your child's records, please sign in to the parent portal." };

function deps(over: Partial<AnswerDeps> = {}): AnswerDeps & { retrieve: ReturnType<typeof vi.fn>; reserveAi: ReturnType<typeof vi.fn> } {
  return {
    faqs,
    retrieve: vi.fn(async () => [passage("k1", 0.6), passage("k2", 0.3)]),
    provider: null,
    reserveAi: vi.fn(async () => true),
    settings,
    ...over,
  } as AnswerDeps & { retrieve: ReturnType<typeof vi.fn>; reserveAi: ReturnType<typeof vi.fn> };
}
function provider(result: { text: string; citedIds: string[] } | Error): LLMProvider & { complete: ReturnType<typeof vi.fn> } {
  return { name: "mock", complete: vi.fn(async () => { if (result instanceof Error) throw result; return result; }) };
}

describe("assistant answer pipeline (search first)", () => {
  it("an FAQ answers without retrieval or any provider call", async () => {
    const p = provider({ text: "x", citedIds: ["k1"] });
    const d = deps({ provider: p });
    const a = await answerQuestion("what are the school opening hours?", d);
    expect(a).toMatchObject({ kind: "FAQ", sources: ["faq-timings"] });
    expect(d.retrieve).not.toHaveBeenCalled();
    expect(p.complete).not.toHaveBeenCalled();
    expect(d.reserveAi).not.toHaveBeenCalled();
  });

  it("nothing relevant → the configured fallback, and the provider is never called", async () => {
    const p = provider({ text: "invented", citedIds: ["k1"] });
    const d = deps({ provider: p, retrieve: vi.fn(async () => [passage("weak", 0.05)]) });
    const a = await answerQuestion("Is there a swimming pool?", d);
    expect(a).toEqual({ kind: "FALLBACK", text: settings.fallbackText, sources: [], storedQuestion: "Is there a swimming pool?" });
    expect(p.complete).not.toHaveBeenCalled();
    expect(d.reserveAi).not.toHaveBeenCalled();
  });

  it("with no provider (the default), the best passage is the answer", async () => {
    const a = await answerQuestion("How do admissions for class 1 work?", deps());
    expect(a.kind).toBe("RETRIEVAL");
    expect(a.sources).toEqual(["k1"]);
    expect(a.text).toContain("Title k1");
  });

  it("personal questions get the portal redirect before any search or provider call", async () => {
    const p = provider({ text: "x", citedIds: ["k1"] });
    for (const q of ["What are my son's marks?", "Show the attendance of student roll no 12", "What is Ravi's salary?", "fees due for my daughter", "my child's report card"]) {
      const d = deps({ provider: p });
      const a = await answerQuestion(q, d);
      expect(a.kind, q).toBe("REFUSED");
      expect(a.text).toBe(settings.personalText);
      expect(d.retrieve).not.toHaveBeenCalled();
    }
    expect(p.complete).not.toHaveBeenCalled();
  });

  it("stores and searches only the redacted question", async () => {
    const d = deps();
    const a = await answerQuestion("Admission enquiry, call me on 9876543210 or mail parent@example.test", d);
    expect(a.storedQuestion).toBe("Admission enquiry, call me on [phone] or mail [email]");
    expect(d.retrieve).toHaveBeenCalledWith("Admission enquiry, call me on or mail", 6); // placeholders are not search words
  });

  it("refuses empty and over-long input without searching", async () => {
    const d = deps();
    expect((await answerQuestion("   ", d)).kind).toBe("INVALID");
    expect((await answerQuestion("a".repeat(MAX_QUESTION_CHARS + 1), d)).kind).toBe("INVALID");
    expect(d.retrieve).not.toHaveBeenCalled();
  });
});

describe("optional LLM step (off by default; capped; grounded)", () => {
  it("uses the provider only after the cap reservation, with guardrails and quoted passages", async () => {
    const p = provider({ text: "Admissions open in April.", citedIds: ["k1"] });
    const d = deps({ provider: p, settings: { ...settings, instructions: "Be friendly." } });
    const a = await answerQuestion("How do admissions for class 1 work?", d);
    expect(a).toMatchObject({ kind: "LLM", text: "Admissions open in April.", sources: ["k1"] });
    expect(d.reserveAi).toHaveBeenCalledTimes(1);
    const req = p.complete.mock.calls[0]![0];
    expect(req.system.startsWith(GUARDRAILS)).toBe(true);
    expect(req.system).toContain("Be friendly.");
    expect(req.context.map((c: { id: string }) => c.id)).toEqual(["k1", "k2"]);
  });

  it("cap reached → the search answer, no provider call", async () => {
    const p = provider({ text: "x", citedIds: ["k1"] });
    const a = await answerQuestion("How do admissions for class 1 work?", deps({ provider: p, reserveAi: vi.fn(async () => false) }));
    expect(a.kind).toBe("RETRIEVAL");
    expect(p.complete).not.toHaveBeenCalled();
  });

  it("an answer citing none of the given passages (or an unknown id) is replaced by the passage", async () => {
    for (const cited of [[], ["not-given"]]) {
      const a = await answerQuestion("How do admissions for class 1 work?", deps({ provider: provider({ text: "The fee is 5,000.", citedIds: cited }) }));
      expect(a.kind).toBe("RETRIEVAL");
      expect(a.text).not.toContain("5,000");
    }
  });

  it("a provider failure falls back to the search answer", async () => {
    const a = await answerQuestion("How do admissions for class 1 work?", deps({ provider: provider(new Error("timeout")) }));
    expect(a.kind).toBe("RETRIEVAL");
  });

  it("provider selection: none unless named AND capped above zero; unknown names mean none", () => {
    const mock = provider({ text: "x", citedIds: [] });
    expect(configuredProvider({})).toBe("none");
    expect(configuredProvider({ AI_PROVIDER: "gemini" })).toBe("none");
    expect(getLLMProvider({ AI_PROVIDER: "openai-compatible" }, { "openai-compatible": mock })).toBeNull(); // cap unset = 0
    expect(getLLMProvider({ AI_PROVIDER: "openai-compatible", AI_DAILY_REQUEST_LIMIT: "0" }, { "openai-compatible": mock })).toBeNull();
    expect(getLLMProvider({ AI_PROVIDER: "openai-compatible", AI_DAILY_REQUEST_LIMIT: "50" }, { "openai-compatible": mock })).toBe(mock);
    expect(getLLMProvider({ AI_PROVIDER: "anthropic", AI_DAILY_REQUEST_LIMIT: "50" })).toBeNull(); // no adapter built yet
  });
});

describe("privacy helpers", () => {
  it("redacts emails, Aadhaar-like and PAN numbers, and Indian mobile numbers", () => {
    expect(redactPersonal("mail a.b@example.test now")).toBe("mail [email] now");
    expect(redactPersonal("id 1234 5678 9012 and 123456789012")).toBe("id [id-number] and [id-number]");
    expect(redactPersonal("pan ABCDE1234F")).toBe("pan [id-number]");
    expect(redactPersonal("+91 98765 43210 / 09876543210 / 9876543210")).toBe("[phone] / [phone] / [phone]");
    expect(containsPersonalIdentifier("When does the term start?")).toBe(false);
  });

  it("general school questions are not treated as personal", () => {
    for (const q of [
      "What is the attendance policy?",
      "What are the fees for class 5?",
      "Demo Public School's fees for class 2",
      "School's address and phone number",
      "When are the exam results announced?",
      "How do I apply for admission?",
    ]) expect(isPersonalQuestion(q), q).toBe(false);
  });

  it("FAQ matching needs real overlap and prefers the closest question", () => {
    expect(matchFaq("uniform shop?", faqs)?.faq.id).toBe("faq-uniform");
    expect(matchFaq("Is there a bus to the zoo?", faqs)).toBeNull();
    expect(matchFaq("the of and", faqs)).toBeNull(); // only stop words
  });
});

describe("search query (to_tsquery input)", () => {
  it("only lower-case words joined by OR: no tsquery operator can get through", () => {
    expect(searchQuery("How do ADMISSIONS work?")).toBe("admissions | work");
    expect(searchQuery("bus & (route) | !fees <-> :*")).toBe("bus | route | fees");
    expect(searchQuery("the of and ?!")).toBeNull();
    expect(searchQuery(Array.from({ length: 20 }, (_, i) => `word${i}`).join(" "))!.split(" | ")).toHaveLength(12);
  });
});

describe("isolation (ADR-011)", () => {
  it("src/chatbot imports only lib/* and its own files; only store.ts touches the database", () => {
    const dir = join(__dirname, "..", "..", "src", "chatbot");
    const bad: string[] = [];
    for (const f of readdirSync(dir).filter((x) => /\.tsx?$/.test(x))) {
      const src = readFileSync(join(dir, f), "utf8");
      for (const m of src.matchAll(/from\s+["']([^"']+)["']/g)) {
        const spec = m[1]!;
        const allowed = spec.startsWith("./") || spec.startsWith("@/lib/") || (f === "store.ts" && spec === "@/generated/prisma/client");
        if (!allowed) bad.push(`${f}: ${spec}`);
      }
      if (f !== "store.ts" && /\bprisma\b|@\/lib\/db\b/.test(src)) bad.push(`${f}: database access outside store.ts`);
    }
    expect(bad).toEqual([]);
  });

  it("store.ts reads only the assistant tables and the settings row (never ERP data)", () => {
    const src = readFileSync(join(__dirname, "..", "..", "src", "chatbot", "store.ts"), "utf8");
    const models = [...new Set([...src.matchAll(/prisma\.(\$?\w+)\./g), ...src.matchAll(/prisma\.(\$queryRaw)/g)].map((m) => m[1]!))].sort();
    expect(models).toEqual(["$queryRaw", "assistantFaq", "assistantMessage", "schoolSetting"]);
    expect(src.match(/prisma\.assistantMessage\.(\w+)/g)).toEqual(["prisma.assistantMessage.create"]); // the chat log is append-only here
    const code = src.split(/\r?\n/).filter((l) => !l.trim().startsWith("*") && !l.trim().startsWith("//")).join("\n");
    // SQL keywords are upper case in the source; a function after JOIN (to_tsquery(...)) is not a table.
    const tables = [...new Set([...code.matchAll(/\b(?:FROM|JOIN)\s+"?([a-z_]+)\b"?(?!\s*\()/g)].map((m) => m[1]!))].sort();
    expect(tables).toEqual(["assistant_chunk", "assistant_knowledge"]);
    expect(code).toContain("k.status = 'PUBLISHED' AND k.is_active");
    expect(src).toContain("select: { features: true }");
    expect(src).not.toMatch(/queryRawUnsafe|executeRaw/);
  });
});
