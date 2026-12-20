-- Phase 8 (8A-M2): public website CMS and admission enquiries (PHASE_8_PLAN.md §2.3, §5).
-- Generated offline by `prisma migrate diff --from-schema <previous schema> --to-schema prisma/schema.prisma --script`
-- (no database touched), then hand-edited: one transaction, lock_timeout, CHECKs.
-- Expand-only: four enums and eight new tables with their indexes, foreign keys and CHECKs. Existing tables: only NEW
-- foreign keys pointing TO "user" (SET NULL) and "stored_file" (RESTRICT). No existing column changes, no backfill, no
-- trigger, no function. Data impact: none (all tables start empty; the public site shows today's placeholder content
-- until something is published).
--   cms_page / cms_section — pages with ordered DRAFT sections; publishing copies a snapshot into cms_page.published
--     (the public site reads only that). Sections cascade with their page (drafts; pages are soft-deleted).
--   cms_post — public notices / news / events with a publish window; partial unique (kind, slug) among live rows.
--   cms_download, cms_gallery_album, cms_gallery_image — PUBLIC files only (one owner row per file: unique file ids).
--   cms_menu_item — header / footer links, self-referencing (CASCADE: removing a parent removes its children).
--   admission_enquiry — PERSONAL DATA from the public form (enquiry.read only); hard-deleted by the retention purge
--     12 months after closing (P8-O4).
-- Locks: each new foreign key takes SHARE ROW EXCLUSIVE on "user" and "stored_file" until COMMIT (writes there wait
-- briefly; the new tables are empty, so validation is instant). lock_timeout 5 s: fails cleanly.
-- Review status: AWAITING OWNER SQL APPROVAL. Apply after the Phase 7 migrations; development first, then Test; never
-- Production without separate approval.
--
-- Rollback (comment only — development/Test; all tables are new):
--   DROP TABLE "cms_section", "cms_page", "cms_post", "cms_download", "cms_gallery_image", "cms_gallery_album",
--     "cms_menu_item", "admission_enquiry";
--   DROP TYPE "CmsStatus", "CmsPostKind", "CmsMenuLocation", "EnquiryStatus";
--   DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261216000000_phase8_cms';

-- All-or-nothing: any failure leaves the database exactly as it was.
BEGIN;
-- Fail after 5 s instead of waiting behind (and blocking everyone behind) another transaction's lock.
SET LOCAL lock_timeout = '5s';
-- CreateEnum
CREATE TYPE "CmsStatus" AS ENUM ('DRAFT', 'PUBLISHED', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "CmsPostKind" AS ENUM ('NOTICE', 'NEWS', 'EVENT');

-- CreateEnum
CREATE TYPE "CmsMenuLocation" AS ENUM ('HEADER', 'FOOTER');

-- CreateEnum
CREATE TYPE "EnquiryStatus" AS ENUM ('NEW', 'CONTACTED', 'CLOSED');

-- CreateTable
CREATE TABLE "cms_page" (
    "id" TEXT NOT NULL,
    "slug" VARCHAR(80) NOT NULL,
    "title" VARCHAR(150) NOT NULL,
    "description" VARCHAR(300),
    "is_system" BOOLEAN NOT NULL DEFAULT false,
    "published" JSONB,
    "published_at" TIMESTAMPTZ(3),
    "published_by_id" TEXT,
    "published_version" INTEGER NOT NULL DEFAULT 0,
    "created_by_id" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "deleted_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "cms_page_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cms_section" (
    "id" TEXT NOT NULL,
    "page_id" TEXT NOT NULL,
    "type" VARCHAR(40) NOT NULL,
    "sort_order" INTEGER NOT NULL,
    "is_visible" BOOLEAN NOT NULL DEFAULT true,
    "content" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "cms_section_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cms_post" (
    "id" TEXT NOT NULL,
    "kind" "CmsPostKind" NOT NULL,
    "slug" VARCHAR(120) NOT NULL,
    "title" VARCHAR(150) NOT NULL,
    "summary" VARCHAR(300),
    "body" VARCHAR(20000) NOT NULL DEFAULT '',
    "status" "CmsStatus" NOT NULL DEFAULT 'DRAFT',
    "publish_at" TIMESTAMPTZ(3),
    "expires_at" TIMESTAMPTZ(3),
    "event_starts_at" TIMESTAMPTZ(3),
    "event_ends_at" TIMESTAMPTZ(3),
    "event_location" VARCHAR(150),
    "cover_file_id" TEXT,
    "is_pinned" BOOLEAN NOT NULL DEFAULT false,
    "created_by_id" TEXT,
    "published_by_id" TEXT,
    "published_at" TIMESTAMPTZ(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "deleted_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "cms_post_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cms_download" (
    "id" TEXT NOT NULL,
    "title" VARCHAR(150) NOT NULL,
    "description" VARCHAR(300),
    "category" VARCHAR(60),
    "file_id" TEXT NOT NULL,
    "status" "CmsStatus" NOT NULL DEFAULT 'DRAFT',
    "publish_at" TIMESTAMPTZ(3),
    "expires_at" TIMESTAMPTZ(3),
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_by_id" TEXT,
    "published_by_id" TEXT,
    "published_at" TIMESTAMPTZ(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "deleted_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "cms_download_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cms_gallery_album" (
    "id" TEXT NOT NULL,
    "slug" VARCHAR(120) NOT NULL,
    "title" VARCHAR(150) NOT NULL,
    "description" VARCHAR(300),
    "occasion_on" DATE,
    "status" "CmsStatus" NOT NULL DEFAULT 'DRAFT',
    "publish_at" TIMESTAMPTZ(3),
    "created_by_id" TEXT,
    "published_by_id" TEXT,
    "published_at" TIMESTAMPTZ(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "deleted_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "cms_gallery_album_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cms_gallery_image" (
    "id" TEXT NOT NULL,
    "album_id" TEXT NOT NULL,
    "file_id" TEXT NOT NULL,
    "alt_text" VARCHAR(200) NOT NULL,
    "caption" VARCHAR(200),
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "cms_gallery_image_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cms_menu_item" (
    "id" TEXT NOT NULL,
    "location" "CmsMenuLocation" NOT NULL,
    "parent_id" TEXT,
    "label" VARCHAR(60) NOT NULL,
    "href" VARCHAR(500) NOT NULL,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "is_visible" BOOLEAN NOT NULL DEFAULT true,
    "open_in_new_tab" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "cms_menu_item_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "admission_enquiry" (
    "id" TEXT NOT NULL,
    "guardian_name" VARCHAR(100) NOT NULL,
    "phone" VARCHAR(20) NOT NULL,
    "email" VARCHAR(254),
    "child_name" VARCHAR(100) NOT NULL,
    "class_sought" VARCHAR(60) NOT NULL,
    "message" VARCHAR(1000),
    "status" "EnquiryStatus" NOT NULL DEFAULT 'NEW',
    "note" VARCHAR(1000),
    "handled_by_id" TEXT,
    "handled_at" TIMESTAMPTZ(3),
    "closed_at" TIMESTAMPTZ(3),
    "ip_hash" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "admission_enquiry_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "cms_page_slug_key" ON "cms_page"("slug");

-- CreateIndex
CREATE INDEX "cms_section_page_id_sort_order_idx" ON "cms_section"("page_id", "sort_order");

-- CreateIndex
CREATE UNIQUE INDEX "cms_post_cover_file_id_key" ON "cms_post"("cover_file_id");

-- CreateIndex
CREATE INDEX "cms_post_kind_status_publish_at_idx" ON "cms_post"("kind", "status", "publish_at");

-- CreateIndex
CREATE INDEX "cms_post_kind_event_starts_at_idx" ON "cms_post"("kind", "event_starts_at");

-- CreateIndex
CREATE UNIQUE INDEX "cms_post_live_slug_key" ON "cms_post"("kind", "slug") WHERE (deleted_at IS NULL);

-- CreateIndex
CREATE UNIQUE INDEX "cms_download_file_id_key" ON "cms_download"("file_id");

-- CreateIndex
CREATE INDEX "cms_download_status_sort_order_idx" ON "cms_download"("status", "sort_order");

-- CreateIndex
CREATE INDEX "cms_gallery_album_status_publish_at_idx" ON "cms_gallery_album"("status", "publish_at");

-- CreateIndex
CREATE UNIQUE INDEX "cms_gallery_album_live_slug_key" ON "cms_gallery_album"("slug") WHERE (deleted_at IS NULL);

-- CreateIndex
CREATE UNIQUE INDEX "cms_gallery_image_file_id_key" ON "cms_gallery_image"("file_id");

-- CreateIndex
CREATE INDEX "cms_gallery_image_album_id_sort_order_idx" ON "cms_gallery_image"("album_id", "sort_order");

-- CreateIndex
CREATE INDEX "cms_menu_item_location_parent_id_sort_order_idx" ON "cms_menu_item"("location", "parent_id", "sort_order");

-- CreateIndex
CREATE INDEX "admission_enquiry_status_created_at_idx" ON "admission_enquiry"("status", "created_at");

-- CreateIndex
CREATE INDEX "admission_enquiry_closed_at_idx" ON "admission_enquiry"("closed_at");

-- AddForeignKey
ALTER TABLE "cms_page" ADD CONSTRAINT "cms_page_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cms_page" ADD CONSTRAINT "cms_page_published_by_id_fkey" FOREIGN KEY ("published_by_id") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cms_section" ADD CONSTRAINT "cms_section_page_id_fkey" FOREIGN KEY ("page_id") REFERENCES "cms_page"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cms_post" ADD CONSTRAINT "cms_post_cover_file_id_fkey" FOREIGN KEY ("cover_file_id") REFERENCES "stored_file"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cms_post" ADD CONSTRAINT "cms_post_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cms_post" ADD CONSTRAINT "cms_post_published_by_id_fkey" FOREIGN KEY ("published_by_id") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cms_download" ADD CONSTRAINT "cms_download_file_id_fkey" FOREIGN KEY ("file_id") REFERENCES "stored_file"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cms_download" ADD CONSTRAINT "cms_download_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cms_download" ADD CONSTRAINT "cms_download_published_by_id_fkey" FOREIGN KEY ("published_by_id") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cms_gallery_album" ADD CONSTRAINT "cms_gallery_album_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cms_gallery_album" ADD CONSTRAINT "cms_gallery_album_published_by_id_fkey" FOREIGN KEY ("published_by_id") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cms_gallery_image" ADD CONSTRAINT "cms_gallery_image_album_id_fkey" FOREIGN KEY ("album_id") REFERENCES "cms_gallery_album"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cms_gallery_image" ADD CONSTRAINT "cms_gallery_image_file_id_fkey" FOREIGN KEY ("file_id") REFERENCES "stored_file"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cms_menu_item" ADD CONSTRAINT "cms_menu_item_parent_id_fkey" FOREIGN KEY ("parent_id") REFERENCES "cms_menu_item"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admission_enquiry" ADD CONSTRAINT "admission_enquiry_handled_by_id_fkey" FOREIGN KEY ("handled_by_id") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- CHECKs (not expressible in the Prisma schema).
ALTER TABLE "cms_page" ADD CONSTRAINT "cms_page_slug"
  CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND length(btrim(title)) > 0);
ALTER TABLE "cms_page" ADD CONSTRAINT "cms_page_published"
  CHECK ((published IS NULL) = (published_at IS NULL) AND (published IS NULL OR jsonb_typeof(published) = 'object')
    AND published_version >= 0 AND version >= 1);

ALTER TABLE "cms_section" ADD CONSTRAINT "cms_section_shape"
  CHECK (type ~ '^[a-z][a-z0-9_]{1,39}$' AND sort_order >= 0 AND jsonb_typeof(content) = 'object');

ALTER TABLE "cms_post" ADD CONSTRAINT "cms_post_text"
  CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND length(btrim(title)) > 0 AND version >= 1);
-- Published ⇒ the publish action happened and a start time is set (publish_at may be in the future = scheduled).
ALTER TABLE "cms_post" ADD CONSTRAINT "cms_post_published"
  CHECK (status <> 'PUBLISHED' OR (publish_at IS NOT NULL AND published_at IS NOT NULL));
ALTER TABLE "cms_post" ADD CONSTRAINT "cms_post_window"
  CHECK (expires_at IS NULL OR publish_at IS NULL OR expires_at > publish_at);
-- Event fields only on events; an event has a start; the end is not before the start.
ALTER TABLE "cms_post" ADD CONSTRAINT "cms_post_event"
  CHECK (CASE WHEN kind = 'EVENT' THEN event_starts_at IS NOT NULL AND (event_ends_at IS NULL OR event_ends_at >= event_starts_at)
              ELSE event_starts_at IS NULL AND event_ends_at IS NULL AND event_location IS NULL END);

ALTER TABLE "cms_download" ADD CONSTRAINT "cms_download_text"
  CHECK (length(btrim(title)) > 0 AND version >= 1);
ALTER TABLE "cms_download" ADD CONSTRAINT "cms_download_published"
  CHECK ((status <> 'PUBLISHED' OR (publish_at IS NOT NULL AND published_at IS NOT NULL))
    AND (expires_at IS NULL OR publish_at IS NULL OR expires_at > publish_at));

ALTER TABLE "cms_gallery_album" ADD CONSTRAINT "cms_gallery_album_text"
  CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND length(btrim(title)) > 0 AND version >= 1);
ALTER TABLE "cms_gallery_album" ADD CONSTRAINT "cms_gallery_album_published"
  CHECK (status <> 'PUBLISHED' OR (publish_at IS NOT NULL AND published_at IS NOT NULL));

ALTER TABLE "cms_gallery_image" ADD CONSTRAINT "cms_gallery_image_alt"
  CHECK (length(btrim(alt_text)) > 0 AND sort_order >= 0);

-- Internal path ("/", "/about") or https / mailto / tel; never javascript:, data:, protocol-relative "//host".
ALTER TABLE "cms_menu_item" ADD CONSTRAINT "cms_menu_item_href"
  CHECK ((href ~ '^/([^/\\].*)?$' OR href ~* '^(https://|mailto:|tel:)') AND length(btrim(label)) > 0
    AND sort_order >= 0 AND (parent_id IS NULL OR parent_id <> id));

ALTER TABLE "admission_enquiry" ADD CONSTRAINT "admission_enquiry_text"
  CHECK (length(btrim(guardian_name)) > 0 AND length(btrim(child_name)) > 0 AND length(btrim(phone)) > 0
    AND length(btrim(class_sought)) > 0 AND version >= 1);
ALTER TABLE "admission_enquiry" ADD CONSTRAINT "admission_enquiry_closed"
  CHECK ((status = 'CLOSED') = (closed_at IS NOT NULL));

COMMIT;
