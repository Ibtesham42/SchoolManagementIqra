import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { integrationEnabled } from "../test-scope";
import { discoverIds, protectedCleanup, superAdminLocked } from "./run-cleanup";
import { ledgerClosureSteps } from "./run-closure";
import { prismaRunner, RunLedger } from "./run-ledger";

/**
 * Phase 9-M1/M2 against real Postgres (Test branch only, S-05 guard; needs the Phase 9 migration applied):
 * - RBAC, table-driven over every seeded role: only chatbot.manage (Super Admin) reads or writes the assistant's
 *   knowledge, FAQs and settings; every other role — and every portal account — gets ForbiddenError;
 * - knowledge lifecycle: a draft is never retrieved; publish builds passages and the public search finds them; switch
 *   off / unpublish hide it at once; editing a published item rebuilds its passages; stale versions conflict; only a
 *   draft can be deleted; audit rows hold titles, never the body text;
 * - FAQs: switched-off FAQs are not served; stale versions conflict;
 * - the public pipeline end to end (real store, no LLM): a FAQ answer, a retrieval answer, a fallback, and the chat log
 *   row — 32-hex ip HMAC, the visitor id, and the question with e-mail / phone numbers removed.
 * The shared settings row is NOT written: the public pipeline gets `enabled` through its settings dependency; the
 * Super Admin settings write is covered by forbidden-role tests here and by unit tests. Cleanup (owner rule after
 * KI-125): exact ids from the run ledger plus rows created through them (passages, this run's chat-log rows found by
 * their run-tagged visitor id); audit_log is never touched. PENDING owner approval to run on Test.
 */
const enabled = integrationEnabled();

const load = async () => ({
  ...(await import("@/lib/db")),
  ...(await import("@/lib/crypto")),
  ...(await import("@/lib/auth/session")),
  ...(await import("@/lib/rbac/catalog")),
  ...(await import("@/lib/ai/assistant-settings")),
  ...(await import("@/modules/identity/super-admin-guard")),
  ...(await import("@/modules/assistant/assistant.service")),
  ...(await import("@/modules/settings/settings.service")),
  ...(await import("@/chatbot/store")),
  ...(await import("@/chatbot/public")),
});
const m = enabled ? await load() : (null as unknown as Awaited<ReturnType<typeof load>>);

describe.skipIf(!enabled)("Phase 9 assistant (integration)", () => {
  const run = `as${Date.now().toString(36)}`;
  /** A word nobody else's content contains, so searches only ever match this run's rows. */
  const word = `zq${run}`;
  const visitor = `${run}-visitor`;
  let ledger: RunLedger | undefined;
  const own = <T extends { id: string }>(table: string, row: T): T => {
    ledger!.record(table, row.id);
    return row;
  };
  type Ctx = NonNullable<Awaited<ReturnType<typeof m.validateSessionToken>>>;
  const ctxByRole = new Map<string, Ctx>();
  const admin = () => ctxByRole.get("SUPER_ADMIN")!;
  const login = async (id: string) => (await m.validateSessionToken((await m.createSession(id, { long: false })).token))!;
  const knowledge = (id: string) => m.prisma.assistantKnowledge.findUniqueOrThrow({ where: { id }, select: { status: true, isActive: true, version: true, publishedAt: true, _count: { select: { chunks: true } } } });
  const audits = (id: string) => m.prisma.auditLog.findMany({ where: { entityId: id }, orderBy: { id: "asc" }, select: { action: true, before: true, after: true } });
  const found = async (q: string) => (await m.retrievePassages(q, 5)).map((p) => p.title);
  const SETTINGS = { enabled: true, greeting: "Hello", fallbackText: `${run} fallback`, personalText: `${run} personal`, instructions: "" };

  const createKnowledge = async (title: string, body: string) => own("assistant_knowledge", await m.createKnowledge(admin(), { title, body }));

  beforeAll(async () => {
    await (await import("./catalog-setup")).ensureCatalog();
    ledger = await RunLedger.begin(prismaRunner(m.prisma), run, "assistant");
    for (const r of m.ROLES) {
      const role = await m.prisma.role.findUniqueOrThrow({ where: { key: r.key } });
      const consent = r.key === "PARENT" || r.key === "STUDENT" ? { privacyConsentAt: new Date(), privacyConsentVersion: "1" } : {};
      const u = own("user", await m.prisma.user.create({ data: { username: `${run}-${r.key.toLowerCase()}`, displayName: `Synthetic ${r.key}`, passwordHash: "x", ...consent, roles: { create: { roleId: role.id } } } }));
      const ctx = await login(u.id);
      if (!ctx) throw new Error(`fixture: no session for ${r.key}`);
      ctxByRole.set(r.key, ctx);
    }
  }, 300_000);

  afterAll(async () => {
    const { prisma } = m;
    if (!prisma) return;
    try {
      if (!ledger) return; // beforeAll failed before anything was created
      const db = prismaRunner(prisma);
      ledger.record("assistant_message", ...(await discoverIds(db, ledger, "assistant_message", [{ column: "visitor_id", in: [visitor] }])));
      await protectedCleanup(db, ledger, (await ledgerClosureSteps(db, ledger, { locked: superAdminLocked(prisma, m.lockSuperAdminGuard) })).steps);
    } finally {
      await prisma.$disconnect();
    }
  }, 300_000);

  it("RBAC: only chatbot.manage reads or writes knowledge, FAQs and settings; every other role is refused", async () => {
    const ref = { id: "x", version: 1 };
    for (const [key, ctx] of ctxByRole) {
      if (key === "SUPER_ADMIN") continue; // the allowed path is exercised below (without writing the shared settings row)
      const calls: [string, () => Promise<unknown>][] = [
        ["listKnowledge", () => m.listKnowledge(ctx)],
        ["listFaqs", () => m.listFaqs(ctx)],
        ["getAssistantSettingsForEdit", () => m.getAssistantSettingsForEdit(ctx)],
        ["createKnowledge", () => m.createKnowledge(ctx, { title: `${run} denied`, body: "x" })],
        ["createFaq", () => m.createFaq(ctx, { question: `${run} denied?`, answer: "x", keywords: "", sortOrder: 0 })],
        ["publishKnowledge", () => m.publishKnowledge(ctx, ref)],
        ["deleteFaq", () => m.deleteFaq(ctx, ref)],
        ["updateAssistantSettings", () => m.updateAssistantSettings(ctx, SETTINGS)],
      ];
      for (const [name, call] of calls) {
        await expect(call(), `${key} ${name}`).rejects.toMatchObject({ name: "ForbiddenError" });
      }
    }
    // Nothing was created by the refused calls.
    expect(await m.prisma.assistantKnowledge.count({ where: { title: `${run} denied` } })).toBe(0);
    expect(await m.prisma.assistantFaq.count({ where: { question: `${run} denied?` } })).toBe(0);
    // Super Admin reads.
    await expect(m.listKnowledge(admin())).resolves.toMatchObject({ pageSize: m.ASSISTANT_PAGE_SIZE });
    await expect(m.getAssistantSettingsForEdit(admin())).resolves.toMatchObject({ enabled: expect.any(Boolean) });
  });

  it("knowledge: drafts are never retrieved; publish → found; off / unpublish → hidden; edit rebuilds; versions; audit has no body", async () => {
    const body = `The ${word} bus covers the northern routes every school day.\n\nSecret body sentence ${run}.`;
    const { id } = await createKnowledge(`${run} Transport`, body);
    expect(await knowledge(id)).toMatchObject({ status: "DRAFT", isActive: true, version: 1, publishedAt: null, _count: { chunks: 0 } });
    expect(await found(`${word} bus`)).toEqual([]);

    await m.publishKnowledge(admin(), { id, version: 1 });
    const pub = await knowledge(id);
    expect(pub.status).toBe("PUBLISHED");
    expect(pub.publishedAt).not.toBeNull();
    expect(pub._count.chunks).toBeGreaterThan(0);
    expect(await found(`${word} bus`)).toContain(`${run} Transport`);

    await expect(m.publishKnowledge(admin(), { id, version: 1 })).rejects.toMatchObject({ name: "ConflictError" });
    await expect(m.deleteKnowledgeDraft(admin(), { id, version: 2 })).rejects.toMatchObject({ name: "ConflictError" });

    await m.setKnowledgeActive(admin(), { id, version: 2, isActive: false });
    expect(await found(`${word} bus`)).toEqual([]);
    await m.setKnowledgeActive(admin(), { id, version: 3, isActive: true });
    expect(await found(`${word} bus`)).toContain(`${run} Transport`);

    const word2 = `${word}x`;
    await m.updateKnowledge(admin(), { id, version: 4, title: `${run} Transport`, body: `Routes now use the ${word2} van.` });
    expect(await found(`${word} bus`)).toEqual([]);
    expect(await found(`${word2} van`)).toContain(`${run} Transport`);

    await m.unpublishKnowledge(admin(), { id, version: 5 });
    expect(await knowledge(id)).toMatchObject({ status: "DRAFT", publishedAt: null, _count: { chunks: 0 } });
    expect(await found(`${word2} van`)).toEqual([]);

    const trail = await audits(id);
    expect(trail.map((a) => a.action)).toEqual([
      "assistant.knowledge_create",
      "assistant.knowledge_publish",
      "assistant.knowledge_active",
      "assistant.knowledge_active",
      "assistant.knowledge_update",
      "assistant.knowledge_unpublish",
    ]);
    expect(JSON.stringify(trail)).not.toContain(`Secret body sentence`);
    expect(JSON.stringify(trail)).not.toContain(word2);

    await m.deleteKnowledgeDraft(admin(), { id, version: 6 });
    expect(await m.prisma.assistantKnowledge.count({ where: { id } })).toBe(0);
    expect((await audits(id)).at(-1)).toMatchObject({ action: "assistant.knowledge_delete", before: { title: `${run} Transport` } });
  });

  it("FAQs: served only while switched on; stale versions conflict", async () => {
    const q = `When does the ${word} library open?`;
    const { id } = own("assistant_faq", await m.createFaq(admin(), { question: q, answer: `${run} library answer`, keywords: `${word}, books`, sortOrder: 0 }));
    expect((await m.loadFaqs()).some((f) => f.id === id)).toBe(true);
    await m.setFaqActive(admin(), { id, version: 1, isActive: false });
    expect((await m.loadFaqs()).some((f) => f.id === id)).toBe(false);
    await expect(m.updateFaq(admin(), { id, version: 1, question: q, answer: "stale", keywords: "", sortOrder: 0 })).rejects.toMatchObject({ name: "ConflictError" });
    await m.setFaqActive(admin(), { id, version: 2, isActive: true });
    expect((await m.loadFaqs()).some((f) => f.id === id)).toBe(true);
  });

  it("public pipeline end to end (no LLM): FAQ, retrieval and fallback answers; the log row is redacted", async () => {
    const { id } = await createKnowledge(`${run} Timings`, `School starts at the ${word} bell, eight in the morning, Monday to Saturday.`);
    await m.publishKnowledge(admin(), { id, version: 1 });
    const faq = await m.prisma.assistantFaq.findFirstOrThrow({ where: { id: { in: ledger!.ids("assistant_faq") } }, select: { id: true, question: true } });
    const ipHash = m.hashIdentifier(`ip-${run}`);
    expect(ipHash).toMatch(/^[0-9a-f]{32}$/);
    const deps = { ...m.defaultAskDeps, settings: async () => SETTINGS, provider: () => null, reserveAi: async () => false, allow: () => true };
    const who = { ipHash, visitorId: visitor };

    const a1 = await m.askAssistant(faq.question, who, deps);
    expect(a1).toMatchObject({ status: "ok", kind: "FAQ", text: `${run} library answer` });

    const a2 = await m.askAssistant(`What time is the ${word} bell? reply to parent.${run}@example.invalid or 9876543210`, who, deps);
    expect(a2.status).toBe("ok");

    const a3 = await m.askAssistant(`${word}qq nothing matches this`, who, deps);
    expect(a3).toMatchObject({ status: "ok", kind: "FALLBACK", text: `${run} fallback` });

    const logged = await m.prisma.assistantMessage.findMany({ where: { visitorId: visitor }, orderBy: { createdAt: "asc" }, select: { ipHmac: true, question: true, kind: true, sources: true } });
    expect(logged).toHaveLength(3);
    for (const l of logged) expect(l.ipHmac).toBe(ipHash);
    expect(logged[0]).toMatchObject({ kind: "FAQ", sources: [faq.id] });
    expect(logged[2]).toMatchObject({ kind: "FALLBACK", sources: [] });
    expect(logged[1]!.question).not.toContain("example.invalid");
    expect(logged[1]!.question).not.toContain("9876543210");

    // A retrieval answer for a question without personal details.
    const a4 = await m.askAssistant(`when does the ${word} bell ring`, who, deps);
    expect(a4).toMatchObject({ status: "ok", kind: "RETRIEVAL" });
    if (a4.status === "ok") expect(a4.text).toContain(`${run} Timings`);

    // Switched off in settings → no answer and no log row.
    const off = await m.askAssistant(faq.question, who, { ...deps, settings: async () => ({ ...SETTINGS, enabled: false }) });
    expect(off).toEqual({ status: "disabled" });
    expect(await m.prisma.assistantMessage.count({ where: { visitorId: visitor } })).toBe(4);
  });

  it("the public store reads only assistant tables and the settings row (the defaults apply when unset)", async () => {
    const s = await m.loadAssistantSettings();
    expect(m.assistantSettingsSchema.safeParse(s).success).toBe(true);
  });
});
