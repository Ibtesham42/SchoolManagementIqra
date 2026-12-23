import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { RENAME_RETRY_DELAYS_MS, renameWithRetry } from "../integration/run-ledger";

/** KI-129: the ledger rename retries only a Windows file-busy error, a bounded number of times, and never hides a failure. */
const fsError = (code: string) => Object.assign(new Error(`${code}: rename`), { code });

function harness(failures: unknown[], platform = "win32") {
  const calls: [string, string][] = [];
  const slept: number[] = [];
  const deps = {
    platform,
    sleep: (ms: number) => void slept.push(ms),
    rename: (from: string, to: string) => {
      calls.push([from, to]);
      if (failures.length) throw failures.shift();
    },
  };
  return { calls, slept, run: () => renameWithRetry("a.tmp", "a", deps) };
}

describe("run ledger rename (KI-129)", () => {
  it.each(["EPERM", "EACCES", "EBUSY"])("%s on Windows: succeeds on a later attempt, same paths", (code) => {
    const h = harness([fsError(code), fsError(code)]);
    h.run();
    expect(h.calls).toEqual([["a.tmp", "a"], ["a.tmp", "a"], ["a.tmp", "a"]]);
    expect(h.slept).toEqual(RENAME_RETRY_DELAYS_MS.slice(0, 2));
  });

  it("a file that stays busy: stops after the last attempt and throws the original error", () => {
    const errors = Array.from({ length: 50 }, () => fsError("EPERM"));
    const last = errors[RENAME_RETRY_DELAYS_MS.length];
    const h = harness([...errors]);
    let thrown: unknown;
    try {
      h.run();
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBe(last);
    expect(h.calls).toHaveLength(RENAME_RETRY_DELAYS_MS.length + 1);
    expect(h.slept).toEqual([...RENAME_RETRY_DELAYS_MS]);
  });

  it("the retry budget stays small", () => {
    expect(RENAME_RETRY_DELAYS_MS.length).toBeLessThanOrEqual(5);
    expect(RENAME_RETRY_DELAYS_MS.reduce((a, b) => a + b, 0)).toBeLessThan(1_000);
  });

  it.each([fsError("ENOENT"), fsError("ENOSPC"), fsError("EXDEV"), new Error("no code"), null])("another error (%s) is thrown at once", (error) => {
    const h = harness([error]);
    let thrown: unknown = "nothing";
    try {
      h.run();
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBe(error);
    expect(h.calls).toHaveLength(1);
    expect(h.slept).toEqual([]);
  });

  it("an unrelated error after a busy one is not retried", () => {
    const h = harness([fsError("EBUSY"), fsError("ENOENT")]);
    expect(h.run).toThrow("ENOENT");
    expect(h.calls).toHaveLength(2);
  });

  it("outside Windows EPERM is a real permission error: no retry", () => {
    const h = harness([fsError("EPERM")], "linux");
    expect(h.run).toThrow("EPERM");
    expect(h.calls).toHaveLength(1);
  });

  it("with the real file system: replaces the target; a missing source fails", () => {
    const dir = mkdtempSync(join(tmpdir(), "run-ledger-rename-"));
    try {
      const [from, to] = [join(dir, "l.json.tmp"), join(dir, "l.json")];
      writeFileSync(to, "old");
      writeFileSync(from, "new");
      renameWithRetry(from, to);
      expect(readFileSync(to, "utf8")).toBe("new");
      expect(existsSync(from)).toBe(false);
      expect(() => renameWithRetry(from, to)).toThrow(/ENOENT/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
