/**
 * IP exclusions (M4-5, F.1 «Тревога», critic P1-17, `04` §3.2): the cheapest cut, offered BEFORE a pause.
 *   - only Google, only at the campaign level, never Performance Max (Google refuses campaign-level IP blocks there), ≤ 500 per campaign;
 *   - only exact addresses: /32 (IPv4) or /64 (IPv6) — a /24 is never produced (mobile CGNAT: one /24 is a part of Riga);
 *   - only IPs with ≥ 3 clicks in 24 h next to another sign, never an own (whitelisted) IP, only after the signed LIA (no IP before it);
 *   - each exclusion has a term (14–30 days, default 21) and is removed through «Решения» (`ads.ip_exclude`, op remove) when it ends;
 *   - `ipExclusionReport`: how many clicks the excluded addresses made before (what was cut) and since.
 * The «Решение» is asked by the system; nothing is written to the cabinet without a person's «Да» (process `ads.protect.ip_exclude`
 * at level 3 prepares it by itself, below that the alert card offers «Подготовить исключение IP»).
 */
import { and, eq, gte, inArray, isNull, lt, lte, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { AdsAlert, AdsIpExclusion, AdsObject, Approval, Business } from "@/lib/db/schema";
import type { CanSession } from "@/lib/auth/can";
import { can } from "@/lib/auth/can";
import { NotFound, UserError } from "@/lib/crm/errors";
import { withTx } from "@/lib/mutate";
import { exclusionCidr, isAllowedExclusion, liaState, maskIp, parseIp, revealIp } from "./hits";
import { loadProtection, processLevel } from "./settings";

export const MAX_PER_CAMPAIGN = 500;
const DAY = 86_400_000;
const X = schema.adsIpExclusions;

export const isPmax = (o: Pick<AdsObject, "flags" | "objective">) => o.flags?.pmax === true || o.objective === "PERFORMANCE_MAX";

/** Pure: candidates of an alert → what may be excluded and why the rest may not. */
export function pickExclusions(cands: { ip: string; clicks: number }[], o: { minClicks: number; active: number; whitelisted: (ip: string) => boolean; already: Set<string> }): { ok: { cidr: string; v: 4 | 6; clicks: number }[]; refused: { ip: string; why: string }[] } {
  const ok: { cidr: string; v: 4 | 6; clicks: number }[] = [], refused: { ip: string; why: string }[] = [];
  for (const c of cands.sort((a, b) => b.clicks - a.clicks)) {
    const p = parseIp(c.ip);
    if (!p) { refused.push({ ip: c.ip, why: "не IP-адрес" }); continue; }
    if (c.clicks < o.minClicks) { refused.push({ ip: maskIp(c.ip), why: `меньше ${o.minClicks} кликов` }); continue; }
    if (o.whitelisted(p.norm)) { refused.push({ ip: maskIp(c.ip), why: "свой адрес (белый список)" }); continue; }
    if (o.already.has(p.cidr) || ok.some((x) => x.cidr === p.cidr)) { refused.push({ ip: maskIp(c.ip), why: "уже исключён" }); continue; }
    if (o.active + ok.length >= MAX_PER_CAMPAIGN) { refused.push({ ip: maskIp(c.ip), why: `лимит Google ${MAX_PER_CAMPAIGN} на кампанию` }); continue; }
    ok.push({ cidr: p.cidr, v: p.v, clicks: c.clicks });
  }
  return { ok, refused };
}

/**
 * Raw IPs (owner-side, never shown) behind the hashes with repeats in the alert window — of THIS business, Google clicks only, and (when
 * the business has several Google campaigns) only the visits whose `utm_campaign` names the alert's campaign, like S2 counts them.
 * M4 review: the click-id condition is parenthesised (an unbracketed `a or b` inside `and(…)` matched rows of any business and any time).
 */
async function candidates(a: AdsAlert, minClicks: number): Promise<{ ip: string; hash: string; clicks: number }[]> {
  if (!a.business) return [];
  const H = schema.siteHits, O = schema.adsObjects;
  const [cnt] = await db().select({ n: sql<number>`count(*)::int` }).from(O).where(and(eq(O.business, a.business), eq(O.platform, "google"), eq(O.level, "campaign"), isNull(O.removedAt)));
  const byCampaign = (cnt?.n ?? 0) > 1 && a.objectName ? sql`lower(${H.utm}->>'utm_campaign') = ${a.objectName.trim().toLowerCase()}` : undefined;
  const rows = await db().select({ hash: H.ipHash, cipher: H.ipCipher }).from(H)
    .where(and(eq(H.business, a.business), gte(H.ts, a.windowFrom), lt(H.ts, new Date(a.windowTo.getTime() + 3 * 3_600_000)), eq(H.whitelisted, false), sql`${H.ipHash} is not null`,
      sql`(${H.gclid} is not null or ${H.gbraid} is not null or ${H.wbraid} is not null)`, byCampaign));
  const by = new Map<string, { ip: string | null; n: number }>();
  for (const r of rows) { const x = by.get(r.hash!) ?? { ip: null, n: 0 }; x.n++; x.ip ??= revealIp({ ipCipher: r.cipher }); by.set(r.hash!, x); }
  return [...by.entries()].filter(([, v]) => v.n >= minClicks && v.ip).map(([hash, v]) => ({ ip: v.ip!, hash, clicks: v.n }));
}

/** Own IPs / subnets of the business as they are NOW (a hit recorded before the address was whitelisted still carries `whitelisted=false`). */
async function ownAddress(business: Business, now: Date): Promise<(ip: string) => boolean> {
  const W = schema.adsWhitelists;
  const { inCidr } = await import("./hits");
  const list = (await db().select().from(W).where(and(eq(W.business, business), sql`${W.kind} in ('ip','cidr')`))).filter((w) => (!w.validFrom || w.validFrom <= now) && (!w.validTo || w.validTo > now));
  return (ip: string) => list.some((w) => (w.kind === "ip" ? parseIp(w.value)?.norm === parseIp(ip)?.norm : inCidr(ip, w.value)));
}

/** After an alarm: write the masked IPs into the evidence, hold their hits as an incident, and prepare the «Решение» at level 3. */
export async function afterAlarm(a: AdsAlert, obj: AdsObject, now: Date): Promise<void> {
  if (a.platform !== "google" || !a.business || !a.signals.some((s) => s.code === "S2" && s.on)) return;
  if (!(await liaState()).signed) return;
  const prot = await loadProtection(a.business, now);
  const c = await candidates(a, prot.thresholds.ipClicks);
  if (!c.length) return;
  const ips = c.map((x) => ({ hash: x.hash, clicks: x.clicks, masked: maskIp(x.ip) }));
  await db().update(schema.adsAlerts).set({ evidence: { ...a.evidence, ips } }).where(eq(schema.adsAlerts.id, a.id));
  const { holdIncident } = await import("./hits");
  await holdIncident(a.business, a.id, c.map((x) => x.hash), new Date(a.windowFrom.getTime() - DAY), new Date(a.windowTo.getTime() + DAY), false, now);
  if (isPmax(obj)) return;
  if ((await processLevel("ads.protect.ip_exclude")) >= 3) await proposeIpExclusions(null, a.id, now).catch((e) => console.error("[protect] ipx", (e as Error).message));
}

/** Prepare the «Решение» to exclude the repeat IPs of an alert (by the system, or on a person's press in the card). */
export async function proposeIpExclusions(s: CanSession | null, alertId: string, now = new Date()): Promise<{ approvalId: string; count: number; refused: { ip: string; why: string }[] }> {
  const [a] = await db().select().from(schema.adsAlerts).where(eq(schema.adsAlerts.id, alertId));
  if (!a) throw new NotFound("Тревога не найдена.");
  if (s && (!a.business || !can(s, "ads.propose", { business: a.business }))) throw new UserError("Это решают владелец и менеджер этого бизнеса.", 403);
  if (a.platform !== "google") throw new UserError("Исключение IP есть только в Google Ads.", 422);
  if (!a.business) throw new UserError("Кампания не привязана к бизнесу: исключения IP не готовим.", 409);
  if (!(await liaState()).signed) throw new UserError("IP-адреса не собираются, пока не подписана оценка законного интереса (LIA).", 409);
  const [obj] = await db().select().from(schema.adsObjects).where(and(eq(schema.adsObjects.platform, "google"), eq(schema.adsObjects.externalId, a.objectExternalId), eq(schema.adsObjects.level, "campaign")));
  if (!obj) throw new NotFound("Кампания не найдена.");
  if (isPmax(obj)) throw new UserError("Performance Max: исключения IP на уровне кампании Google не принимает. Используйте исключения уровня аккаунта в самом кабинете.", 422);
  const prot = await loadProtection(a.business, now);
  const ttl = Math.min(30, Math.max(14, prot.thresholds.ipTtlDays));
  const cands = await candidates(a, prot.thresholds.ipClicks);
  const live = await db().select().from(X).where(and(eq(X.platform, "google"), eq(X.campaignExternalId, obj.externalId), inArray(X.status, ["proposed", "active", "removal_proposed"])));
  const pick = pickExclusions(cands.map((c) => ({ ip: c.ip, clicks: c.clicks })), { minClicks: prot.thresholds.ipClicks, active: live.length, whitelisted: await ownAddress(a.business, now), already: new Set(live.map((l) => l.cidr)) });
  if (!pick.ok.length) throw new UserError(`Исключать нечего: ${pick.refused.map((r) => `${r.ip} — ${r.why}`).join("; ") || "повторных адресов нет"}.`, 409);
  const hashOf = new Map(cands.map((c) => [parseIp(c.ip)!.cidr, c.hash]));
  const { requestApproval } = await import("@/lib/approvals/service");
  const { deliverMany } = await import("@/lib/notify");
  const res = await withTx(async (tx) => {
    const rows = await tx.insert(X).values(pick.ok.map((p) => ({
      business: a.business!, platform: "google" as const, accountId: obj.accountId, campaignExternalId: obj.externalId, cidr: p.cidr, ipVersion: p.v, ipHash: hashOf.get(p.cidr) ?? null,
      status: "proposed" as const, alertId: a.id, ttlDays: ttl, expiresAt: new Date(now.getTime() + ttl * DAY), clicksBefore: p.clicks, createdBy: s?.userId ?? null, createdAt: now,
    }))).returning();
    const ap = await requestApproval(tx, {
      kind: "ads.ip_exclude", entity: { type: "ads_object", id: obj.id }, title: `Google «${obj.name.slice(0, 50)}»: исключить ${rows.length} IP на ${ttl} дн.`,
      summary: `Только точные адреса (/32, /64), срок ${ttl} дней, затем снятие через «Решения». Сначала дешёвые меры, пауза — последняя.`,
      payload: { op: "add", exclusionIds: rows.map((r) => r.id), alertId: a.id },
      preview: { rows: rows.map((r) => [maskIp(r.cidr.split("/")[0]), `${r.clicksBefore} кликов за сутки · до ${r.expiresAt.toISOString().slice(0, 10)}`]), warnings: pick.refused.map((r) => `${r.ip}: ${r.why}`) },
      risk: "medium", requestedBy: null, business: a.business, why: `Повторные клики с одного адреса при тревоге${s ? " (подготовлено по нажатию в тревоге)" : ""}.`, reversible: true, now,
    });
    await tx.update(X).set({ approvalId: ap.id }).where(inArray(X.id, rows.map((r) => r.id)));
    return { ap, n: rows.length };
  });
  await deliverMany(res.ap.notificationIds);
  return { approvalId: res.ap.id, count: res.n, refused: pick.refused };
}

/** Exclusions whose term ends within a day → one removal «Решение» per campaign («задача снятия через Решения»). */
export async function proposeDueRemovals(now = new Date()): Promise<number> {
  const due = await db().select().from(X).where(and(eq(X.status, "active"), lte(X.expiresAt, new Date(now.getTime() + DAY)), isNull(X.removalApprovalId)));
  const by = new Map<string, AdsIpExclusion[]>();
  for (const d of due) by.set(`${d.business}:${d.campaignExternalId}`, [...(by.get(`${d.business}:${d.campaignExternalId}`) ?? []), d]);
  const { requestApproval } = await import("@/lib/approvals/service");
  const { deliverMany } = await import("@/lib/notify");
  let n = 0;
  for (const list of by.values()) {
    const [obj] = await db().select().from(schema.adsObjects).where(and(eq(schema.adsObjects.platform, "google"), eq(schema.adsObjects.externalId, list[0].campaignExternalId), eq(schema.adsObjects.level, "campaign")));
    if (!obj) continue;
    const ap = await withTx(async (tx) => {
      const r = await requestApproval(tx, {
        kind: "ads.ip_exclude", entity: { type: "ads_object", id: obj.id }, title: `Google «${obj.name.slice(0, 50)}»: снять ${list.length} исключений IP (срок вышел)`,
        summary: "Исключения IP не должны копиться: адреса меняются, лимит Google 500. Снятие ничего не ломает.", payload: { op: "remove", exclusionIds: list.map((x) => x.id) },
        preview: { rows: list.map((x) => [maskIp(x.cidr.split("/")[0]), `срок до ${x.expiresAt.toISOString().slice(0, 10)}`]) }, risk: "low", requestedBy: null, business: list[0].business, why: "Срок исключения истёк.", reversible: true, now,
      });
      await tx.update(X).set({ status: "removal_proposed", removalApprovalId: r.id }).where(inArray(X.id, list.map((x) => x.id)));
      return r;
    });
    await deliverMany(ap.notificationIds);
    n++;
  }
  return n;
}

/** `run` of `ads.ip_exclude`: one `ads_actions` row per address (op add / remove), through the M3 executor (flags, stop, mode, journal). */
export async function runIpExclude(ap: Approval): Promise<void> {
  const p = ap.payload as { op?: "add" | "remove"; exclusionIds?: string[] };
  const ids = Array.isArray(p.exclusionIds) ? p.exclusionIds : [];
  if (!ids.length) throw new Error("В решении нет адресов.");
  const rows = await db().select().from(X).where(inArray(X.id, ids));
  const { insertAction } = await import("../actions/journal");
  const { executeAction } = await import("../actions/executor");
  const { requestKeyFor, requestHashOf } = await import("../actions/model-hash");
  const failed: string[] = [];
  for (const x of rows) {
    const remove = p.op === "remove";
    if (remove ? x.status !== "removal_proposed" || !x.criterionResource : x.status !== "proposed") continue;
    if (!remove && !isAllowedExclusion(x.cidr)) { failed.push(`${maskIp(x.cidr.split("/")[0])}: не точный адрес`); continue; }
    const [obj] = await db().select().from(schema.adsObjects).where(and(eq(schema.adsObjects.platform, "google"), eq(schema.adsObjects.externalId, x.campaignExternalId), eq(schema.adsObjects.level, "campaign")));
    if (!obj) { failed.push("кампания не найдена"); continue; }
    // M4 review: the business is the one the decision was made for; a campaign re-bound to another business since then is not touched
    if (!obj.business || obj.business !== x.business || (ap.business != null && ap.business !== x.business)) { failed.push(`${maskIp(x.cidr.split("/")[0])}: кампания перепривязана к другому бизнесу — ничего не отправлено`); continue; }
    const after = { text: remove ? x.criterionResource! : x.cidr, level: remove ? "remove" : "add" };
    const key = requestKeyFor(`appr:${ap.id}:${x.id}`, "ip_exclude", "google", obj.externalId, after);
    const [ex] = await db().select().from(schema.adsActions).where(eq(schema.adsActions.requestKey, key));
    const action = ex ?? await withTx((tx) => insertAction(tx, {
      business: x.business, platform: "google", accountId: obj.accountId, kind: "ip_exclude", targetLevel: "campaign", targetExternalId: obj.externalId, objectId: obj.id,
      campaignExternalId: obj.externalId, before: {}, after, fingerprintBefore: obj.fingerprint, requestKey: key, requestHash: requestHashOf({ key, after }), approvalId: ap.id,
      initiator: "user", decidedBy: ap.decidedBy, status: "queued",
    }));
    const r = await executeAction(action.id);
    const [done] = await db().select().from(schema.adsActions).where(eq(schema.adsActions.id, action.id));
    if (r.status === "ok") {
      await db().update(X).set(remove ? { status: "removed", removedAt: new Date(), removalActionId: action.id } : { status: "active", activatedAt: new Date(), actionId: action.id, criterionResource: done?.platformRequestId ?? null }).where(eq(X.id, x.id));
    } else {
      if (!remove) await db().update(X).set({ status: r.status === "unknown" ? "proposed" : "failed", actionId: action.id }).where(eq(X.id, x.id));
      failed.push(`${maskIp(x.cidr.split("/")[0])}: ${r.message}`);
    }
  }
  if (failed.length) throw new Error(`Не все адреса обработаны: ${failed.join("; ")}`.slice(0, 500));
}

/** «Сколько кликов отрезано»: clicks of the excluded addresses in the alert day (before) and visits since (should be ~0 from ads). */
export async function ipExclusionReport(business: Business): Promise<{ rows: { cidr: string; masked: string; status: string; clicksBefore: number; since: number; expiresAt: string }[]; cut: number; active: number }> {
  const list = await db().select().from(X).where(eq(X.business, business)).orderBy(X.createdAt);
  const H = schema.siteHits;
  const rows = [];
  for (const x of list) {
    const [c] = x.ipHash && x.activatedAt ? await db().select({ n: sql<number>`count(*)::int` }).from(H).where(and(eq(H.business, business), eq(H.ipHash, x.ipHash), gte(H.ts, x.activatedAt), sql`${H.gclid} is not null`)) : [{ n: 0 }];
    rows.push({ cidr: x.id, masked: parseIp(x.cidr.split("/")[0]) ? maskIp(x.cidr.split("/")[0]) : x.cidr.split("/")[0], status: x.status, clicksBefore: x.clicksBefore, since: c?.n ?? 0, expiresAt: x.expiresAt.toISOString().slice(0, 10) });
  }
  return { rows, cut: list.filter((x) => x.status === "active" || x.status === "removed" || x.status === "removal_proposed").reduce((a, x) => a + x.clicksBefore, 0), active: list.filter((x) => x.status === "active").length };
}

/**
 * Retention of the exclusions themselves (`11` §3.3 п.2, M4 review): once an address is removed from the cabinet (or never got there),
 * its raw IP is not needed — after 30 days the row keeps only the mask (`1.2.3.x/32`) and the hash for the «сколько отрезано» report.
 */
export async function forgetOldExclusions(now = new Date()): Promise<number> {
  const cut = new Date(now.getTime() - 30 * DAY);
  const rows = await db().select().from(X).where(and(inArray(X.status, ["removed", "failed"]), sql`coalesce(${X.removedAt}, ${X.createdAt}) < ${cut.toISOString()}::timestamptz`));
  let n = 0;
  for (const r of rows) {
    const [ip, bits] = r.cidr.split("/");
    if (!parseIp(ip)) continue; // already masked
    await db().update(X).set({ cidr: `${maskIp(ip)}/${bits}` }).where(eq(X.id, r.id));
    n++;
  }
  return n;
}

export { exclusionCidr };
