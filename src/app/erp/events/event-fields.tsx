import { SelectField, TextField } from "@/components/erp/form";
import { SCHOOL_EVENT_KIND_LABEL, SCHOOL_EVENT_KINDS } from "@/modules/events/events.schemas";

export interface EventDefaults {
  title?: string;
  kind?: string;
  startsOn?: string;
  endsOn?: string;
  startTime?: string | null;
  endTime?: string | null;
  venue?: string | null;
  details?: string | null;
  inChargeEmployeeId?: string | null;
}

/** The event form fields (shared by "new" and "edit"; server component markup inside the client ActionForm). */
export function EventFields({ p, staff, v = {} }: { p: string; staff: { id: string; label: string }[]; v?: EventDefaults }) {
  return (
    <>
      <TextField id={`${p}-title`} label="Title" name="title" required maxLength={120} defaultValue={v.title ?? ""} />
      <SelectField id={`${p}-kind`} label="Kind" name="kind" defaultValue={v.kind ?? "MEETING"} options={SCHOOL_EVENT_KINDS.map((k) => ({ value: k, label: SCHOOL_EVENT_KIND_LABEL[k] }))} />
      <TextField id={`${p}-from`} label="Starts on" name="startsOn" type="date" required defaultValue={v.startsOn ?? ""} />
      <TextField id={`${p}-to`} label="Ends on (empty = same day)" name="endsOn" type="date" defaultValue={v.endsOn && v.endsOn !== v.startsOn ? v.endsOn : ""} />
      <TextField id={`${p}-t1`} label="Start time (optional)" name="startTime" type="time" defaultValue={v.startTime ?? ""} />
      <TextField id={`${p}-t2`} label="End time (optional)" name="endTime" type="time" defaultValue={v.endTime ?? ""} />
      <TextField id={`${p}-venue`} label="Venue (optional)" name="venue" maxLength={120} defaultValue={v.venue ?? ""} />
      <SelectField id={`${p}-incharge`} label="In charge (optional)" name="inChargeEmployeeId" defaultValue={v.inChargeEmployeeId ?? ""} options={[{ value: "", label: "—" }, ...staff.map((s) => ({ value: s.id, label: s.label }))]} />
      <TextField id={`${p}-details`} label="Details (optional)" name="details" maxLength={2000} defaultValue={v.details ?? ""} />
    </>
  );
}
