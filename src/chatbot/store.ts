import { Prisma } from "@/generated/prisma/client";
import { assistantDataVersion } from "@/lib/ai/assistant-cache";
import { readAssistantSettings, type AssistantSettings } from "@/lib/ai/assistant-settings";
import { prisma } from "@/lib/db";
import { TtlCache } from "@/lib/ttl-cache";
import type { RankedPassage } from "./answer";
import type { Faq } from "./faq";

/**
 * Phase 9-M2 — the ONLY database reads of the public assistant (PHASE_9_PLAN §4). It reads exactly:
 *   - school_setting.features → the `assistant` block (settings, via the shared lib schema);
 *   - assistant_faq (active rows);
 *   - assistant_chunk joined to assistant_knowledge, filtered to status = PUBLISHED AND is_active INSIDE the SQL;
 * and writes only assistant_message (its own chat log: REDACTED question, IP as an HMAC, random visitor id).
 * Nothing else: no ERP table, no user, no CMS draft (tests/unit/chatbot-answer.test.ts reads this file and fails on any
 * other table). Public and unauthenticated, so everything is cached per instance (60 s, keyed on the data version that
 * the writers bump): FAQ answers never reach the database; a repeated search is served from memory.
 */
const TTL_MS = 60_000;
const settingsCache = new TtlCache<AssistantSettings>(TTL_MS, 4);
const faqCache = new TtlCache<Faq[]>(TTL_MS, 4);
const searchCache = new TtlCache<RankedPassage[]>(TTL_MS, 500);
const MAX_FAQS = 500;
const MAX_QUERY_WORDS = 12;

export async function loadAssistantSettings(now = Date.now()): Promise<AssistantSettings> {
  const key = String(assistantDataVersion());
  const hit = settingsCache.get(key, now);
  if (hit) return hit;
  const row = await prisma.schoolSetting.findUnique({ where: { id: "default" }, select: { features: true } });
  const s = readAssistantSettings(row?.features);
  settingsCache.set(key, s, now);
  return s;
}

export async function loadFaqs(now = Date.now()): Promise<Faq[]> {
  const key = String(assistantDataVersion());
  const hit = faqCache.get(key, now);
  if (hit) return hit;
  const rows = await prisma.assistantFaq.findMany({
    where: { isActive: true },
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
    take: MAX_FAQS,
    select: { id: true, question: true, answer: true, keywords: true },
  });
  faqCache.set(key, rows, now);
  return rows;
}

const STOP = new Set("a an and are as at be by can could do does for from has have how i if in is it its me my of on or our please should tell the their there this to us was we what when where which who why will with would you your".split(" "));

/**
 * The search words of a question as an OR query for to_tsquery: lower-case [a-z0-9] words only (so no tsquery
 * operator can be injected), stop words dropped, at most 12. Postgres applies its own English stemming. Empty → null.
 */
export function searchQuery(question: string): string | null {
  const words = [...new Set(question.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").split(/[^a-z0-9]+/).filter((w) => w.length > 1 && !STOP.has(w)))].slice(0, MAX_QUERY_WORDS);
  return words.length ? words.join(" | ") : null;
}

/** Published, active passages ranked by ts_rank_cd (normalised to 0 … 1). */
export async function retrievePassages(question: string, limit: number, now = Date.now()): Promise<RankedPassage[]> {
  const q = searchQuery(question);
  if (!q) return [];
  const take = Math.max(1, Math.min(limit, 10));
  const key = `${assistantDataVersion()}|${take}|${q}`;
  const hit = searchCache.get(key, now);
  if (hit) return hit;
  const rows = await prisma.$queryRaw<{ id: string; title: string; text: string; rank: number }[]>(Prisma.sql`
    SELECT c.id, k.title, c.text, ts_rank_cd(to_tsvector('english'::regconfig, c.text), query, 32)::float8 AS rank
    FROM assistant_chunk c
    JOIN assistant_knowledge k ON k.id = c.knowledge_id
    CROSS JOIN to_tsquery('english'::regconfig, ${q}) AS query
    WHERE k.status = 'PUBLISHED' AND k.is_active AND to_tsvector('english'::regconfig, c.text) @@ query
    ORDER BY rank DESC, c.id
    LIMIT ${take}`);
  const out = rows.map((r) => ({ id: r.id, title: r.title, text: r.text, rank: Number(r.rank) }));
  searchCache.set(key, out, now);
  return out;
}

export interface LoggedMessage {
  visitorId: string;
  ipHmac: string;
  /** Already redacted by the answer pipeline. */
  question: string;
  kind: "FAQ" | "RETRIEVAL" | "LLM" | "FALLBACK" | "REFUSED" | "INVALID";
  sources: string[];
  latencyMs: number;
}

/** One chat-log row. The caller ignores failures: a lost log line never turns into an error for the visitor. */
export async function logMessage(m: LoggedMessage): Promise<void> {
  await prisma.assistantMessage.create({
    data: { visitorId: m.visitorId.slice(0, 40), ipHmac: m.ipHmac, question: m.question.slice(0, 500), kind: m.kind, sources: m.sources.slice(0, 10), latencyMs: Math.max(0, Math.round(m.latencyMs)) },
    select: { id: true },
  });
}
