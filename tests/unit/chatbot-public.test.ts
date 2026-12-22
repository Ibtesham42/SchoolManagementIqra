import { describe, expect, it, vi } from "vitest";
import { readAssistantSettings } from "@/lib/ai/assistant-settings";
import { askAssistant, type AskDeps } from "@/chatbot/public";

// Phase 9-M2: the public assistant entry point. Synthetic data; every external piece injected.

const on = { ...readAssistantSettings(null), enabled: true, fallbackText: "Ask the office." };
const who = { ipHash: "a".repeat(32), visitorId: "v-1" };

function deps(over: Partial<AskDeps> = {}) {
  return {
    settings: vi.fn(async () => on),
    faqs: vi.fn(async () => [{ id: "f1", question: "What are the school timings?", answer: "8 to 2.", keywords: ["hours"] }]),
    retrieve: vi.fn(async () => []),
    provider: vi.fn(() => null),
    reserveAi: vi.fn(async () => true),
    log: vi.fn(async () => undefined),
    allow: vi.fn(() => true),
    now: vi.fn(() => 1000),
    ...over,
  } satisfies AskDeps;
}

describe("askAssistant", () => {
  it("is unavailable while switched off, before any limit, search or log", async () => {
    const d = deps({ settings: vi.fn(async () => readAssistantSettings(null)) });
    expect(await askAssistant("timings?", who, d)).toEqual({ status: "disabled" });
    expect(d.allow).not.toHaveBeenCalled();
    expect(d.faqs).not.toHaveBeenCalled();
    expect(d.log).not.toHaveBeenCalled();
  });

  it("refuses over the rate limit without searching or logging", async () => {
    const d = deps({ allow: vi.fn(() => false) });
    expect(await askAssistant("timings?", who, d)).toEqual({ status: "rate_limited" });
    expect(d.faqs).not.toHaveBeenCalled();
    expect(d.log).not.toHaveBeenCalled();
  });

  it("answers from the FAQ and logs the redacted question with its source", async () => {
    const d = deps();
    const out = await askAssistant("school timings and hours 9876543210", who, d);
    expect(out).toEqual({ status: "ok", kind: "FAQ", text: "8 to 2." });
    expect(d.log).toHaveBeenCalledWith({ visitorId: "v-1", ipHmac: who.ipHash, question: "school timings and hours [phone]", kind: "FAQ", sources: ["f1"], latencyMs: 0 });
  });

  it("falls back to the school's text when nothing is found; no AI cap is used", async () => {
    const d = deps();
    expect(await askAssistant("Is there a swimming pool?", who, d)).toEqual({ status: "ok", kind: "FALLBACK", text: "Ask the office." });
    expect(d.reserveAi).not.toHaveBeenCalled();
  });

  it("a failing cap check means no AI call (search answer kept), never an error", async () => {
    const complete = vi.fn(async () => ({ text: "x", citedIds: ["p1"] }));
    const d = deps({
      retrieve: vi.fn(async () => [{ id: "p1", title: "Transport", text: "Buses run on six routes.", rank: 0.5 }]),
      provider: vi.fn(() => ({ name: "mock", complete })),
      reserveAi: vi.fn(async () => {
        throw new Error("db down");
      }),
    });
    expect(await askAssistant("Which bus routes are there?", who, d)).toMatchObject({ status: "ok", kind: "RETRIEVAL" });
    expect(complete).not.toHaveBeenCalled();
  });

  it("a failed log never reaches the visitor; an invalid question is not logged", async () => {
    const d = deps({ log: vi.fn(async () => Promise.reject(new Error("insert failed"))) });
    expect((await askAssistant("timings?", who, d)).status).toBe("ok");
    const d2 = deps();
    expect(await askAssistant("   ", who, d2)).toMatchObject({ status: "ok", kind: "INVALID" });
    expect(d2.log).not.toHaveBeenCalled();
  });

  it("any unexpected failure becomes 'unavailable' (no internals to a public page)", async () => {
    const d = deps({ faqs: vi.fn(async () => Promise.reject(new Error("connection string leaked?"))) });
    expect(await askAssistant("timings?", who, d)).toEqual({ status: "unavailable" });
  });
});
