-- Phase 9 (M1): public school-information assistant (PHASE_9_PLAN.md §3; owner decision 2026-12-22: PUBLIC information
-- only, search first, optional AI off by default, no private student / parent / staff / financial data).
-- Generated offline by `prisma migrate diff --from-schema <previous schema> --to-schema prisma/schema.prisma --script`
-- (no database touched), then hand-edited: one transaction, lock_timeout, CHECKs, a full-text GIN index.
-- Expand-only: three enums and four new tables. NO existing table is changed (assistant settings live in
-- school_setting.features.assistant, like features.website). No backfill, no trigger, no function. No foreign key from any assistant table to an ERP table (ADR-011);
-- the only foreign key is assistant_chunk → assistant_knowledge (CASCADE: passages go with their item).
--   assistant_knowledge — reviewed public text (MANUAL, or CMS with the CMS item id in source_ref). The public path reads
--     only status = PUBLISHED AND is_active.
--   assistant_chunk — search passages of published knowledge; GIN index on to_tsvector('english', text) (raw SQL:
--     Prisma can't declare expression indexes; db:check verifies it).
--   assistant_faq — questions and answers matched in memory from a cached list (no per-request database read).
--   assistant_message — one row per public question: REDACTED question, IP only as an HMAC, random visitor id, answer
--     kind and sources. Purged by the daily cleanup after the retention period (P9-O7, recommended 90 days).
-- Locks: only on the new, empty tables. lock_timeout 5 s: fails cleanly.
-- Review status: AWAITING OWNER SQL APPROVAL. Apply after 20261216000000_phase8_cms; development first, then Test;
-- never Production without separate approval.
--
-- Rollback (comment only — development/Test; all tables are new):
--   DROP TABLE "assistant_chunk", "assistant_knowledge", "assistant_faq", "assistant_message";
--   DROP TYPE "AssistantSource", "AssistantStatus", "AssistantAnswerKind";
--   DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261222000000_phase9_assistant';

-- All-or-nothing: any failure leaves the database exactly as it was.
BEGIN;
-- Fail after 5 s instead of waiting behind (and blocking everyone behind) another transaction's lock.
SET LOCAL lock_timeout = '5s';
-- CreateEnum
CREATE TYPE "AssistantSource" AS ENUM ('MANUAL', 'CMS');

-- CreateEnum
CREATE TYPE "AssistantStatus" AS ENUM ('DRAFT', 'PUBLISHED');

-- CreateEnum
CREATE TYPE "AssistantAnswerKind" AS ENUM ('FAQ', 'RETRIEVAL', 'LLM', 'FALLBACK', 'REFUSED', 'INVALID');

-- CreateTable
CREATE TABLE "assistant_knowledge" (
    "id" TEXT NOT NULL,
    "title" VARCHAR(200) NOT NULL,
    "source" "AssistantSource" NOT NULL DEFAULT 'MANUAL',
    "source_ref" VARCHAR(64),
    "body" TEXT NOT NULL,
    "status" "AssistantStatus" NOT NULL DEFAULT 'DRAFT',
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 1,
    "published_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "assistant_knowledge_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "assistant_chunk" (
    "id" TEXT NOT NULL,
    "knowledge_id" TEXT NOT NULL,
    "ordinal" INTEGER NOT NULL,
    "text" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "assistant_chunk_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "assistant_faq" (
    "id" TEXT NOT NULL,
    "question" VARCHAR(300) NOT NULL,
    "answer" TEXT NOT NULL,
    "keywords" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "assistant_faq_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "assistant_message" (
    "id" TEXT NOT NULL,
    "visitor_id" VARCHAR(40) NOT NULL,
    "ip_hmac" VARCHAR(64) NOT NULL,
    "question" VARCHAR(500) NOT NULL,
    "kind" "AssistantAnswerKind" NOT NULL,
    "sources" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "latency_ms" INTEGER NOT NULL,
    "feedback" INTEGER,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "assistant_message_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "assistant_knowledge_status_is_active_idx" ON "assistant_knowledge"("status", "is_active");

-- CreateIndex
CREATE UNIQUE INDEX "assistant_knowledge_source_source_ref_key" ON "assistant_knowledge"("source", "source_ref");

-- CreateIndex
CREATE UNIQUE INDEX "assistant_chunk_knowledge_id_ordinal_key" ON "assistant_chunk"("knowledge_id", "ordinal");

-- CreateIndex
CREATE INDEX "assistant_faq_is_active_sort_order_idx" ON "assistant_faq"("is_active", "sort_order");

-- CreateIndex
CREATE INDEX "assistant_message_created_at_idx" ON "assistant_message"("created_at");

-- CreateIndex
CREATE INDEX "assistant_message_kind_created_at_idx" ON "assistant_message"("kind", "created_at");

-- AddForeignKey
ALTER TABLE "assistant_chunk" ADD CONSTRAINT "assistant_chunk_knowledge_id_fkey" FOREIGN KEY ("knowledge_id") REFERENCES "assistant_knowledge"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- CHECKs (hand-written)
ALTER TABLE "assistant_knowledge"
  ADD CONSTRAINT "assistant_knowledge_title_nonblank" CHECK (length(btrim("title")) > 0),
  ADD CONSTRAINT "assistant_knowledge_body_nonblank" CHECK (length(btrim("body")) > 0),
  ADD CONSTRAINT "assistant_knowledge_body_size" CHECK (length("body") <= 50000),
  ADD CONSTRAINT "assistant_knowledge_version_positive" CHECK ("version" >= 1),
  ADD CONSTRAINT "assistant_knowledge_source_ref" CHECK (("source" = 'MANUAL' AND "source_ref" IS NULL) OR ("source" = 'CMS' AND "source_ref" IS NOT NULL)),
  ADD CONSTRAINT "assistant_knowledge_published_at" CHECK ("status" = 'DRAFT' OR "published_at" IS NOT NULL);
ALTER TABLE "assistant_chunk"
  ADD CONSTRAINT "assistant_chunk_ordinal_nonnegative" CHECK ("ordinal" >= 0),
  ADD CONSTRAINT "assistant_chunk_text_size" CHECK (length(btrim("text")) > 0 AND length("text") <= 4000);
ALTER TABLE "assistant_faq"
  ADD CONSTRAINT "assistant_faq_question_nonblank" CHECK (length(btrim("question")) > 0),
  ADD CONSTRAINT "assistant_faq_answer_size" CHECK (length(btrim("answer")) > 0 AND length("answer") <= 4000),
  ADD CONSTRAINT "assistant_faq_keywords_count" CHECK (cardinality("keywords") <= 30),
  ADD CONSTRAINT "assistant_faq_version_positive" CHECK ("version" >= 1);
ALTER TABLE "assistant_message"
  ADD CONSTRAINT "assistant_message_latency_nonnegative" CHECK ("latency_ms" >= 0),
  ADD CONSTRAINT "assistant_message_feedback_values" CHECK ("feedback" IS NULL OR "feedback" IN (-1, 1)),
  ADD CONSTRAINT "assistant_message_ip_hmac_hex" CHECK ("ip_hmac" ~ '^[0-9a-f]{32}$'),
  ADD CONSTRAINT "assistant_message_sources_count" CHECK (cardinality("sources") <= 10);

-- Full-text search over published passages (raw SQL; verified by db:check).
CREATE INDEX "assistant_chunk_fts_idx" ON "assistant_chunk" USING GIN (to_tsvector('english'::regconfig, "text"));

COMMIT;
