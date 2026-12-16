import { z } from "zod";

/** Phase 7E-M3 inputs (Zod .strict). Dates YYYY-MM-DD, times HH:MM (24 h); empty optional fields → null. */
export const SCHOOL_EVENT_KINDS = ["MEETING", "PTM", "CELEBRATION", "SPORTS", "TRIP", "EXAM_DUTY", "OTHER"] as const;
export const SCHOOL_EVENT_KIND_LABEL: Record<(typeof SCHOOL_EVENT_KINDS)[number], string> = {
  MEETING: "Staff meeting",
  PTM: "Parent-teacher meeting",
  CELEBRATION: "Celebration",
  SPORTS: "Sports",
  TRIP: "Trip",
  EXAM_DUTY: "Exam duty",
  OTHER: "Other",
};
export const EVENT_PATH_ID = /^[A-Za-z0-9_-]{1,64}$/;

const id = z.string().trim().min(1).max(64).regex(EVENT_PATH_ID);
const day = z.iso.date();
const opt = (n: number) => z.preprocess((v) => (typeof v === "string" && v.trim() === "" ? null : v), z.string().trim().max(n).nullable().default(null));
const time = z.preprocess((v) => (v === "" || v === undefined ? null : v), z.string().regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/, "Use HH:MM.").nullable());
const optId = z.preprocess((v) => (v === "" || v === undefined ? null : v), id.nullable());
const version = z.coerce.number().int().min(1);

const eventBody = {
  title: z.string().trim().min(2, "Enter a title.").max(120),
  kind: z.enum(SCHOOL_EVENT_KINDS),
  startsOn: day,
  endsOn: z.preprocess((v) => (v === "" ? undefined : v), day.optional()),
  startTime: time,
  endTime: time,
  venue: opt(120),
  details: opt(2000),
  inChargeEmployeeId: optId,
};

type EventShape = { startsOn: string; endsOn?: string; startTime: string | null; endTime: string | null };
const ordered = <T extends EventShape>(v: T, c: z.RefinementCtx) => {
  const ends = v.endsOn ?? v.startsOn;
  if (ends < v.startsOn) c.addIssue({ code: "custom", path: ["endsOn"], message: "It can't end before it starts." });
  if (ends === v.startsOn && v.startTime && v.endTime && v.endTime <= v.startTime) c.addIssue({ code: "custom", path: ["endTime"], message: "It must end after it starts." });
};
const withEnd = <T extends EventShape>(v: T) => ({ ...v, endsOn: v.endsOn ?? v.startsOn });

export const createEventSchema = z.object(eventBody).strict().superRefine(ordered).transform(withEnd);
export const updateEventSchema = z
  .object({ ...eventBody, id, version })
  .strict()
  .superRefine(ordered)
  .transform(withEnd);
export type EventFields = z.output<typeof createEventSchema>;

export const cancelEventSchema = z.object({ id, version, reason: z.string().trim().min(3, "Say why.").max(300) }).strict();
export const assignDutySchema = z.object({ eventId: id, employeeId: id, duty: z.string().trim().min(2, "Describe the duty.").max(120) }).strict();
export const removeDutySchema = z.object({ eventId: id, employeeId: id }).strict();
export const eventListSchema = z.object({ when: z.enum(["upcoming", "past"]).default("upcoming"), page: z.coerce.number().int().min(1).max(1000).default(1) }).strict();
