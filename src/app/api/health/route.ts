import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { bootProblems } from "@/lib/boot-check";
import { workerDown, workerHealth, workerRequired } from "@/lib/ops/worker-health";

export const dynamic = "force-dynamic";

/**
 * Liveness for Railway and monitors. 503 when: the database does not answer, a fatal key problem (boot-check), or — where the
 * worker is required (production) — the worker heartbeat is older than WORKER_STALE_MINUTES (critic P0-1).
 * A young web process gets a grace period, so a deploy's healthcheck is not failed by the worker that is still starting.
 */
/** Montage jobs running in this web process (they live in memory): the auto-update waits while any runs. */
function busyJobs(): number {
  const g = globalThis as unknown as { __gpFromMaterials?: Map<string, { status: string }>; __gpClaudeJobs?: Map<string, { status: string }> };
  let n = 0;
  for (const m of [g.__gpFromMaterials, g.__gpClaudeJobs]) for (const j of m?.values() ?? []) if (j.status === "running") n++;
  return n;
}

export async function GET() {
  const boot = bootProblems();
  try {
    await db().execute(sql`select 1`);
  } catch {
    return Response.json({ ok: false, db: false }, { status: 503 });
  }
  const worker = await workerHealth().catch(() => null);
  // a week plan being built (worker, minutes of AI calls) also holds the auto-update: a restart killed it on 07.12
  const plans = await db().execute(sql`select count(*)::int as n from plan_runs where status in ('queued','running') and created_at > now() - interval '30 minutes'`).then((r) => Number((r as unknown as { n: number }[])[0]?.n ?? 0)).catch(() => 0);
  const required = workerRequired();
  const workerBad = required && (!worker || workerDown(worker));
  const fatal = boot.some((p) => p.level === "fatal");
  const ok = !fatal && !workerBad;
  return Response.json({
    ok, db: true, busy: busyJobs() + plans, ...(ok && boot.length ? { warning: true } : {}),
    worker: worker ? { status: worker.status, lastAt: worker.lastAt, ageSec: worker.ageSec, required } : { status: "unknown", required },
    ...(boot.length ? { boot: boot.map((p) => ({ level: p.level, code: p.code })) } : {}),
  }, { status: ok ? 200 : 503 });
}
