import { afterAll, describe, expect, it, vi } from "vitest";
import { prismaRunner } from "../integration/run-ledger";

/**
 * KI-118 Stage 2 (2026-12-22): every fee suite's cleanup stopped with "needs a transaction-capable runner", because
 * `prismaRunner` asked `"$transaction" in prisma` and the app client (`@/lib/db`) is a lazy Proxy with only a `get`
 * trap — the `in` operator consults the Proxy's empty target. This test uses the REAL exported client. It is created
 * with a dummy, unreachable address and never connects: no query is sent, so no database is touched.
 */
const g = globalThis as unknown as { prisma?: unknown };
const cached = g.prisma;

afterAll(() => {
  vi.unstubAllEnvs();
  if (cached === undefined) delete g.prisma;
  else g.prisma = cached;
});

describe("prismaRunner over the real Proxy-wrapped app client", () => {
  it("finds the transaction method that the `in` operator cannot see", async () => {
    delete g.prisma; // build our own unconnected client, never reuse one from elsewhere in this worker
    vi.stubEnv("DATABASE_URL", "postgresql://unit:unit@127.0.0.1:9/none");
    const { prisma } = await import("@/lib/db");

    // The root cause, pinned: the Proxy has no `has` trap.
    expect("$transaction" in prisma).toBe(false);
    expect(typeof prisma.$transaction).toBe("function");

    const runner = prismaRunner(prisma);
    expect(runner.transaction).toBeTypeOf("function");
    expect(runner.rows).toBeTypeOf("function");
    expect(runner.exec).toBeTypeOf("function");
  });

  it("a client without `$transaction` still gets no transaction (fee cleanup then refuses, see integration-run-closure)", () => {
    const plain = { $queryRaw: async <T,>() => [] as T, $executeRaw: async () => 0 };
    expect(prismaRunner(plain).transaction).toBeUndefined();
  });
});
