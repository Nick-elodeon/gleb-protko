/**
 * Аварийный стоп (MARKETING-PLAN F.1, 5.5; critic P2-1(г), P1-1). Stored in `settings` (`key='ads.killswitch'`, one global row):
 * `{ polar: {on, setBy, setAt, reason}, homestory: …, _unassigned: … }`.
 *   - SET: two taps, NO step-up (safe direction, speed wins), a reason is required; owner — any business and «нераспределённые»,
 *     manager — only their business (`ads.killswitch.set`). Pending automatic returns of the business are cancelled at once.
 *   - RELEASE: owner with a fresh step-up (`ads.killswitch.release`). Cancelled returns stay cancelled: nothing fires in a batch.
 *   - `assertAdsMutable(business, kind)`: the ONE check before any cabinet write; while the stop is on only pauses pass.
 */
import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import type { Business } from "@/lib/db/schema";
import type { CanSession } from "@/lib/auth/can";
import { assertCan, can } from "@/lib/auth/can";
import { UserError } from "@/lib/crm/errors";
import { mutate, userActor, withTx } from "@/lib/mutate";

export const KILLSWITCH_KEY = "ads.killswitch";
export type StopScope = Business | "_unassigned";
export type StopEntry = { on: boolean; setBy: string | null; setAt: string; reason: string };
export type KillSwitchState = Partial<Record<StopScope, StopEntry>>;

export class AdsStopped extends UserError {
  constructor(message = "Включён аварийный стоп: в кабинетах разрешены только паузы. Снять стоп может владелец с кодом.") { super(message, 409); }
}

export async function getKillSwitch(): Promise<KillSwitchState> {
  const rows = (await db().execute(sql`select value from settings where key = ${KILLSWITCH_KEY} and business is null limit 1`)) as unknown as { value: unknown }[];
  const v = rows[0]?.value;
  return v && typeof v === "object" ? (v as KillSwitchState) : {};
}

async function write(next: KillSwitchState) {
  await db().execute(sql`
    insert into settings (key, business, value, updated_at) values (${KILLSWITCH_KEY}, null, ${JSON.stringify(next)}::jsonb, now())
    on conflict (key, (coalesce(business, ''))) do update set value = excluded.value, updated_at = now()`);
}

const scopeOf = (b: Business | null): StopScope => b ?? "_unassigned";

/** Is the stop on for this business? An unassigned object is stopped when any stop is on (it may be anybody's money). */
export async function isStopped(business: Business | null, state?: KillSwitchState): Promise<boolean> {
  const s = state ?? (await getKillSwitch());
  if (business) return s[business]?.on === true;
  return Object.values(s).some((e) => e?.on === true);
}

/** The one check before a cabinet write. Pauses pass (safe direction); everything else waits for the owner. */
export async function assertAdsMutable(business: Business | null, actionKind: string): Promise<void> {
  const safe = actionKind === "pause" || actionKind === "keyword_pause";
  if (safe) return;
  if (await isStopped(business)) throw new AdsStopped();
}

export async function setKillSwitch(s: CanSession, scope: StopScope, reason: string, now = new Date()): Promise<{ cancelledReturns: number }> {
  const why = reason.trim();
  if (why.length < 3) throw new UserError("Напишите причину стопа (хотя бы три буквы).", 422);
  if (scope === "_unassigned") { if (s.role !== "owner") throw new UserError("Нераспределённые кампании останавливает владелец.", 403); }
  else assertCan(s, "ads.killswitch.set", { business: scope }, "Стоп ставит владелец или менеджер этого бизнеса.");
  const cur = await getKillSwitch();
  const next: KillSwitchState = { ...cur, [scope]: { on: true, setBy: s.userId, setAt: now.toISOString(), reason: why.slice(0, 300) } };
  await write(next);
  const { cancelPendingReturns } = await import("./intent");
  const cancelledReturns = await cancelPendingReturns(scope === "_unassigned" ? null : scope, "Включён аварийный стоп", now);
  await withTx((tx) => mutate(tx, { entityType: "ads_killswitch", entityId: scope, actor: userActor(s.userId), changes: { on: [cur[scope]?.on ?? false, true], reason: [null, why.slice(0, 300)] } }));
  await notifyStop(scope === "_unassigned" ? null : scope, s.name ?? "Сотрудник", true, now).catch(() => undefined);
  return { cancelledReturns };
}

/** Release: owner + fresh step-up (the route calls `requireStepUp(…, {require2fa: true})` first and passes `stepUpUntil`). */
export async function releaseKillSwitch(s: CanSession, scope: StopScope, now = new Date()): Promise<void> {
  if (!can(s, "ads.killswitch.release")) throw new UserError("Снять стоп может только владелец, подтвердив кодом.", 403);
  const cur = await getKillSwitch();
  if (!cur[scope]?.on) return;
  await write({ ...cur, [scope]: { ...cur[scope]!, on: false } });
  await withTx((tx) => mutate(tx, { entityType: "ads_killswitch", entityId: scope, actor: userActor(s.userId), changes: { on: [true, false] } }));
  await notifyStop(scope === "_unassigned" ? null : scope, s.name ?? "Владелец", false, now).catch(() => undefined);
}

async function notifyStop(business: Business | null, by: string, on: boolean, now: Date) {
  const { sendMarketing } = await import("@/lib/marketing/notify/send");
  const T = await import("@/lib/marketing/notify/templates");
  const base = T.killswitch(business, by, 0);
  const r = on
    ? { ...base, body: `${by} включил(а) аварийный стоп: изменения в кабинетах, кроме пауз, заблокированы, автоматические возвраты отменены. Снять стоп может владелец в панели.` }
    : { ...base, title: base.title.replace("нажат выключатель", "стоп снят"), body: `${by} снял(а) аварийный стоп. Автоматические возвраты, отменённые стопом, не выполняются.` };
  await sendMarketing({ ...r, business, dedupeKey: `mkt:stop:${business ?? "all"}:${on ? "on" : "off"}:${now.getTime()}`, now });
}
