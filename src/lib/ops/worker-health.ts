/**
 * Worker liveness (critic P0-1). The worker writes a heartbeat into `settings` (key `ops.worker_heartbeat`, no migration)
 * every minute; the web process reads it in `/api/health` (503 when the worker is silent) and in its own watchdog loop, which
 * alerts the owners directly from the web process — never through the worker (a dead worker cannot report its own death).
 */
import { and, eq, isNull, sql } from "drizzle-orm";
import { db, schema } from "../db";

export const HEARTBEAT_KEY = "ops.worker_heartbeat";
export const HEARTBEAT_EVERY_MS = 60_000;
/** The worker counts as dead when silent longer than this (WORKER_STALE_MINUTES, default 5). */
export const staleAfterMs = () => Math.max(2, Number(process.env.WORKER_STALE_MINUTES) || 5) * 60_000;
/** A freshly started web process gives the worker this long to write its first heartbeat (deploys, restarts). */
export const START_GRACE_MS = 10 * 60_000;
const ALERT_ENTITY = { type: "ops", id: "worker" };

export type Heartbeat = { at: string; pid?: number; startedAt?: string; host?: string };
export type WorkerHealth = { status: "ok" | "starting" | "stale" | "missing"; lastAt: string | null; ageSec: number | null };

/** Health is enforced (503 + alerts) in production, where the container always runs the worker. WORKER_REQUIRED=0 turns it off. */
export const workerRequired = () => process.env.WORKER_REQUIRED === "1" || (process.env.NODE_ENV === "production" && process.env.WORKER_REQUIRED !== "0");

export async function writeHeartbeat(info: Omit<Heartbeat, "at"> = {}, now = new Date()): Promise<void> {
  const value = JSON.stringify({ ...info, at: now.toISOString() } satisfies Heartbeat);
  await db().execute(sql`insert into settings (key, business, value, updated_at) values (${HEARTBEAT_KEY}, null, ${value}::jsonb, ${now.toISOString()}::timestamptz)
    on conflict (key, coalesce(business, '')) do update set value = excluded.value, updated_at = excluded.updated_at`);
}

export async function readHeartbeat(): Promise<Heartbeat | null> {
  const s = schema.settings;
  const [row] = await db().select({ value: s.value }).from(s).where(and(eq(s.key, HEARTBEAT_KEY), isNull(s.business)));
  const v = row?.value as Heartbeat | undefined;
  return v && typeof v.at === "string" ? v : null;
}

/** Pure verdict: fresh → ok; silent but the web process itself is young → starting; otherwise stale / missing. */
export function judgeHeartbeat(hb: Heartbeat | null, now: Date, webUptimeMs: number): WorkerHealth {
  const lastAt = hb?.at ?? null;
  const age = lastAt ? now.getTime() - new Date(lastAt).getTime() : null;
  if (age != null && age <= staleAfterMs()) return { status: "ok", lastAt, ageSec: Math.round(age / 1000) };
  if (webUptimeMs < START_GRACE_MS) return { status: "starting", lastAt, ageSec: age == null ? null : Math.round(age / 1000) };
  return { status: lastAt ? "stale" : "missing", lastAt, ageSec: age == null ? null : Math.round(age / 1000) };
}

export async function workerHealth(now = new Date(), webUptimeMs = process.uptime() * 1000): Promise<WorkerHealth> {
  return judgeHeartbeat(await readHeartbeat(), now, webUptimeMs);
}

export const workerDown = (h: WorkerHealth) => h.status === "stale" || h.status === "missing";

/**
 * Web-side watchdog round: a silent worker → one `ops_alert` per outage to every active owner (critical: bypasses notify mode
 * and quiet hours, delivered right here, not by the worker's deferred flush). A worker that is back resolves the open alerts.
 */
export async function checkWorkerAndAlert(now = new Date(), webUptimeMs = process.uptime() * 1000): Promise<{ health: WorkerHealth; alerted: number; resolved: number }> {
  const health = await workerHealth(now, webUptimeMs);
  const n = schema.notifications;
  if (health.status === "ok") {
    const done = await db().update(n).set({ resolvedAt: now })
      .where(and(eq(n.kind, "ops_alert"), eq(n.entityType, ALERT_ENTITY.type), eq(n.entityId, ALERT_ENTITY.id), isNull(n.resolvedAt)))
      .returning({ id: n.id });
    return { health, alerted: 0, resolved: done.length };
  }
  if (!workerDown(health)) return { health, alerted: 0, resolved: 0 };
  const { ownerIds } = await import("../engine/consumers");
  const { notify } = await import("../notify");
  const { deliverTelegram } = await import("../notify/telegram");
  const { withTx } = await import("../mutate");
  const owners = await ownerIds();
  if (!owners.length) return { health, alerted: 0, resolved: 0 };
  const mins = health.ageSec == null ? null : Math.round(health.ageSec / 60);
  const ids = await withTx((tx) => notify(tx, {
    to: owners, kind: "ops_alert", entity: ALERT_ENTITY, actorId: "system",
    title: mins == null ? "Фоновый обработчик не запускался" : `Фоновый обработчик молчит ${mins} мин`,
    body: "Не работают: публикации по расписанию, синки, решения по таймеру, напоминания и тревоги. Откройте Railway → Deployments → Restart "
      + "(или Redeploy) и проверьте логи `[worker]`.",
    dedupeKey: `ops.worker_down:${health.lastAt ?? "never"}`,
  }));
  for (const id of ids) await deliverTelegram(id, now).catch(() => undefined);
  return { health, alerted: ids.length, resolved: 0 };
}

let watchdog: NodeJS.Timeout | null = null;
/** Started once by the web process (instrumentation.ts). Single-flight, never throws. */
export function startWorkerWatchdog(everyMs = 2 * 60_000): void {
  if (watchdog || !workerRequired()) return;
  let busy = false;
  watchdog = setInterval(() => {
    if (busy) return;
    busy = true;
    checkWorkerAndAlert()
      .then((r) => { if (r.alerted) console.error(`[watchdog] worker ${r.health.status}, last heartbeat ${r.health.lastAt ?? "never"}: owners alerted`); })
      // M4: «защита молчит» is checked here too — from the web process, independent of the worker
      .then(() => import("../ads/protect/health").then((m) => m.checkProtectAndAlert()))
      .then((r) => { if (r?.alerted) console.error(`[watchdog] protection ${r.health.status}: owners alerted`); })
      .catch((e) => console.error("[watchdog]", (e as Error).message))
      .finally(() => { busy = false; });
  }, everyMs);
  watchdog.unref();
}
