import { prisma } from "@/lib/db";
import { NotFoundError } from "@/lib/errors";
import { hasPermission, scopeFor, type AuthContext } from "@/lib/rbac/authorize";
import type { PermissionKey } from "@/lib/rbac/catalog";
import { MAX_PER_CALL } from "./notifications.service";

/**
 * Phase 7A-M3 — the staff inbox (PHASE_7_PLAN.md §2.5, ADR-055, O29). Same `Notification` table as the portal inbox,
 * kept apart by construction:
 * - links are ERP paths only (`/erp/…`, own rule); dedupe keys use staff-only prefixes (`vehdoc:`, `crewlic:`, …) that
 *   the portal's `notificationTarget` doesn't know (so they never render there), and portal keys have no staff
 *   permission here (so they never render in the ERP);
 * - recipients are re-checked on delivery: staff accounts only (no guardian / student link), active, not deleted;
 * - read-time re-check: a row is listed, counted or opened only while the user still holds the prefix's permission at
 *   ALL (a user who lost `transport.read` stops seeing transport alerts at the next request).
 * In-app only (no email / SMS). Bodies carry no sensitive data (no licence or document numbers).
 */
export type StaffNotificationType = "transport.document_expiry" | "transport.licence_expiry" | "library.overdue" | "inventory.low_stock" | "inventory.maintenance_due" | "schooldoc.expiry" | "event.duty" | "enquiry.new";

export interface StaffNotificationDraft {
  userId: string;
  type: StaffNotificationType;
  title: string;
  body: string;
  link: string;
  dedupeKey: string;
}

/** Staff key prefix → the permission (at ALL) needed to see the row. Later phases add schooldoc / assetmaint / duty / lowstock. */
export const STAFF_KEY_PERMISSION: Readonly<Record<string, PermissionKey>> = {
  vehdoc: "transport.read",
  crewlic: "transport.read",
  // Phase 7B-M5: the daily overdue summary — the desk permission (borrower-level data sits behind the link).
  liboverdue: "library.issue",
  // Phase 7D-M2 / M3: daily inventory summaries (counts only) for the store keeper.
  lowstock: "inventory.manage",
  assetmaint: "inventory.manage",
  // Phase 7E-M2: the daily school-documents expiry summary (counts only; confidential rows need manage to open).
  schooldoc: "schooldoc.manage",
  // Phase 8C-M3 (P8-O5): one row per new admission enquiry (`enquiry:<id>`), for the people who follow enquiries up.
  enquiry: "enquiry.manage",
};

/**
 * Phase 7E-M3: personal staff prefixes — no permission; a row is visible only while the account is linked to a staff
 * record named in the key (`duty:<employeeId>:…` = `ctx.employeeId`). Duty notices go to the duty holder's own account only.
 */
export const STAFF_PERSONAL_KEYS: ReadonlySet<string> = new Set(["duty"]);

/** A known staff key (permission-gated or personal) with something after the prefix. */
export function isStaffKey(dedupeKey: string | null): boolean {
  if (!dedupeKey) return false;
  const prefix = dedupeKey.split(":")[0];
  return dedupeKey.length > prefix.length + 1 && (STAFF_PERSONAL_KEYS.has(prefix) || staffNotificationPermission(dedupeKey) !== null);
}

const STAFF_LINK = /^\/erp\/[A-Za-z0-9/_-]{1,200}(#[a-z-]{1,30})?$/;
const BATCH = 500;
const SCAN = 200;
const SHOWN = 50;
const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

export const isStaffLink = (link: string | null): link is string => link !== null && STAFF_LINK.test(link);

/** The permission a stored staff notification needs, from its dedupe key; null = not a staff notification. */
export function staffNotificationPermission(dedupeKey: string | null): PermissionKey | null {
  if (!dedupeKey) return null;
  const prefix = dedupeKey.split(":")[0];
  return Object.hasOwn(STAFF_KEY_PERMISSION, prefix) && dedupeKey.length > prefix.length + 1 ? STAFF_KEY_PERMISSION[prefix] : null;
}

/**
 * Inserts staff drafts (deduplicated by (user, key), batched, capped). Drops drafts with a non-ERP link, a non-staff
 * key, or a recipient that isn't an active staff account. Returns how many rows were new. Call AFTER commit.
 */
export async function deliverStaff(drafts: readonly StaffNotificationDraft[]): Promise<number> {
  const candidates = drafts.filter((d) => d.userId && isStaffLink(d.link) && isStaffKey(d.dedupeKey)).slice(0, MAX_PER_CALL);
  if (candidates.length === 0) return 0;
  const ids = [...new Set(candidates.map((d) => d.userId))];
  const staff = new Set<string>();
  for (let i = 0; i < ids.length; i += BATCH) {
    const rows = await prisma.user.findMany({ where: { id: { in: ids.slice(i, i + BATCH) }, isActive: true, deletedAt: null, guardianId: null, studentId: null }, select: { id: true } });
    for (const r of rows) staff.add(r.id);
  }
  const rows = candidates
    .filter((d) => staff.has(d.userId))
    .map((d) => ({ userId: d.userId, type: d.type, title: cut(d.title, 120), body: cut(d.body, 300), link: d.link, channel: "IN_APP" as const, dedupeKey: cut(d.dedupeKey, 120) }));
  let created = 0;
  for (let i = 0; i < rows.length; i += BATCH) created += (await prisma.notification.createMany({ data: rows.slice(i, i + BATCH), skipDuplicates: true })).count;
  return created;
}

// ───────────────────────────── durable stage markers (KI-115) ─────────────────────────────

/**
 * Which of these alert keys were already sent at some point — kept beyond the 90-day notification retention, so a
 * stage is never alerted twice. Bounded by the caller's key list (`in` on the unique key).
 */
export async function sentStaffAlertKeys(keys: readonly string[]): Promise<Set<string>> {
  const sent = new Set<string>();
  for (let i = 0; i < keys.length; i += BATCH) {
    const rows = await prisma.staffAlertMarker.findMany({ where: { alertKey: { in: keys.slice(i, i + BATCH) } }, select: { alertKey: true } });
    for (const r of rows) sent.add(r.alertKey);
  }
  return sent;
}

/**
 * Records keys as sent — call only AFTER their delivery. Idempotent (unique key, skipDuplicates): two concurrent runs
 * both record without error. Delivery itself can't duplicate meanwhile: the notification rows' (user, key) index
 * holds for 90 days, far longer than the gap between delivering and recording.
 */
export async function markStaffAlertsSent(keys: readonly string[]): Promise<void> {
  const valid = keys.filter((k) => isStaffKey(k) && k.length <= 120);
  for (let i = 0; i < valid.length; i += BATCH) await prisma.staffAlertMarker.createMany({ data: valid.slice(i, i + BATCH).map((alertKey) => ({ alertKey })), skipDuplicates: true });
}

// ───────────────────────────── the staff user's own rows ─────────────────────────────

function gate(ctx: AuthContext): void {
  if (ctx.portal) throw new NotFoundError("Not found.");
}
/** Read-time visibility of one stored staff row for this account (permission prefixes at ALL; personal prefixes: own staff record). */
export const staffRowVisible = (ctx: AuthContext, dedupeKey: string | null): boolean => {
  // Personal rows (`duty:<employeeId>:…`): only while the account is linked to THAT staff record (review 7E L1).
  if (isStaffKey(dedupeKey) && STAFF_PERSONAL_KEYS.has(dedupeKey!.split(":")[0])) return !ctx.portal && !ctx.mustChangePassword && !!ctx.employeeId && dedupeKey!.split(":")[1] === ctx.employeeId;
  const p = staffNotificationPermission(dedupeKey);
  return p !== null && hasPermission(ctx, p) && scopeFor(ctx, p) === "ALL";
};

/** Newest first, at most 50 still-visible rows (scans the newest 200). */
export async function listStaffNotifications(ctx: AuthContext) {
  gate(ctx);
  const rows = await prisma.notification.findMany({
    where: { userId: ctx.userId, channel: "IN_APP" },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: SCAN,
    select: { id: true, dedupeKey: true, title: true, body: true, createdAt: true, readAt: true },
  });
  return rows
    .filter((r) => staffRowVisible(ctx, r.dedupeKey))
    .slice(0, SHOWN)
    .map((r) => ({ id: r.id, title: r.title, body: r.body, createdAt: r.createdAt, readAt: r.readAt }));
}

/** The bell's unread count — rendered on navigation only, never polled. */
export async function countStaffUnread(ctx: AuthContext): Promise<number> {
  if (ctx.portal) return 0;
  // Review 7A-M3 L3: no query when no staff row could be shown (no alert permission at ALL, or a pending password
  // change — hasPermission is false then). This runs on every ERP navigation.
  if (!(ctx.employeeId && !ctx.mustChangePassword) && !Object.values(STAFF_KEY_PERMISSION).some((p) => hasPermission(ctx, p) && scopeFor(ctx, p) === "ALL")) return 0;
  const rows = await prisma.notification.findMany({ where: { userId: ctx.userId, channel: "IN_APP", readAt: null }, orderBy: { createdAt: "desc" }, take: SCAN, select: { dedupeKey: true } });
  return rows.filter((r) => staffRowVisible(ctx, r.dedupeKey)).length;
}

/** Marks one visible notification read and returns its ERP path. Anything else (other user, portal row, lost permission) → NotFound. */
export async function openStaffNotification(ctx: AuthContext, id: string): Promise<string> {
  gate(ctx);
  const n = await prisma.notification.findFirst({ where: { id, userId: ctx.userId }, select: { id: true, dedupeKey: true, link: true, readAt: true } });
  if (!n || !staffRowVisible(ctx, n.dedupeKey)) throw new NotFoundError("Not found.");
  if (!n.readAt) await prisma.notification.updateMany({ where: { id: n.id, userId: ctx.userId, readAt: null }, data: { readAt: new Date() } });
  return isStaffLink(n.link) ? n.link : "/erp/inbox";
}

/** Marks every visible unread staff row of this user read. */
export async function markAllStaffNotificationsRead(ctx: AuthContext): Promise<number> {
  gate(ctx);
  const rows = await prisma.notification.findMany({ where: { userId: ctx.userId, channel: "IN_APP", readAt: null }, take: 1000, select: { id: true, dedupeKey: true } });
  const ids = rows.filter((r) => staffRowVisible(ctx, r.dedupeKey)).map((r) => r.id);
  if (ids.length === 0) return 0;
  return (await prisma.notification.updateMany({ where: { id: { in: ids }, userId: ctx.userId, readAt: null }, data: { readAt: new Date() } })).count;
}
