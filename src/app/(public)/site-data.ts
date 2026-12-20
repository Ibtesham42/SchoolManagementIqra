import type { PublicSchoolProfile } from "@/modules/settings/settings.public";
import { SOCIAL_LABELS, type WebsiteSettings } from "@/modules/settings/settings.schemas";

/** Phase 8C-M1 — settings → plain props for the public components (which may not import modules). */
export function contactProfile(p: PublicSchoolProfile) {
  const a = p.address;
  const place = a ? [a.city, a.district, a.state].filter((x): x is string => !!x && x.trim() !== "").join(", ") : "";
  const addressLines = a ? [a.line1, a.line2, [place, a.pinCode].filter(Boolean).join(" ").trim(), a.country].filter((x): x is string => !!x && x.trim() !== "") : [];
  return { name: p.name, addressLines, phones: p.phones, email: p.email };
}

export const fileSrc = (fileId: string) => `/api/v1/files/${encodeURIComponent(fileId)}`;

export function socialLinks(s: WebsiteSettings) {
  return s.socialLinks.map((l) => ({ label: SOCIAL_LABELS[l.network], url: l.url }));
}

/** Where M2's public listings and detail pages live (one place, so section links and pages agree). */
export const POST_AREA = { NOTICE: "/notices", NEWS: "/news", EVENT: "/events" } as const;
export const POST_LABEL = { NOTICE: "Notices", NEWS: "News", EVENT: "Events" } as const;

/** Pure: published downloads grouped by category (in first-seen order; uncategorised last, as "Other"). */
export function groupDownloads<T extends { category: string | null }>(rows: readonly T[]): { category: string; rows: T[] }[] {
  const groups = new Map<string, T[]>();
  for (const r of rows) {
    const k = r.category?.trim() || "";
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  const named = [...groups].filter(([k]) => k !== "").map(([category, rows]) => ({ category, rows }));
  const other = groups.get("");
  return other ? [...named, { category: named.length > 0 ? "Other" : "", rows: other }] : named;
}
