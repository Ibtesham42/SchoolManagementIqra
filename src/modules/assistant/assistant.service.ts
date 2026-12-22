import { audit, type AuditActor } from "@/lib/audit";
import { bumpAssistantData } from "@/lib/ai/assistant-cache";
import { prisma, type Tx } from "@/lib/db";
import { isTransactionBusy } from "@/lib/db-errors";
import { ConflictError, ForbiddenError, NotFoundError, ServiceBusyError, ValidationError } from "@/lib/errors";
import { authorize, type AuthContext } from "@/lib/rbac/authorize";
import { chunkKnowledge, MAX_CHUNKS } from "./assistant.rules";
import {
  faqActiveSchema,
  faqFieldsSchema,
  knowledgeActiveSchema,
  knowledgeFieldsSchema,
  knowledgeRefSchema,
  updateFaqSchema,
  updateKnowledgeSchema,
  type FaqFieldsInput,
  type KnowledgeActiveInput,
  type KnowledgeFieldsInput,
  type KnowledgeRefInput,
  type UpdateKnowledgeInput,
} from "./assistant.schemas";

/**
 * Phase 9-M1 — the public assistant's knowledge and FAQs (PHASE_9_PLAN §2–§4). The ONLY place that writes the
 * assistant tables. Everything here is PUBLIC school information written by the school (owner decision P9-O1/O2):
 * no ERP data, no personal data. `chatbot.manage` (Super Admin by default) for every read and write; portal accounts
 * never. Every write locks its row, checks the version, increments it and is audited (titles / questions only, never
 * bodies or answers). Publishing rebuilds the search passages in the same transaction; the public caches are bumped
 * after commit.
 */
export const ASSISTANT_PAGE_SIZE = 25;
const NOT_FOUND = "Knowledge item not found.";
const FAQ_NOT_FOUND = "FAQ not found.";

const actorOf = (ctx: AuthContext): AuditActor => ({ userId: ctx.userId, label: ctx.username, ipHash: ctx.ipHash, requestId: ctx.requestId });

function need(ctx: AuthContext): void {
  if (ctx.portal) throw new ForbiddenError();
  authorize(ctx, "chatbot.manage");
}

async function write<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  try {
    const out = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT set_config('lock_timeout', '5s', true) AS lock_timeout`;
      return fn(tx);
    });
    bumpAssistantData();
    return out;
  } catch (e) {
    if (isTransactionBusy(e)) throw new ServiceBusyError();
    throw e;
  }
}

function assertVersion(actual: number, expected: number, what: string): void {
  if (actual !== expected) throw new ConflictError(`This ${what} was changed by someone else. Reload it and try again.`);
}

// ───────────────────────────── knowledge: reads ─────────────────────────────

export async function listKnowledge(ctx: AuthContext, input: { page?: number } = {}) {
  need(ctx);
  const page = Math.max(1, Math.min(input.page ?? 1, 1000));
  const [rows, total] = await Promise.all([
    prisma.assistantKnowledge.findMany({
      orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
      skip: (page - 1) * ASSISTANT_PAGE_SIZE,
      take: ASSISTANT_PAGE_SIZE,
      select: { id: true, title: true, source: true, status: true, isActive: true, version: true, publishedAt: true, updatedAt: true },
    }),
    prisma.assistantKnowledge.count(),
  ]);
  return { rows, total, page, pageSize: ASSISTANT_PAGE_SIZE };
}

export async function getKnowledge(ctx: AuthContext, id: string) {
  need(ctx);
  const k = await prisma.assistantKnowledge.findUnique({
    where: { id },
    select: { id: true, title: true, body: true, source: true, status: true, isActive: true, version: true, publishedAt: true, updatedAt: true, _count: { select: { chunks: true } } },
  });
  if (!k) throw new NotFoundError(NOT_FOUND);
  return k;
}

// ───────────────────────────── knowledge: writes ─────────────────────────────

/** A new item starts as a DRAFT: nothing is public until it is published. */
export async function createKnowledge(ctx: AuthContext, input: KnowledgeFieldsInput): Promise<{ id: string }> {
  need(ctx);
  const v = knowledgeFieldsSchema.parse(input);
  return write(async (tx) => {
    const row = await tx.assistantKnowledge.create({ data: { title: v.title, body: v.body }, select: { id: true } });
    await audit(tx, actorOf(ctx), { action: "assistant.knowledge_create", entityType: "AssistantKnowledge", entityId: row.id, after: { title: v.title, status: "DRAFT" } });
    return row;
  });
}

async function lockKnowledge(tx: Tx, id: string) {
  const locked = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM assistant_knowledge WHERE id = ${id} FOR UPDATE`;
  if (locked.length === 0) throw new NotFoundError(NOT_FOUND);
  return tx.assistantKnowledge.findUniqueOrThrow({ where: { id }, select: { id: true, title: true, body: true, status: true, isActive: true, version: true, source: true } });
}

function buildChunks(title: string, body: string): string[] {
  const chunks = chunkKnowledge(title, body);
  if (chunks.length > MAX_CHUNKS) throw new ValidationError(`This text is too long to search well. Split it into smaller items (at most ${MAX_CHUNKS} passages each).`);
  return chunks;
}

async function replaceChunks(tx: Tx, knowledgeId: string, chunks: string[]): Promise<void> {
  await tx.assistantChunk.deleteMany({ where: { knowledgeId } });
  if (chunks.length) await tx.assistantChunk.createMany({ data: chunks.map((text, ordinal) => ({ knowledgeId, ordinal, text })) });
}

/**
 * Edits the text. A PUBLISHED item stays published and its passages are rebuilt in the same transaction, so the public
 * answer changes with the edit (the editor publishes by saving; there is no separate review copy in v1).
 */
export async function updateKnowledge(ctx: AuthContext, input: UpdateKnowledgeInput): Promise<void> {
  need(ctx);
  const v = updateKnowledgeSchema.parse(input);
  await write(async (tx) => {
    const cur = await lockKnowledge(tx, v.id);
    assertVersion(cur.version, v.version, "item");
    if (cur.source !== "MANUAL") throw new ConflictError("This item comes from the website and changes with it.");
    if (cur.title === v.title && cur.body === v.body) return;
    const chunks = cur.status === "PUBLISHED" ? buildChunks(v.title, v.body) : null;
    await tx.assistantKnowledge.update({ where: { id: v.id }, data: { title: v.title, body: v.body, version: { increment: 1 } } });
    if (chunks) await replaceChunks(tx, v.id, chunks);
    await audit(tx, actorOf(ctx), { action: "assistant.knowledge_update", entityType: "AssistantKnowledge", entityId: v.id, before: { title: cur.title }, after: { title: v.title, bodyChanged: cur.body !== v.body } });
  });
}

export async function publishKnowledge(ctx: AuthContext, input: KnowledgeRefInput): Promise<void> {
  need(ctx);
  const v = knowledgeRefSchema.parse(input);
  await write(async (tx) => {
    const cur = await lockKnowledge(tx, v.id);
    assertVersion(cur.version, v.version, "item");
    if (cur.status === "PUBLISHED") return;
    const chunks = buildChunks(cur.title, cur.body);
    await tx.assistantKnowledge.update({ where: { id: v.id }, data: { status: "PUBLISHED", publishedAt: new Date(), version: { increment: 1 } } });
    await replaceChunks(tx, v.id, chunks);
    await audit(tx, actorOf(ctx), { action: "assistant.knowledge_publish", entityType: "AssistantKnowledge", entityId: v.id, before: { status: cur.status }, after: { status: "PUBLISHED", passages: chunks.length } });
  });
}

/** Back to DRAFT: the passages are removed, so the public assistant stops using it at once. */
export async function unpublishKnowledge(ctx: AuthContext, input: KnowledgeRefInput): Promise<void> {
  need(ctx);
  const v = knowledgeRefSchema.parse(input);
  await write(async (tx) => {
    const cur = await lockKnowledge(tx, v.id);
    assertVersion(cur.version, v.version, "item");
    if (cur.status === "DRAFT") return;
    await tx.assistantKnowledge.update({ where: { id: v.id }, data: { status: "DRAFT", publishedAt: null, version: { increment: 1 } } });
    await replaceChunks(tx, v.id, []);
    await audit(tx, actorOf(ctx), { action: "assistant.knowledge_unpublish", entityType: "AssistantKnowledge", entityId: v.id, before: { status: cur.status }, after: { status: "DRAFT" } });
  });
}

/** Switches an item off (or on) without losing it; inactive items are never retrieved (filter inside the SQL). */
export async function setKnowledgeActive(ctx: AuthContext, input: KnowledgeActiveInput): Promise<void> {
  need(ctx);
  const v = knowledgeActiveSchema.parse(input);
  await write(async (tx) => {
    const cur = await lockKnowledge(tx, v.id);
    assertVersion(cur.version, v.version, "item");
    if (cur.isActive === v.isActive) return;
    await tx.assistantKnowledge.update({ where: { id: v.id }, data: { isActive: v.isActive, version: { increment: 1 } } });
    await audit(tx, actorOf(ctx), { action: "assistant.knowledge_active", entityType: "AssistantKnowledge", entityId: v.id, before: { isActive: cur.isActive }, after: { isActive: v.isActive } });
  });
}

/** Deletes a DRAFT item (hard delete: drafts are ephemeral, rule 9). A published item must be unpublished first. */
export async function deleteKnowledgeDraft(ctx: AuthContext, input: KnowledgeRefInput): Promise<void> {
  need(ctx);
  const v = knowledgeRefSchema.parse(input);
  await write(async (tx) => {
    const cur = await lockKnowledge(tx, v.id);
    assertVersion(cur.version, v.version, "item");
    if (cur.status !== "DRAFT") throw new ConflictError("Unpublish this item before deleting it.");
    await tx.assistantKnowledge.delete({ where: { id: v.id } });
    await audit(tx, actorOf(ctx), { action: "assistant.knowledge_delete", entityType: "AssistantKnowledge", entityId: v.id, before: { title: cur.title } });
  });
}

// ───────────────────────────── FAQs ─────────────────────────────

export async function listFaqs(ctx: AuthContext) {
  need(ctx);
  // Bounded: the FAQ list is small by nature (the public matcher keeps it in memory); capped defensively.
  return prisma.assistantFaq.findMany({
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
    take: 500,
    select: { id: true, question: true, answer: true, keywords: true, isActive: true, sortOrder: true, version: true, updatedAt: true },
  });
}

export async function createFaq(ctx: AuthContext, input: FaqFieldsInput): Promise<{ id: string }> {
  need(ctx);
  const v = faqFieldsSchema.parse(input);
  return write(async (tx) => {
    const count = await tx.assistantFaq.count();
    if (count >= 500) throw new ConflictError("There are already 500 FAQs. Remove some before adding more.");
    const row = await tx.assistantFaq.create({ data: { question: v.question, answer: v.answer, keywords: v.keywords, sortOrder: v.sortOrder }, select: { id: true } });
    await audit(tx, actorOf(ctx), { action: "assistant.faq_create", entityType: "AssistantFaq", entityId: row.id, after: { question: v.question } });
    return row;
  });
}

async function lockFaq(tx: Tx, id: string) {
  const locked = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM assistant_faq WHERE id = ${id} FOR UPDATE`;
  if (locked.length === 0) throw new NotFoundError(FAQ_NOT_FOUND);
  return tx.assistantFaq.findUniqueOrThrow({ where: { id }, select: { question: true, answer: true, keywords: true, sortOrder: true, isActive: true, version: true } });
}

export async function updateFaq(ctx: AuthContext, input: FaqFieldsInput & { id: string; version: number | string }): Promise<void> {
  need(ctx);
  const v = updateFaqSchema.parse(input);
  await write(async (tx) => {
    const cur = await lockFaq(tx, v.id);
    assertVersion(cur.version, v.version, "FAQ");
    await tx.assistantFaq.update({ where: { id: v.id }, data: { question: v.question, answer: v.answer, keywords: v.keywords, sortOrder: v.sortOrder, version: { increment: 1 } } });
    await audit(tx, actorOf(ctx), { action: "assistant.faq_update", entityType: "AssistantFaq", entityId: v.id, before: { question: cur.question }, after: { question: v.question, answerChanged: cur.answer !== v.answer } });
  });
}

export async function setFaqActive(ctx: AuthContext, input: { id: string; version: number | string; isActive: boolean | string }): Promise<void> {
  need(ctx);
  const v = faqActiveSchema.parse(input);
  await write(async (tx) => {
    const cur = await lockFaq(tx, v.id);
    assertVersion(cur.version, v.version, "FAQ");
    if (cur.isActive === v.isActive) return;
    await tx.assistantFaq.update({ where: { id: v.id }, data: { isActive: v.isActive, version: { increment: 1 } } });
    await audit(tx, actorOf(ctx), { action: "assistant.faq_active", entityType: "AssistantFaq", entityId: v.id, before: { isActive: cur.isActive }, after: { isActive: v.isActive } });
  });
}

/** FAQs carry no history worth keeping beyond the audit entry: deleted outright. */
export async function deleteFaq(ctx: AuthContext, input: { id: string; version: number | string }): Promise<void> {
  need(ctx);
  const v = knowledgeRefSchema.parse(input);
  await write(async (tx) => {
    const cur = await lockFaq(tx, v.id);
    assertVersion(cur.version, v.version, "FAQ");
    await tx.assistantFaq.delete({ where: { id: v.id } });
    await audit(tx, actorOf(ctx), { action: "assistant.faq_delete", entityType: "AssistantFaq", entityId: v.id, before: { question: cur.question } });
  });
}
