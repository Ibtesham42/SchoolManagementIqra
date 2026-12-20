/**
 * Owner rule (2026-12-16, after KI-125): an integration test may delete only the synthetic rows ITS OWN run created.
 * Cleanup is by exact id only (no prefix or pattern deletes). Every step's ownership is proven for ALL steps before
 * anything is deleted; any doubt stops the cleanup with nothing deleted. A delete whose count differs from the plan
 * stops the remaining steps. audit_log is never touched (append-only, S-07). Rate-limit counters are left to expire.
 */
export interface CleanupStep {
  table: string;
  ids: readonly string[];
  /** How many of `ids` provably belong to this run (exist AND carry this run's marker / owner). */
  owned: (ids: string[]) => Promise<number>;
  remove: (ids: string[]) => Promise<{ count: number }>;
}

export class CleanupStopped extends Error {
  override name = "CleanupStopped";
}

export async function cleanupRun(run: string, steps: CleanupStep[]): Promise<Record<string, number>> {
  const plan = steps.map((s) => ({ ...s, ids: [...new Set(s.ids)] }));
  for (const s of plan) {
    if (!s.ids.length) continue;
    const n = await s.owned(s.ids);
    if (n !== s.ids.length) throw new CleanupStopped(`[cleanup ${run}] STOPPED before deleting anything: ${s.table}: ${s.ids.length - n} of ${s.ids.length} row(s) not provably from this run.`);
  }
  const removed: Record<string, number> = {};
  for (const s of plan) {
    removed[s.table] = 0;
    if (!s.ids.length) continue;
    const { count } = await s.remove(s.ids);
    removed[s.table] = count;
    if (count !== s.ids.length) throw new CleanupStopped(`[cleanup ${run}] STOPPED: ${s.table} removed ${count}, planned ${s.ids.length}; later steps not run. Removed so far: ${JSON.stringify(removed)}`);
  }
  process.stdout.write(`[cleanup ${run}] removed by exact id: ${JSON.stringify(removed)}\n`);
  return removed;
}

type Db = typeof import("@/lib/db").prisma;

/** Steps for this run's synthetic users: their sessions, role links, then the users (username marker `${run}-`). */
export async function userSteps(prisma: Db, run: string, userIds: readonly string[]): Promise<CleanupStep[]> {
  const uids = [...userIds];
  const sessions = (await prisma.session.findMany({ where: { userId: { in: uids } }, select: { id: true } })).map((s) => s.id);
  return [
    { table: "session", ids: sessions, owned: (ids) => prisma.session.count({ where: { id: { in: ids }, userId: { in: uids } } }), remove: (ids) => prisma.session.deleteMany({ where: { id: { in: ids } } }) },
    // One role link per synthetic user (created with the user); keyed by user id.
    { table: "user_role", ids: uids, owned: (ids) => prisma.userRole.count({ where: { userId: { in: ids }, user: { username: { startsWith: `${run}-` } } } }), remove: (ids) => prisma.userRole.deleteMany({ where: { userId: { in: ids } } }) },
    { table: "user", ids: uids, owned: (ids) => prisma.user.count({ where: { id: { in: ids }, username: { startsWith: `${run}-` } } }), remove: (ids) => prisma.user.deleteMany({ where: { id: { in: ids } } }) },
  ];
}
