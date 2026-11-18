/**
 * Аварийный стоп M4-8 (MARKETING-PLAN F.1, `12` §2.6, critic P2-1(г), P2-17, 9.4 №5) on top of the M3 switch (`actions/killswitch.ts`):
 *   - SET in two taps, NO code (the safe direction; a manager has no TOTP), a reason is required; by default ONLY «блок мутаций»;
 *     «пауза всех кампаний» is a separate tick; the owner also has «и нераспределённые»; a manager stops only their business.
 *     The owner and the delegate (D-55) are told when a manager stops (a stop may last days while the owner is away).
 *   - what was active before the stop is remembered (`ads_stop_events.active_before`); the pause of each campaign goes through the M3
 *     executor (initiator `stop`, one call, no retry): no answer → «Неизвестно: проверьте в кабинете», never repeated by itself.
 *   - RESUME (`ResumeWizard`): the owner with a fresh step-up, or the delegate through the «Решение» `ads.emergency_stop`. By default only
 *     the campaigns that worked before the stop are offered and ticked; anything else is refused. Resuming obeys the person's limits
 *     (business ceiling, per-hour limit) — the executor checks them again.
 */
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { AdsObject, AdsStopEvent, Business, StopCampaign, StopResult } from "@/lib/db/schema";
import type { CanSession } from "@/lib/auth/can";
import { can } from "@/lib/auth/can";
import { UserError } from "@/lib/crm/errors";
import { mutate, userActor, withTx } from "@/lib/mutate";
import { BIZ } from "@/lib/scope";
import { getKillSwitch, isStopped, KILLSWITCH_KEY, setKillSwitch, type StopScope } from "./actions/killswitch";

export type { StopScope };
const O = schema.adsObjects;
const E = schema.adsStopEvents;
const ACTIVE_SQL = sql`upper(coalesce(${O.status}, '')) in ('ACTIVE','ENABLED')`;

/** Scopes this person may stop: own businesses; the owner also «нераспределённые». */
export function stopScopes(s: CanSession): StopScope[] {
  const own = (s.businesses as Business[]).filter((b) => can(s, "ads.killswitch.set", { business: b }));
  return s.role === "owner" ? [...own, "_unassigned"] : own;
}

async function campaignsOf(scope: StopScope): Promise<AdsObject[]> {
  return db().select().from(O).where(and(eq(O.level, "campaign"), isNull(O.removedAt), ACTIVE_SQL, scope === "_unassigned" ? isNull(O.business) : eq(O.business, scope)));
}

export type StopSummaryRow = { scope: StopScope; name: string; meta: number; google: number; dailyCents: number; on: boolean; since: string | null; reason: string };
/** Numbers for `ConfirmDialog danger`: «Polar (Meta 3, Google 2 кампании, 30 €/день)». */
export async function stopSummary(s: CanSession): Promise<StopSummaryRow[]> {
  const ks = await getKillSwitch();
  const out: StopSummaryRow[] = [];
  for (const scope of stopScopes(s)) {
    const c = await campaignsOf(scope);
    out.push({
      scope, name: scope === "_unassigned" ? "Не распределено" : BIZ[scope]?.name ?? scope, meta: c.filter((x) => x.platform === "meta").length, google: c.filter((x) => x.platform === "google").length,
      dailyCents: c.reduce((a, x) => a + (x.budgetDailyCents ?? 0), 0), on: ks[scope]?.on === true, since: ks[scope]?.on ? ks[scope]!.setAt : null, reason: ks[scope]?.reason ?? "",
    });
  }
  return out;
}

const snap = (o: AdsObject): StopCampaign => ({ objectId: o.id, platform: o.platform, externalId: o.externalId, name: o.name, business: o.business, status: o.status, dailyCents: o.budgetDailyCents });

export type StopInput = { scopes: StopScope[]; reason: string; pauseAll?: boolean };
export async function emergencyStop(s: CanSession, input: StopInput, now = new Date()): Promise<{ event: AdsStopEvent; paused: number; unknown: number; failed: number }> {
  const allowed = new Set(stopScopes(s));
  const scopes = [...new Set(input.scopes)];
  if (!scopes.length) throw new UserError("Выберите, что остановить.", 422);
  for (const sc of scopes) if (!allowed.has(sc)) throw new UserError(sc === "_unassigned" ? "Нераспределённые кампании останавливает владелец." : "Можно остановить только свой бизнес.", 403);
  const reason = input.reason.trim();
  if (reason.length < 3) throw new UserError("Напишите причину стопа (хотя бы три буквы).", 422);
  // 1) the block of mutations first (M3): from this moment only pauses reach a cabinet; pending automatic returns are cancelled
  for (const sc of scopes) await setKillSwitch(s, sc, reason, now);
  const active = (await Promise.all(scopes.map(campaignsOf))).flat();
  const [event] = await db().insert(E).values({ scopes, reason: reason.slice(0, 300), pauseAll: !!input.pauseAll, setBy: s.userId, setAt: now, activeBefore: active.map(snap) }).returning();
  const results: Record<string, StopResult> = {};
  if (input.pauseAll) {
    const { systemAction, executeAction } = await import("./actions/executor");
    for (const o of active) {
      try {
        const a = await systemAction({ obj: o, kind: "pause", initiator: "stop", origin: `stop:${event.id}`, now });
        const r = await executeAction(a.id, { now });
        results[o.id] = { status: r.status === "ok" ? "ok" : r.status === "unknown" ? "unknown" : r.status === "failed" ? "failed" : "cancelled", message: r.status === "unknown" ? "Неизвестно: проверьте в кабинете" : r.message, actionId: a.id };
      } catch (e) { results[o.id] = { status: "failed", message: (e as Error).message.slice(0, 200) }; }
    }
  }
  const [row] = await db().update(E).set({ results }).where(eq(E.id, event.id)).returning();
  const vals = Object.values(results);
  const out = { event: row, paused: vals.filter((r) => r.status === "ok").length, unknown: vals.filter((r) => r.status === "unknown").length, failed: vals.filter((r) => r.status === "failed" || r.status === "cancelled").length };
  await notifyStop(s, row, out, now).catch((e) => console.error("[stop] notify", (e as Error).message));
  return out;
}

/** Type 7 with the numbers; when a manager stops, the owners and the delegate (D-55) get it even if they are not in the business. */
async function notifyStop(s: CanSession, ev: AdsStopEvent, o: { paused: number; unknown: number }, now: Date) {
  const { sendMarketing, recipientsFor } = await import("@/lib/marketing/notify/send");
  const T = await import("@/lib/marketing/notify/templates");
  const { getApprovalPolicy } = await import("@/lib/approvals/policy");
  const users = await db().select().from(schema.users).where(eq(schema.users.active, true));
  const delegateId = (await getApprovalPolicy()).delegate?.user_id ?? null;
  for (const sc of ev.scopes as StopScope[]) {
    const business = sc === "_unassigned" ? null : sc;
    const base = business ? await recipientsFor(business, "mkt_killswitch") : users.filter((u) => u.role === "owner");
    const extra = s.role !== "owner" ? users.filter((u) => (u.role === "owner" || u.id === delegateId) && !base.some((b) => b.id === u.id)) : [];
    if (!ev.pauseAll && !extra.length) continue; // the plain block was already announced by the M3 switch
    const r = T.emergencyStop(business, { by: s.name ?? "Сотрудник", reason: ev.reason, paused: o.paused, unknown: o.unknown, pauseAll: ev.pauseAll });
    await sendMarketing({ ...r, business, to: ev.pauseAll ? [...base, ...extra] : extra, dedupeKey: `mkt:stop:event:${ev.id}:${sc}`, entity: { type: "ads_stop_event", id: ev.id }, now });
  }
}

/** The stop event a resume of this scope refers to: the last one covering it and not released yet. */
export async function openStopEvent(scope: StopScope): Promise<AdsStopEvent | null> {
  const rows = await db().select().from(E).where(isNull(E.releasedAt)).orderBy(desc(E.setAt)).limit(20);
  return rows.find((r) => (r.scopes as string[]).includes(scope)) ?? null;
}

export type ResumeRow = StopCampaign & { now: string | null; pausedByStop: boolean; checked: boolean };
/** ResumeWizard rows: ONLY what was active before the stop; ticked by default when it is paused now. */
export async function resumeCandidates(scope: StopScope): Promise<{ event: AdsStopEvent | null; rows: ResumeRow[] }> {
  const ev = await openStopEvent(scope);
  if (!ev) return { event: null, rows: [] };
  const ids = (ev.activeBefore as StopCampaign[]).filter((c) => (scope === "_unassigned" ? c.business == null : c.business === scope)).map((c) => c.objectId);
  const cur = ids.length ? await db().select().from(O).where(inArray(O.id, ids)) : [];
  return {
    event: ev,
    rows: (ev.activeBefore as StopCampaign[]).filter((c) => ids.includes(c.objectId)).map((c) => {
      const o = cur.find((x) => x.id === c.objectId);
      const paused = /PAUSED/i.test(o?.status ?? "");
      return { ...c, now: o?.status ?? null, pausedByStop: (ev.results as Record<string, StopResult>)[c.objectId]?.status === "ok", checked: paused };
    }),
  };
}

async function releaseInternal(scope: StopScope, by: string, now: Date) {
  const cur = await getKillSwitch();
  if (!cur[scope]?.on) return;
  const { writeKv } = await import("./protect/kv");
  await writeKv(KILLSWITCH_KEY, { ...cur, [scope]: { ...cur[scope]!, on: false } }, now);
  await withTx((tx) => mutate(tx, { entityType: "ads_killswitch", entityId: scope, actor: userActor(by), changes: { on: [true, false] } }));
}

/**
 * Release + resume the chosen campaigns. `authorizedBy`: the owner with a fresh step-up (route) or the decider of `ads.emergency_stop`.
 * Every resume is one `ads_actions` row (initiator user) through the executor: the ceiling and the per-hour limit apply.
 */
export async function releaseAndResume(by: { userId: string; name?: string | null }, scope: StopScope, objectIds: string[], now = new Date()): Promise<{ results: Record<string, StopResult>; event: AdsStopEvent | null }> {
  const { event, rows } = await resumeCandidates(scope);
  const allowed = new Set(rows.map((r) => r.objectId));
  const bad = objectIds.filter((id) => !allowed.has(id));
  if (bad.length) throw new UserError("Возобновить можно только кампании, которые работали до стопа.", 422);
  await releaseInternal(scope, by.userId, now);
  const results: Record<string, StopResult> = {};
  if (objectIds.length) {
    const { insertAction } = await import("./actions/journal");
    const { executeAction } = await import("./actions/executor");
    const { requestKeyFor, requestHashOf } = await import("./actions/model-hash");
    const objs = await db().select().from(O).where(inArray(O.id, objectIds));
    for (const o of objs) {
      if (!/PAUSED/i.test(o.status ?? "")) { results[o.id] = { status: "skipped", message: "Уже работает." }; continue; }
      // M4 review: a campaign re-bound to another business since the stop is not resumed under THIS scope (its business decides)
      if ((scope === "_unassigned" ? o.business != null : o.business !== scope)) { results[o.id] = { status: "skipped", message: "Кампания перепривязана к другому бизнесу: включите её там." }; continue; }
      const after = { status: o.platform === "google" ? "ENABLED" : "ACTIVE" };
      const key = requestKeyFor(`resume:${event?.id ?? "x"}`, "resume", o.platform, o.externalId, after);
      try {
        const [ex] = await db().select().from(schema.adsActions).where(eq(schema.adsActions.requestKey, key));
        const a = ex ?? await withTx((tx) => insertAction(tx, {
          business: o.business, platform: o.platform, accountId: o.accountId, kind: "resume", targetLevel: o.level, targetExternalId: o.externalId, objectId: o.id, campaignExternalId: o.campaignExternalId,
          before: { status: o.status }, after, fingerprintBefore: o.fingerprint, requestKey: key, requestHash: requestHashOf({ key, after }), initiator: "user", requestedBy: by.userId, decidedBy: by.userId, status: "queued", createdAt: now,
        }));
        const r = await executeAction(a.id, { now });
        results[o.id] = { status: r.status === "ok" ? "ok" : r.status === "unknown" ? "unknown" : r.status === "failed" ? "failed" : "cancelled", message: r.status === "unknown" ? "Неизвестно: проверьте в кабинете" : r.message, actionId: a.id };
      } catch (e) { results[o.id] = { status: "failed", message: (e as Error).message.slice(0, 200) }; }
    }
  }
  let ev = event;
  // the event is closed when no scope of it is stopped any more
  if (event) {
    const ks = await getKillSwitch();
    const still = (event.scopes as StopScope[]).some((sc) => ks[sc]?.on === true);
    const merged = { ...(event.resumeResults as Record<string, StopResult>), ...results };
    [ev] = await db().update(E).set({ resumeResults: merged, ...(still ? {} : { releasedAt: now, releasedBy: by.userId }) }).where(eq(E.id, event.id)).returning();
  }
  const { sendMarketing } = await import("@/lib/marketing/notify/send");
  const T = await import("@/lib/marketing/notify/templates");
  const base = T.killswitch(scope === "_unassigned" ? null : scope, by.name ?? "Владелец", 0);
  const ok = Object.values(results).filter((r) => r.status === "ok").length, unk = Object.values(results).filter((r) => r.status === "unknown").length;
  await sendMarketing({ ...base, title: base.title.replace("нажат выключатель", "стоп снят"), body: `${by.name ?? "Владелец"} снял(а) аварийный стоп. Возобновлено: ${ok}${unk ? `, без ответа кабинета: ${unk} (проверьте вручную)` : ""}.`, business: scope === "_unassigned" ? null : scope, dedupeKey: `mkt:stop:release:${scope}:${now.getTime()}`, now }).catch(() => undefined);
  return { results, event: ev };
}

/** Owner path: fresh step-up (`ads.killswitch.release`). */
export async function ownerResume(s: CanSession, scope: StopScope, objectIds: string[], now = new Date()) {
  if (!can(s, "ads.killswitch.release")) throw new UserError("Снять стоп может только владелец, подтвердив кодом.", 403);
  return releaseAndResume({ userId: s.userId, name: s.name }, scope, objectIds, now);
}

/** A manager / the delegate asks to release: the «Решение» `ads.emergency_stop` (owner with 2FA or the delegate decides). */
export async function requestRelease(s: CanSession, scope: StopScope, objectIds: string[], now = new Date()): Promise<string> {
  if (scope === "_unassigned" ? s.role !== "owner" : !can(s, "ads.killswitch.set", { business: scope })) throw new UserError("Просить снять стоп может владелец или менеджер этого бизнеса.", 403);
  const { event, rows } = await resumeCandidates(scope);
  if (!event) throw new UserError("Стоп не включён.", 409);
  const allowed = new Set(rows.map((r) => r.objectId));
  if (objectIds.some((id) => !allowed.has(id))) throw new UserError("Возобновить можно только кампании, которые работали до стопа.", 422);
  const { requestApproval } = await import("@/lib/approvals/service");
  const { deliverMany } = await import("@/lib/notify");
  const names = rows.filter((r) => objectIds.includes(r.objectId)).map((r) => r.name);
  const ap = await withTx((tx) => requestApproval(tx, {
    kind: "ads.emergency_stop", entity: { type: "ads_stop_event", id: event.id }, title: `Снять аварийный стоп: ${scope === "_unassigned" ? "Не распределено" : BIZ[scope]?.name ?? scope}`,
    summary: `Возобновить ${names.length} кампаний (только работавшие до стопа). Причина стопа: ${event.reason}`, payload: { scope, objectIds, eventId: event.id },
    preview: { rows: names.slice(0, 20).map((n) => ["Возобновить", n]) }, risk: "high", requestedBy: s.userId, business: scope === "_unassigned" ? null : scope, why: "Просьба снять стоп", reversible: true, now,
  }));
  await deliverMany(ap.notificationIds);
  return ap.id;
}

export { getKillSwitch, isStopped };
