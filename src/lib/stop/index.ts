/**
 * «Стоп всё» (S3): одно действие ставит на паузу четыре контура:
 *   ai        — пауза ИИ (`ai_config.paused`)
 *   outbound  — пауза исходящих клиентам (`autopilot.pause`, до снятия)
 *   ads       — аварийный стоп рекламы (`ads.killswitch`; безопасное направление: паузы проходят)
 *   autopilot — уровни автопилота → 0 (прежние уровни сохраняются в состоянии стопа для журнала)
 * Поставить может владелец и менеджер; снять — только владелец с кодом 2FA (step-up). Всё пишется в журнал аудита.
 * Состояние: настройка `stop.state` (без миграции). Контракт `StopState` читает шапка (П2).
 */
import { sql } from "drizzle-orm";
import { db } from "../db";
import { clearSettingsCache } from "../settings";
import { mutate, userActor, withTx } from "../mutate";
import { HttpError, type Session } from "../auth";

export type StopContour = "ai" | "outbound" | "ads" | "autopilot";
export const STOP_CONTOURS: StopContour[] = ["ai", "outbound", "ads", "autopilot"];

export type StopState = {
  /** Стоп включён (ставил человек через «Стоп всё» или /stop). */
  active: boolean;
  /** ISO-время включения. */
  since: string | null;
  by: { id: string | null; name: string } | null;
  /** Откуда поставлен. */
  via: "panel" | "telegram" | null;
  reason: string | null;
  /** Реальное состояние каждого контура сейчас (читается из источников, не из памяти). */
  contours: Record<StopContour, boolean>;
  /** Уровни автопилота до стопа (ключ процесса → уровень), только для справки в журнале. */
  previousLevels: Record<string, number>;
};

const KEY = "stop.state";
type Stored = { active: boolean; since: string; by: { id: string | null; name: string }; via: "panel" | "telegram"; reason: string | null; previousLevels: Record<string, number> };

async function readStored(): Promise<Stored | null> {
  const rows = (await db().execute(sql`select value from settings where key = ${KEY} and coalesce(business, '') = '' limit 1`)) as unknown as { value: Stored | null }[];
  const v = rows[0]?.value;
  return v && typeof v === "object" && "since" in v ? v : null;
}
async function writeStored(v: Stored | null) {
  if (!v) await db().execute(sql`delete from settings where key = ${KEY} and coalesce(business, '') = ''`);
  else await db().execute(sql`
    insert into settings (key, business, value, updated_at) values (${KEY}, null, ${JSON.stringify(v)}::jsonb, now())
    on conflict (key, (coalesce(business, ''))) do update set value = excluded.value, updated_at = now()`);
  clearSettingsCache();
}

/** Реальное состояние контуров. */
async function liveContours(stored: Stored | null): Promise<Record<StopContour, boolean>> {
  const [{ getAiConfig }, { isOutboundPaused }, { getKillSwitch }, { listProcesses }] = await Promise.all([
    import("../ai/config"), import("../autopilot/pause"), import("../ads/actions/killswitch"), import("../autopilot/registry"),
  ]);
  const [cfg, outbound, ks, procs] = await Promise.all([getAiConfig(), isOutboundPaused(), getKillSwitch(), listProcesses()]);
  return {
    ai: cfg.paused === true,
    outbound,
    ads: Object.values(ks).some((e) => e?.on === true),
    autopilot: !!stored && procs.every((p) => p.level === 0),
  };
}

export async function getStopState(): Promise<StopState> {
  const st = await readStored();
  return {
    active: !!st?.active, since: st?.since ?? null, by: st?.by ?? null, via: st?.via ?? null, reason: st?.reason ?? null,
    contours: await liveContours(st), previousLevels: st?.previousLevels ?? {},
  };
}

export const canStop = (s: Pick<Session, "role">) => s.role === "owner" || s.role === "manager";

/**
 * Поставить стоп. Идемпотентно: повторный вызов добирает контуры, которые кто-то успел снять. Никаких кодов: безопасное направление.
 */
export async function stopAll(s: Pick<Session, "userId" | "role" | "name" | "businesses">, reason = "Стоп всё", via: "panel" | "telegram" = "panel", now = new Date()): Promise<StopState> {
  if (!canStop(s)) throw new HttpError(403, "Поставить стоп может владелец или менеджер.");
  const why = (reason.trim() || "Стоп всё").slice(0, 300);
  const actor = { id: s.userId, name: s.name };
  const prev = await readStored();

  const [{ updateAiConfig }, { setPause, getPause }, ads, { listProcesses, setProcessLevel }] = await Promise.all([
    import("../ai/config"), import("../autopilot/pause"), import("../ads/actions/killswitch"), import("../autopilot/registry"),
  ]);
  const errors: string[] = [];
  const step = async (name: string, fn: () => Promise<unknown>) => { try { await fn(); } catch (e) { errors.push(`${name}: ${(e as Error).message}`); } };

  await step("ai", () => updateAiConfig({ paused: true }, userActor(s.userId)));
  await step("outbound", async () => { if (!(await getPause(now))) await setPause({ until: null }, { id: s.userId, name: s.name }, now); });
  await step("ads", async () => {
    const ks = await ads.getKillSwitch();
    const scopes: ("polar" | "homestory" | "_unassigned")[] = s.role === "owner" ? ["polar", "homestory", "_unassigned"] : s.businesses.filter((b) => b === "polar" || b === "homestory");
    for (const sc of scopes) if (!ks[sc]?.on) await ads.setKillSwitch(s as never, sc, why, now);
  });
  const previousLevels: Record<string, number> = { ...(prev?.previousLevels ?? {}) };
  await step("autopilot", async () => {
    for (const p of await listProcesses(now)) {
      if (p.level > 0) { previousLevels[p.key] ??= p.level; await setProcessLevel(p.key, 0, { id: s.userId }); }
    }
  });

  const stored: Stored = prev?.active ? { ...prev, previousLevels } : { active: true, since: now.toISOString(), by: actor, via, reason: why, previousLevels };
  await writeStored(stored);
  await withTx((tx) => mutate(tx, {
    entityType: "stop", entityId: "all", actor: userActor(s.userId),
    changes: { active: [prev?.active ?? false, true], via: [null, via], reason: [null, why], ...(errors.length ? { errors: [null, errors.join("; ").slice(0, 500)] } : {}) },
  }));
  return getStopState();
}

/** Снять стоп: только владелец; вызывающий маршрут уже сделал `requireStepUp(s, { code, require2fa: true })`. Уровни автопилота остаются 0. */
export async function releaseStop(s: Pick<Session, "userId" | "role" | "name" | "businesses">, now = new Date()): Promise<StopState> {
  if (s.role !== "owner") throw new HttpError(403, "Снять стоп может только владелец.");
  const [{ updateAiConfig }, { clearPause }, ads] = await Promise.all([import("../ai/config"), import("../autopilot/pause"), import("../ads/actions/killswitch")]);
  const prev = await readStored();
  await updateAiConfig({ paused: false }, userActor(s.userId));
  await clearPause({ id: s.userId });
  const ks = await ads.getKillSwitch();
  for (const sc of Object.keys(ks) as ("polar" | "homestory" | "_unassigned")[]) if (ks[sc]?.on) await ads.releaseKillSwitch({ ...s, stepUpUntil: Date.now() + 60_000 } as never, sc, now);
  await writeStored(null);
  await withTx((tx) => mutate(tx, { entityType: "stop", entityId: "all", actor: userActor(s.userId), changes: { active: [prev?.active ?? true, false] } }));
  return getStopState();
}

/** Текст полосы «Всё остановлено с 14:02 (Глеб)». */
export function stopStripText(st: StopState, tz = "Europe/Riga"): string | null {
  if (!st.active || !st.since) return null;
  const t = new Intl.DateTimeFormat("ru-RU", { hour: "2-digit", minute: "2-digit", timeZone: tz }).format(new Date(st.since));
  return `Всё остановлено с ${t}${st.by ? ` (${st.by.name})` : ""}`;
}
