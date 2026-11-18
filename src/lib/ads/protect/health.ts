/**
 * «Защита молчит» (critic P0-1, `12` §2.6 «молчащая защита опаснее шумной», H.5 type 6): the sweep writes a heartbeat at the end of every
 * round; the WEB process (watchdog of M0-8, and the screen itself) turns a heartbeat older than 1 hour into a red line and a critical
 * message to the owners. Nothing here depends on the worker being alive: a dead worker cannot report its own silence.
 */
import { and, eq, isNull } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { loadFeatureFlags } from "@/lib/auth/flags";
import { readKv } from "./kv";
import { HEARTBEAT_KEY, type Heartbeat } from "./sweep";

export const SILENT_AFTER_MS = 60 * 60_000;
/** `stale` (M4 review): the sweep runs, but the hourly data of some campaigns stopped coming (token, cabinet, sync) — it is as blind as silent. */
export type ProtectHealth = { status: "off" | "ok" | "silent" | "never" | "failing" | "stale"; lastAt: string | null; ageMin: number | null; error: string | null };
const ENTITY = { type: "ops", id: "protect" };

/** Pure verdict. */
export function judgeProtect(on: boolean, hb: Heartbeat | null, now: Date): ProtectHealth {
  if (!on) return { status: "off", lastAt: hb?.at ?? null, ageMin: null, error: null };
  if (!hb) return { status: "never", lastAt: null, ageMin: null, error: null };
  const age = now.getTime() - new Date(hb.at).getTime();
  const ageMin = Math.round(age / 60_000);
  if (age > SILENT_AFTER_MS) return { status: "silent", lastAt: hb.at, ageMin, error: hb.error ?? null };
  if (!hb.ok) return { status: "failing", lastAt: hb.at, ageMin, error: hb.error ?? "ошибка проверки" };
  const stale = Object.entries(hb.businesses ?? {}).filter(([, v]) => (v?.stale ?? 0) > 0);
  if (stale.length) return { status: "stale", lastAt: hb.at, ageMin, error: `нет свежих почасовых данных: ${stale.map(([b, v]) => `${b === "polar" ? "Polar" : "HomeStory"} — ${v!.stale} камп.`).join(", ")}` };
  return { status: "ok", lastAt: hb.at, ageMin, error: null };
}

export async function protectHealth(now = new Date()): Promise<ProtectHealth> {
  const on = (await loadFeatureFlags())["ads.protection"] === true;
  return judgeProtect(on, await readKv<Heartbeat>(HEARTBEAT_KEY), now);
}

/** Web-side round (watchdog every 2 min): silent / failing → one critical message per outage to the owners; back to ok → resolved. */
export async function checkProtectAndAlert(now = new Date(), webUptimeMs = process.uptime() * 1000): Promise<{ health: ProtectHealth; alerted: number; resolved: number }> {
  const health = await protectHealth(now);
  const n = schema.notifications;
  if (health.status === "ok" || health.status === "off") {
    const done = await db().update(n).set({ resolvedAt: now }).where(and(eq(n.kind, "ops_alert"), eq(n.entityType, ENTITY.type), eq(n.entityId, ENTITY.id), isNull(n.resolvedAt))).returning({ id: n.id });
    return { health, alerted: 0, resolved: done.length };
  }
  if (health.status === "never" && webUptimeMs < SILENT_AFTER_MS) return { health, alerted: 0, resolved: 0 };
  const { ownerIds } = await import("@/lib/engine/consumers");
  const { notify } = await import("@/lib/notify");
  const { deliverTelegram } = await import("@/lib/notify/telegram");
  const { withTx } = await import("@/lib/mutate");
  const owners = await ownerIds();
  if (!owners.length) return { health, alerted: 0, resolved: 0 };
  const title = health.status === "never" ? "Защита бюджета ещё ни разу не проверяла кампании" : health.status === "failing" ? "Защита бюджета падает с ошибкой" : health.status === "stale" ? "Защита бюджета не получает данные кабинета" : `Защита бюджета молчит ${health.ageMin} мин`;
  const ids = await withTx((tx) => notify(tx, {
    to: owners, kind: "ops_alert", entity: ENTITY, actorId: "system", title,
    body: `Тревоги по скликиванию и автопаузы сейчас не работают${health.error ? ` (${health.error.slice(0, 120)})` : ""}. Проверьте фоновый обработчик (Railway → Restart) или нажмите «Запустить сейчас» в «Маркетинг → Защита». Пока защита молчит, держите дневные лимиты в самих кабинетах.`,
    dedupeKey: `ops.protect_silent:${health.lastAt ?? "never"}:${health.status}`,
  }));
  for (const id of ids) await deliverTelegram(id, now).catch(() => undefined);
  return { health, alerted: ids.length, resolved: 0 };
}
