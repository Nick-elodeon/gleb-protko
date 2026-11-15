/**
 * «Пауза всех исходящих» (SPEC §3.16): общий выключатель сообщений клиентам до даты. Хранится в `settings` (ключ `autopilot.pause`).
 * Читают: движок 2A перед отправкой (`isOutboundPaused()`), экран Автопилота и Telegram-пульт (отпуск, 2D).
 * Пауза не отменяет задачи «Отправить вручную»: человек сам решает, писать ли клиенту.
 */
import { sql } from "drizzle-orm";
import { db, schema } from "../db";
import { clearSettingsCache } from "../settings";
import { ymd } from "../time";

const KEY = "autopilot.pause";
export type Pause = { until: string | null; by: string | null; at: string };

async function read(): Promise<Pause | null> {
  const rows = (await db().execute(sql`select value from settings where key = ${KEY} and coalesce(business, '') = '' limit 1`)) as unknown as { value: Pause | null }[];
  const v = rows[0]?.value;
  return v && typeof v === "object" && "at" in v ? v : null;
}

/** Действующая пауза или null. Пауза «до даты» кончается сама: в день `until` включительно сообщения ещё не уходят. */
export async function getPause(now = new Date()): Promise<Pause | null> {
  const p = await read();
  if (!p) return null;
  if (p.until && p.until < ymd(now)) return null;
  return p;
}
export async function isOutboundPaused(now = new Date()): Promise<boolean> {
  return (await getPause(now)) !== null;
}

/** Включить паузу (`until` = YYYY-MM-DD или null — пока не снимут). Пишет в журнал аудита. */
export async function setPause(p: { until: string | null }, actor: { id: string | null; name?: string }, now = new Date()): Promise<Pause> {
  if (p.until !== null && !/^\d{4}-\d{2}-\d{2}$/.test(p.until)) throw new Error("Дата паузы: ГГГГ-ММ-ДД");
  if (p.until !== null && p.until < ymd(now)) throw new Error("Дата окончания паузы уже прошла");
  const value: Pause = { until: p.until, by: actor.id, at: now.toISOString() };
  await db().execute(sql`
    insert into settings (key, business, value, updated_at) values (${KEY}, null, ${JSON.stringify(value)}::jsonb, now())
    on conflict (key, (coalesce(business, ''))) do update set value = excluded.value, updated_at = now()`);
  clearSettingsCache();
  await db().insert(schema.auditLog).values({ entityType: "autopilot", entityId: "pause", action: "update", actorKind: actor.id ? "user" : "system", actorId: actor.id, changes: { pause: [null, p.until ?? "до снятия"] } });
  return value;
}

export async function clearPause(actor: { id: string | null }): Promise<void> {
  const before = await read();
  await db().execute(sql`delete from settings where key = ${KEY} and coalesce(business, '') = ''`);
  clearSettingsCache();
  if (before) await db().insert(schema.auditLog).values({ entityType: "autopilot", entityId: "pause", action: "update", actorKind: actor.id ? "user" : "system", actorId: actor.id, changes: { pause: [before.until ?? "до снятия", null] } });
}
