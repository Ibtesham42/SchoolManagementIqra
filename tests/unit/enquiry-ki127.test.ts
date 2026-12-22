import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetLocalLimiterForTests, RULES } from "@/lib/rate-limit";
import { formStamp, MIN_FILL_MS } from "@/modules/enquiries/enquiries.rules";
import { submitEnquiry, type SubmitDeps } from "@/modules/enquiries/enquiries.public";
import type { EnquiryFormState } from "@/app/(public)/admissions/actions";

/**
 * KI-127 (owner decision 2026-12-20, option C): a genuine enquiry sent before the minimum fill time is answered with
 * "please wait a moment", keeps the visitor's input and its original stamp, and stores nothing. The other bot rules are
 * unchanged (honeypot silent, forged / old stamps refused, the same rate limits). Offline; no database.
 */
vi.mock("@/lib/auth/context", () => ({ clientIpHash: async () => "iphash-ki127" }));
const ui: { state: EnquiryFormState } = { state: {} };
vi.mock("react", async (orig) => ({ ...(await orig<typeof import("react")>()), useActionState: () => [ui.state, () => undefined, false] }));

const T0 = Date.now();
const valid = { guardianName: "Asha Demo", phone: "+91 90000 00000", email: "", childName: "Ravi Demo", classSought: "Class 1", message: "" };
const deps = () => ({ now: () => T0 + 1_000, dbLimit: vi.fn(async () => true), store: vi.fn(async () => "enq1"), notify: vi.fn(async () => undefined) });

beforeEach(() => resetLocalLimiterForTests());

describe("KI-127: too fast → 'please wait', never a silent drop", () => {
  it("a genuine stamp younger than MIN_FILL_MS answers too_fast and reaches no database step", async () => {
    const d = deps();
    expect(await submitEnquiry({ ...valid, website: "", formStamp: formStamp(T0) }, "ip1", d as SubmitDeps)).toEqual({ status: "too_fast" });
    expect(d.dbLimit).not.toHaveBeenCalled();
    expect(d.store).not.toHaveBeenCalled();
    expect(d.notify).not.toHaveBeenCalled();
  });

  it("the same stamp sent again after the wait is stored once", async () => {
    const d = { ...deps(), now: () => T0 + MIN_FILL_MS };
    expect(await submitEnquiry({ ...valid, website: "", formStamp: formStamp(T0) }, "ip1", d as SubmitDeps)).toEqual({ status: "ok" });
    expect(d.store).toHaveBeenCalledTimes(1);
  });

  it("bot rules unchanged: honeypot still silent (also when fast), forged or malformed stamps still 'reload'", async () => {
    const d = deps();
    expect(await submitEnquiry({ ...valid, website: "x", formStamp: formStamp(T0) }, "ip1", d as SubmitDeps)).toEqual({ status: "ok" });
    const forged = `${T0}.${"0".repeat(32)}`;
    expect(await submitEnquiry({ ...valid, website: "", formStamp: forged }, "ip1", d as SubmitDeps)).toEqual({ status: "expired" });
    expect(await submitEnquiry({ ...valid, website: "", formStamp: "nope" }, "ip1", d as SubmitDeps)).toEqual({ status: "expired" });
    expect(d.store).not.toHaveBeenCalled();
  });

  it("repeated too-fast sends don't spend the visitor's per-IP allowance", async () => {
    const fast = deps();
    for (let i = 0; i < RULES.enquiryPerIpLocal.limit * 3; i++) await submitEnquiry({ ...valid, website: "", formStamp: formStamp(T0) }, "ip-retry", fast as SubmitDeps);
    const later = { ...deps(), now: () => T0 + MIN_FILL_MS };
    expect(await submitEnquiry({ ...valid, website: "", formStamp: formStamp(T0) }, "ip-retry", later as SubmitDeps)).toEqual({ status: "ok" });
  });
});

describe("KI-127: server action and form", () => {
  it("the action keeps the visitor's values and returns the original stamp only for too_fast", async () => {
    const { submitEnquiryAction } = await import("@/app/(public)/admissions/actions");
    const fd = (stamp: string) => {
      const f = new FormData();
      for (const [k, v] of Object.entries({ ...valid, website: "", formStamp: stamp })) f.set(k, v);
      return f;
    };
    const stamp = formStamp(Date.now());
    const fast = await submitEnquiryAction({}, fd(stamp));
    expect(fast.outcome).toEqual({ status: "too_fast" });
    expect(fast.stamp).toBe(stamp);
    expect(fast.values).toMatchObject({ guardianName: "Asha Demo", childName: "Ravi Demo", classSought: "Class 1" });
    expect(fast.values).not.toHaveProperty("formStamp");
    const forged = await submitEnquiryAction({}, fd("1.2"));
    expect(forged.outcome).toEqual({ status: "expired" });
    expect(forged.stamp).toBeUndefined();
  });

  it("the form shows the 'please wait' alert, the kept input and the original stamp", async () => {
    const { EnquiryForm } = await import("@/app/(public)/admissions/enquiry-form");
    ui.state = { outcome: { status: "too_fast" }, values: { guardianName: "Asha Demo", phone: "+91 90000 00000" }, at: 1, stamp: "1700000000000.kept" };
    const html = renderToStaticMarkup(createElement(EnquiryForm, { stamp: "1700000009999.fresh" }));
    expect(html).toMatch(/role="alert"[^>]*>Please wait a moment before submitting/);
    expect(html).not.toMatch(/Thank you/);
    expect(html).toContain('value="Asha Demo"');
    expect(html).toContain('name="formStamp" value="1700000000000.kept"');
    ui.state = {};
    expect(renderToStaticMarkup(createElement(EnquiryForm, { stamp: "1700000009999.fresh" }))).toContain('name="formStamp" value="1700000009999.fresh"');
  }, 30_000); // first import of the page module (React + the form tree) can exceed 5 s when every core runs a test file
});
