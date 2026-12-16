/**
 * Pure restore plan for the school settings phase7.spec switches (security review L1, 2026-12-16).
 *
 * The run records, for each setting it switches, the value before and the exact value it set. A restore puts a
 * setting back ONLY if it still holds the value the run set; a setting someone changed since is left alone (and
 * reported), so a stale snapshot from an interrupted run can never undo later, legitimate changes.
 */
export const P7_SETTING_KEYS = ["currentSession", "library", "tcRequiresClearance", "certBonafide", "certTransfer"] as const;
export type P7SettingKey = (typeof P7_SETTING_KEYS)[number];

export type SettingsRow = { currentAcademicSessionId: string | null; features: unknown; idFormats: unknown };
export type SwitchRecord = { had: boolean; before?: unknown; set: unknown };
export type P7Snapshot = { v: 2; keys: Record<P7SettingKey, SwitchRecord> };

type Obj = Record<string, unknown>;
const obj = (x: unknown): Obj => (x && typeof x === "object" && !Array.isArray(x) ? { ...(x as Obj) } : {});

/** Canonical JSON (sorted keys) so values read back from jsonb compare equal regardless of key order. */
export function canonical(x: unknown): string {
  if (x === undefined) return "undefined";
  if (x === null || typeof x !== "object") return JSON.stringify(x);
  if (Array.isArray(x)) return `[${x.map(canonical).join(",")}]`;
  return `{${Object.keys(x as Obj)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonical((x as Obj)[k])}`)
    .join(",")}}`;
}

/** The current value of one switched setting, or `undefined` when the key is absent. */
export function readSetting(row: SettingsRow, key: P7SettingKey): unknown {
  const f = obj(row.features);
  const ids = obj(row.idFormats);
  switch (key) {
    case "currentSession":
      return row.currentAcademicSessionId;
    case "library":
      return f.library;
    case "tcRequiresClearance":
      return obj(f.certificates).tcRequiresClearance;
    case "certBonafide":
      return ids.certBonafide;
    case "certTransfer":
      return ids.certTransfer;
  }
}

/** Snapshot of the switched settings: `before` read before the switch, `set` read back after it. */
export function snapshotOf(before: SettingsRow, after: SettingsRow): P7Snapshot {
  const keys = {} as Record<P7SettingKey, SwitchRecord>;
  for (const k of P7_SETTING_KEYS) {
    const b = readSetting(before, k);
    keys[k] = b === undefined ? { had: false, set: readSetting(after, k) } : { had: true, before: b, set: readSetting(after, k) };
  }
  return { v: 2, keys };
}

export function isSnapshot(x: unknown): x is P7Snapshot {
  const s = x as P7Snapshot | null;
  return !!s && s.v === 2 && !!s.keys && P7_SETTING_KEYS.every((k) => s.keys[k] && typeof s.keys[k].had === "boolean");
}

/** What a restore writes: the full new row values, plus which settings were put back and which were left alone. */
export function planRestore(snapshot: P7Snapshot, current: SettingsRow): { row: SettingsRow; restored: P7SettingKey[]; skipped: P7SettingKey[] } {
  const features = obj(current.features);
  const certificates = obj(features.certificates);
  const idFormats = obj(current.idFormats);
  let currentAcademicSessionId = current.currentAcademicSessionId;
  const restored: P7SettingKey[] = [];
  const skipped: P7SettingKey[] = [];
  const put = (target: Obj, field: string, r: SwitchRecord) => {
    if (r.had) target[field] = r.before;
    else delete target[field];
  };
  for (const k of P7_SETTING_KEYS) {
    const r = snapshot.keys[k];
    if (canonical(readSetting(current, k)) !== canonical(r.set)) {
      skipped.push(k);
      continue;
    }
    restored.push(k);
    if (k === "currentSession") currentAcademicSessionId = (r.before ?? null) as string | null;
    else if (k === "library") put(features, "library", r);
    else if (k === "tcRequiresClearance") put(certificates, "tcRequiresClearance", r);
    else put(idFormats, k, r);
  }
  if (Object.keys(certificates).length) features.certificates = certificates;
  else delete features.certificates; // the run added the block: leave no empty object behind
  return { row: { currentAcademicSessionId, features, idFormats }, restored, skipped };
}
