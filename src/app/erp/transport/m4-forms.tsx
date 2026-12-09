"use client";

import { useActionState, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { FormStatus, SelectField, SubmitButton, TextField } from "@/components/erp/form";
import { initialState, type ActionState } from "@/lib/action-state";
import {
  changeAllocationAction,
  createAllocationAction,
  createFareSlabAction,
  createRouteAction,
  createStopAction,
  endAllocationAction,
  updateFareSlabAction,
  updateRouteAction,
  updateStopAction,
} from "./actions-m4";

/**
 * Phase 7A-M4 client forms. Controlled fields keep typed text after a server error (React resets uncontrolled forms
 * after an action). Every value is re-validated on the server with the module's strict Zod schema.
 */
type Action = (prev: ActionState, fd: FormData) => Promise<ActionState>;

function useFields<T extends Record<string, string>>(defaults: T) {
  const [v, setV] = useState(defaults);
  const set = (k: keyof T) => (e: { target: { value: string } }) => setV((x) => ({ ...x, [k]: e.target.value }));
  return { v, set, setV };
}

function Hidden({ fields }: { fields: Record<string, string | number | undefined> }) {
  return (
    <>
      {Object.entries(fields).map(([k, val]) => (val === undefined ? null : <input key={k} type="hidden" name={k} value={String(val)} />))}
    </>
  );
}

/** A one-button form (toggles, reorder). `lists` posts repeated fields (e.g. stopIds in order). */
export function ActionButton({ action, fields, lists, label, variant = "outline", ariaLabel }: { action: Action; fields: Record<string, string | number>; lists?: Record<string, string[]>; label: ReactNode; variant?: "outline" | "ghost" | "default"; ariaLabel?: string }) {
  const [state, formAction] = useActionState(action, initialState);
  return (
    <form action={formAction} className="grid gap-1">
      <Hidden fields={fields} />
      {Object.entries(lists ?? {}).flatMap(([k, vals]) => vals.map((val, i) => <input key={`${k}-${i}`} type="hidden" name={k} value={val} />))}
      <Button type="submit" variant={variant} className="min-h-11 sm:pointer-fine:min-h-9" aria-label={ariaLabel}>
        {label}
      </Button>
      {!state.ok && state.message && (
        <p role="alert" className="text-sm text-destructive">
          {state.message}
        </p>
      )}
    </form>
  );
}

// ── fare slabs ──

export function FareSlabForm({ sessionId, slab }: { sessionId?: string; slab?: { id: string; version: number; name: string; amount: string; oneWayAmount: string | null } }) {
  const editing = Boolean(slab);
  const [state, action] = useActionState(editing ? updateFareSlabAction : createFareSlabAction, initialState);
  const { v, set } = useFields({ name: slab?.name ?? "", amount: slab?.amount ?? "", oneWayAmount: slab?.oneWayAmount ?? "" });
  const fe = state.fieldErrors ?? {};
  const p = slab ? `s-${slab.id}` : "s-new";
  return (
    <form action={action} className="grid gap-3">
      <Hidden fields={editing ? { id: slab!.id, version: slab!.version } : { academicSessionId: sessionId }} />
      <div className="grid gap-3 sm:grid-cols-3">
        <TextField id={`${p}-name`} label="Name" name="name" value={v.name} onChange={set("name")} maxLength={60} required hint="e.g. Zone A (up to 5 km)." error={fe.name} />
        <TextField id={`${p}-amt`} label="Amount per installment" name="amount" inputMode="decimal" value={v.amount} onChange={set("amount")} required hint="Both ways." error={fe.amount} />
        <TextField id={`${p}-one`} label="One-way amount (optional)" name="oneWayAmount" inputMode="decimal" value={v.oneWayAmount} onChange={set("oneWayAmount")} hint="Pick-up only or drop only. Empty = same amount." error={fe.oneWayAmount} />
      </div>
      <FormStatus state={state} />
      {editing ? (
        <div className="flex flex-wrap gap-2">
          <SubmitButton name="intent" value="preview" variant="outline">
            Preview the effect
          </SubmitButton>
          <SubmitButton name="intent" value="apply">
            Save and re-price
          </SubmitButton>
        </div>
      ) : (
        <SubmitButton className="w-full sm:w-fit">Add slab</SubmitButton>
      )}
      {editing && <p className="text-xs text-muted-foreground">A new amount re-prices transport charges that are not invoiced yet. Issued invoices and receipts never change.</p>}
    </form>
  );
}

// ── routes ──

export interface RouteOptions {
  vehicles: { id: string; label: string; registrationNo: string; seatingCapacity: number }[];
  drivers: { id: string; name: string }[];
  attendants: { id: string; name: string }[];
}

export function RouteForm({ sessionId, route, options }: { sessionId?: string; route?: { id: string; version: number; code: string; name: string; vehicleId: string | null; driverCrewId: string | null; attendantCrewId: string | null; seatCap: number | null }; options: RouteOptions }) {
  const editing = Boolean(route);
  const [state, action] = useActionState(editing ? updateRouteAction : createRouteAction, initialState);
  const { v, set } = useFields({
    code: route?.code ?? "",
    name: route?.name ?? "",
    vehicleId: route?.vehicleId ?? "",
    driverCrewId: route?.driverCrewId ?? "",
    attendantCrewId: route?.attendantCrewId ?? "",
    seatCap: route?.seatCap ? String(route.seatCap) : "",
  });
  const fe = state.fieldErrors ?? {};
  const none = (label: string) => [{ value: "", label }];
  return (
    <form action={action} className="grid gap-4">
      <Hidden fields={editing ? { id: route!.id, version: route!.version } : { academicSessionId: sessionId }} />
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField id="r-code" label="Route code" name="code" value={v.code} onChange={set("code")} maxLength={20} autoCapitalize="characters" required hint="Short and unique in the session, e.g. R1." error={fe.code} />
        <TextField id="r-name" label="Route name" name="name" value={v.name} onChange={set("name")} maxLength={80} required error={fe.name} />
        <SelectField id="r-veh" label="Vehicle" name="vehicleId" value={v.vehicleId} onChange={set("vehicleId")} options={[...none("No vehicle yet"), ...options.vehicles.map((x) => ({ value: x.id, label: `${x.label} (${x.registrationNo}, ${x.seatingCapacity} seats)` }))]} hint="Without a vehicle the route has no seats." error={fe.vehicleId} />
        <TextField id="r-cap" label="Seat limit (optional)" name="seatCap" type="number" inputMode="numeric" min={1} max={100} value={v.seatCap} onChange={set("seatCap")} hint="Lower than the vehicle's seats, never higher." error={fe.seatCap} />
        <SelectField id="r-drv" label="Driver" name="driverCrewId" value={v.driverCrewId} onChange={set("driverCrewId")} options={[...none("Not assigned"), ...options.drivers.map((x) => ({ value: x.id, label: x.name }))]} error={fe.driverCrewId} />
        <SelectField id="r-att" label="Conductor / attendant" name="attendantCrewId" value={v.attendantCrewId} onChange={set("attendantCrewId")} options={[...none("Not assigned"), ...options.attendants.map((x) => ({ value: x.id, label: x.name }))]} error={fe.attendantCrewId} />
      </div>
      <FormStatus state={state} />
      <SubmitButton className="w-full sm:w-fit">{editing ? "Save route" : "Add route"}</SubmitButton>
    </form>
  );
}

// ── stops ──

export function StopForm({ routeId, stop, slabs }: { routeId?: string; stop?: { id: string; version: number; name: string; pickupTime: string | null; dropTime: string | null; fareSlabId: string }; slabs: { id: string; name: string; amount: string }[] }) {
  const editing = Boolean(stop);
  const [state, action] = useActionState(editing ? updateStopAction : createStopAction, initialState);
  const { v, set } = useFields({ name: stop?.name ?? "", pickupTime: stop?.pickupTime ?? "", dropTime: stop?.dropTime ?? "", fareSlabId: stop?.fareSlabId ?? slabs[0]?.id ?? "" });
  const fe = state.fieldErrors ?? {};
  const p = stop ? `st-${stop.id}` : "st-new";
  return (
    <form action={action} className="grid gap-3">
      <Hidden fields={editing ? { id: stop!.id, version: stop!.version } : { routeId }} />
      <div className="grid gap-3 sm:grid-cols-2">
        <TextField id={`${p}-name`} label="Stop name" name="name" value={v.name} onChange={set("name")} maxLength={80} required error={fe.name} />
        <SelectField id={`${p}-slab`} label="Fare slab" name="fareSlabId" value={v.fareSlabId} onChange={set("fareSlabId")} options={slabs.map((s) => ({ value: s.id, label: `${s.name} (${s.amount})` }))} error={fe.fareSlabId} />
        <TextField id={`${p}-pick`} label="Pick-up time (optional)" name="pickupTime" type="time" value={v.pickupTime} onChange={set("pickupTime")} error={fe.pickupTime} />
        <TextField id={`${p}-drop`} label="Drop time (optional)" name="dropTime" type="time" value={v.dropTime} onChange={set("dropTime")} error={fe.dropTime} />
      </div>
      <FormStatus state={state} />
      <SubmitButton className="w-full sm:w-fit">{editing ? "Save stop" : "Add stop"}</SubmitButton>
      {editing && <p className="text-xs text-muted-foreground">Changing the fare slab re-prices un-invoiced transport charges of students at this stop.</p>}
    </form>
  );
}

// ── allocations ──

export interface RouteChoice {
  id: string;
  label: string;
  seatsLeft: { PICKUP: number; DROP: number };
  stops: { id: string; name: string }[];
}
const MODE_OPTIONS = [
  { value: "BOTH", label: "Pick-up and drop" },
  { value: "PICKUP", label: "Pick-up only" },
  { value: "DROP", label: "Drop only" },
];

function RouteStopMode({ routes, v, set, fe, p }: { routes: RouteChoice[]; v: { routeId: string; stopId: string; mode: string }; set: (k: "routeId" | "stopId" | "mode") => (e: { target: { value: string } }) => void; fe: Record<string, string>; p: string }) {
  const route = routes.find((r) => r.id === v.routeId);
  return (
    <>
      <SelectField
        id={`${p}-route`}
        label="Route"
        name="routeId"
        value={v.routeId}
        onChange={set("routeId")}
        options={[{ value: "", label: "Choose a route" }, ...routes.map((r) => ({ value: r.id, label: `${r.label} — seats left: pick-up ${r.seatsLeft.PICKUP}, drop ${r.seatsLeft.DROP}` }))]}
        required
        error={fe.routeId}
      />
      <SelectField id={`${p}-stop`} label="Stop" name="stopId" value={v.stopId} onChange={set("stopId")} options={[{ value: "", label: route ? "Choose a stop" : "Choose a route first" }, ...(route?.stops ?? []).map((s) => ({ value: s.id, label: s.name }))]} required error={fe.stopId} />
      <SelectField id={`${p}-mode`} label="Uses the bus for" name="mode" value={v.mode} onChange={set("mode")} options={MODE_OPTIONS} error={fe.mode} />
    </>
  );
}

export function AllocateForm({ studentId, sessionId, routes, today, q = "" }: { studentId: string; sessionId: string; routes: RouteChoice[]; today: string; q?: string }) {
  const [state, action] = useActionState(createAllocationAction, initialState);
  const { v, set, setV } = useFields({ routeId: "", stopId: "", mode: "BOTH", startOn: today });
  const setRoute = (k: "routeId" | "stopId" | "mode") => (e: { target: { value: string } }) => (k === "routeId" ? setV((x) => ({ ...x, routeId: e.target.value, stopId: "" })) : set(k)(e));
  const fe = state.fieldErrors ?? {};
  const p = `a-${studentId}`;
  return (
    <form action={action} className="grid gap-3">
      <Hidden fields={{ studentId, academicSessionId: sessionId, q }} />
      <div className="grid gap-3 sm:grid-cols-2">
        <RouteStopMode routes={routes} v={v} set={setRoute} fe={fe} p={p} />
        <TextField id={`${p}-start`} label="From" name="startOn" type="date" value={v.startOn} onChange={set("startOn")} required hint="Installments due from this date are charged." error={fe.startOn} />
      </div>
      <FormStatus state={state} />
      <SubmitButton className="w-full sm:w-fit">Allocate transport</SubmitButton>
    </form>
  );
}

export function ChangeAllocationForm({ allocation, routes, today }: { allocation: { id: string; version: number; routeId: string; stopId: string; mode: string }; routes: RouteChoice[]; today: string }) {
  const [state, action] = useActionState(changeAllocationAction, initialState);
  const { v, set, setV } = useFields({ routeId: allocation.routeId, stopId: allocation.stopId, mode: allocation.mode, changeOn: today });
  const setRoute = (k: "routeId" | "stopId" | "mode") => (e: { target: { value: string } }) => (k === "routeId" ? setV((x) => ({ ...x, routeId: e.target.value, stopId: "" })) : set(k)(e));
  const fe = state.fieldErrors ?? {};
  const p = `c-${allocation.id}`;
  return (
    <form action={action} className="grid gap-3">
      <Hidden fields={{ id: allocation.id, version: allocation.version }} />
      <div className="grid gap-3 sm:grid-cols-2">
        <RouteStopMode routes={routes} v={v} set={setRoute} fe={fe} p={p} />
        <TextField id={`${p}-on`} label="Change from" name="changeOn" type="date" value={v.changeOn} onChange={set("changeOn")} required hint="The current allocation ends the day before." error={fe.changeOn} />
      </div>
      <FormStatus state={state} />
      <SubmitButton className="w-full sm:w-fit">Change transport</SubmitButton>
    </form>
  );
}

export function EndAllocationForm({ allocation, today }: { allocation: { id: string; version: number }; today: string }) {
  const [state, action] = useActionState(endAllocationAction, initialState);
  const { v, set } = useFields({ endOn: today, reason: "" });
  const fe = state.fieldErrors ?? {};
  const p = `e-${allocation.id}`;
  return (
    <form action={action} className="grid gap-3">
      <Hidden fields={{ id: allocation.id, version: allocation.version }} />
      <div className="grid gap-3 sm:grid-cols-2">
        <TextField id={`${p}-end`} label="Last day" name="endOn" type="date" value={v.endOn} onChange={set("endOn")} required hint="Installments due after this day are no longer charged (if not invoiced yet)." error={fe.endOn} />
        <TextField id={`${p}-reason`} label="Reason" name="reason" value={v.reason} onChange={set("reason")} maxLength={200} required error={fe.reason} />
      </div>
      <FormStatus state={state} />
      <SubmitButton variant="outline" className="w-full sm:w-fit">
        End transport
      </SubmitButton>
    </form>
  );
}
