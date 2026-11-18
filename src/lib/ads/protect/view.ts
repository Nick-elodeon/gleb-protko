/**
 * Server data of «Маркетинг → Защита» (M4-7, `12` §2.6): status, open alerts, journal, thresholds. Scope on the server: only the businesses
 * of `marketingScope()` that are the person's; an unassigned campaign (business null) is shown to the owner only (P0-2); raw IPs never
 * leave the server here (masked in the evidence, the owner's evidence pack is a separate audited download).
 */
import { and, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { AdsAlert, AdsStopEvent, Business, ProtectMode } from "@/lib/db/schema";
import type { Session } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { LEVEL_RU, MODE_RU, effectiveMode } from "./levels";
import { protectHealth, type ProtectHealth } from "./health";
import { loadProtection, listWhitelist, modeOf, processLevel, getBypass, trackingGreen14 } from "./settings";
import { THRESHOLD_TEXT, type Thresholds } from "./thresholds";
import { liaState, type LiaState } from "./hits";

export type StatusVM = {
  business: Business; mode: ProtectMode; modeText: string; calibrating: boolean; calibrationDaysLeft: number; campaigns: number; lastSignal: string | null;
  autoCampaigns: number; proposeCampaigns: number;
};
export type AlertVM = {
  id: string; business: Business | null; platform: string; campaign: string; level: AdsAlert["level"]; levelText: string; kind: AdsAlert["kind"]; status: AdsAlert["status"];
  headline: string; signs: string[]; hours: { label: string; clicks: number }[]; leads: number | null; leadsScope: string | null; spend6h: number | null; spendDay: number | null;
  loss: number | null; dataUntil: string | null; outcome: string; mode: string; note: string | null; reasons: string[]; ips: { masked: string; clicks: number }[];
  approvalId: string | null; autopausedUntil: string | null; label: AdsAlert["label"]; createdAt: string; calibrating: boolean; canAct: boolean;
};

const ACTIVE = sql`upper(coalesce(${schema.adsObjects.status}, '')) in ('ACTIVE','ENABLED')`;

export function alertVM(a: AdsAlert, s: Session): AlertVM {
  const ev = a.evidence ?? {};
  const signs = a.signals.filter((x) => x.on).map((x) => x.text);
  const head = a.kind === "pacing" ? (ev.pacing?.[0]?.text ?? "Темп бюджета")
    : a.level === "attention" ? (ev.reasons?.[0] ?? "Аномалия")
    : `${ev.spend6hCents != null ? `За 6 часов ${(ev.spend6hCents / 100).toFixed(0)} €` : "Расход без заявок"}${ev.dailyBudgetCents ? ` (${Math.round(((ev.spend6hCents ?? 0) / ev.dailyBudgetCents) * 100)} % дня)` : ""}, заявок ${ev.leads ?? 0}`;
  return {
    id: a.id, business: a.business, platform: a.platform, campaign: a.objectName || a.objectExternalId, level: a.level, levelText: LEVEL_RU[a.level], kind: a.kind, status: a.status,
    headline: head, signs, hours: (ev.hours ?? []).map((h) => ({ label: h.label, clicks: h.clicks })), leads: ev.leads ?? null, leadsScope: ev.leadsScope ?? null,
    spend6h: ev.spend6hCents ?? null, spendDay: ev.spendDayCents ?? null, loss: a.lossEstimateCents, dataUntil: ev.dataUntil ?? null, outcome: a.outcome, mode: a.mode,
    note: ev.exempt ?? ev.watch ?? null, reasons: (ev.reasons ?? []).filter((r) => r.startsWith("Можно:")).map((r) => r.slice(7)), ips: (ev.ips ?? []).map((x) => ({ masked: x.masked, clicks: x.clicks })),
    approvalId: a.approvalId, autopausedUntil: (ev as { revertAt?: string }).revertAt ?? null, label: a.label, createdAt: a.createdAt.toISOString(), calibrating: a.calibrating,
    canAct: a.business ? can(s, "ads.propose", { business: a.business }) : s.role === "owner",
  };
}

/** Businesses of the page + whether unassigned alerts are visible (owner only). */
export function alertScope(s: Session, biz: Business[]) {
  const mine = biz.filter((b) => s.businesses.includes(b));
  return { mine, unassigned: s.role === "owner" && can(s, "marketing.view_all") };
}

export async function listAlerts(s: Session, biz: Business[], o: { open?: boolean; limit?: number; filter?: "autopause" | "ignored" | "resumed" | null } = {}): Promise<AlertVM[]> {
  const sc = alertScope(s, biz);
  if (!sc.mine.length && !sc.unassigned) return [];
  const A = schema.adsAlerts;
  const where = and(
    or(sc.mine.length ? inArray(A.business, sc.mine) : undefined, sc.unassigned ? isNull(A.business) : undefined),
    o.open ? eq(A.status, "open") : undefined,
    o.filter === "autopause" ? eq(A.outcome, "autopause") : o.filter === "ignored" ? inArray(A.status, ["ignored", "false_positive"]) : undefined,
  );
  const rows = await db().select().from(A).where(where).orderBy(desc(A.updatedAt)).limit(o.limit ?? 50);
  return rows.map((a) => alertVM(a, s));
}

/** The screen shows the mode that really works (M4 review: «автопауза» was shown even while tracking was not green 14 days → it was «предлагать»). */
async function greenFor(business: Business, now: Date): Promise<boolean> {
  const { ymd } = await import("@/lib/time");
  return trackingGreen14(business, ymd(now)).catch(() => false);
}

export async function statusFor(business: Business, now = new Date()): Promise<StatusVM> {
  const prot = await loadProtection(business, now);
  const O = schema.adsObjects;
  const camps = await db().select({ id: O.externalId, platform: O.platform }).from(O).where(and(eq(O.business, business), eq(O.level, "campaign"), isNull(O.removedAt), ACTIVE));
  const [last] = await db().select({ at: schema.adsAlerts.updatedAt, name: schema.adsAlerts.objectName, level: schema.adsAlerts.level }).from(schema.adsAlerts).where(eq(schema.adsAlerts.business, business)).orderBy(desc(schema.adsAlerts.updatedAt)).limit(1);
  const lvl = await processLevel("ads.protect.pause");
  const green14 = await greenFor(business, now);
  const modes = camps.map((c) => effectiveMode({ mode: modeOf(prot, c.platform, c.id), processLevel: lvl, calibrating: prot.calibrating, trackingGreen14: green14 }).mode);
  return {
    business, mode: prot.biz.mode, modeText: MODE_RU[prot.biz.mode], calibrating: prot.calibrating,
    calibrationDaysLeft: prot.biz.calibrationUntil ? Math.max(0, Math.ceil((prot.biz.calibrationUntil.getTime() - now.getTime()) / 86_400_000)) : 0,
    campaigns: camps.length, lastSignal: last ? `${new Intl.DateTimeFormat("ru-RU", { timeZone: "Europe/Riga", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(last.at)} · ${LEVEL_RU[last.level]} · ${last.name}` : null,
    autoCampaigns: modes.filter((m) => m === "auto").length, proposeCampaigns: modes.filter((m) => m === "propose").length,
  };
}

export type JournalRow = { at: string; what: string; why: string; who: string; kind: "alert" | "autopause" | "return" | "stop" | "ignore" };
export async function journal(s: Session, biz: Business[], filter: string | null): Promise<JournalRow[]> {
  const out: JournalRow[] = [];
  const sc = alertScope(s, biz);
  const users = new Map((await db().select({ id: schema.users.id, name: schema.users.name }).from(schema.users)).map((u) => [u.id, u.name]));
  const alerts = await listAlerts(s, biz, { limit: 100, filter: filter === "autopause" ? "autopause" : filter === "ignored" ? "ignored" : null });
  for (const a of alerts) out.push({ at: a.createdAt, what: `${a.levelText} · ${a.platform === "google" ? "Google" : "Meta"} «${a.campaign}»`, why: a.headline, who: a.label ? `отметка: ${a.label === "true" ? "верно" : a.label === "false" ? "ложная" : "не знаю"}` : a.status === "ignored" ? "игнор 24 ч" : "", kind: a.outcome === "autopause" ? "autopause" : a.status === "ignored" ? "ignore" : "alert" });
  if (filter === null || filter === "resumed") {
    const X = schema.adsActions;
    const acts = await db().select().from(X).where(and(eq(X.kind, "revert"), sc.mine.length ? inArray(X.business, sc.mine) : sql`false`)).orderBy(desc(X.createdAt)).limit(30);
    for (const a of acts) out.push({ at: a.createdAt.toISOString(), what: `Возврат после паузы · ${a.targetExternalId}`, why: a.status === "ok" ? "выполнен" : a.errorRedacted ?? a.status, who: "автоматически", kind: "return" });
  }
  if (filter === null) {
    const ev: AdsStopEvent[] = await db().select().from(schema.adsStopEvents).orderBy(desc(schema.adsStopEvents.setAt)).limit(20);
    for (const e of ev) {
      if (!(e.scopes as string[]).some((x) => sc.mine.includes(x as Business) || (x === "_unassigned" && sc.unassigned))) continue;
      out.push({ at: e.setAt.toISOString(), what: `Аварийный стоп${e.pauseAll ? " (пауза всех)" : ""}`, why: e.reason, who: users.get(e.setBy ?? "") ?? "", kind: "stop" });
      if (e.releasedAt) out.push({ at: e.releasedAt.toISOString(), what: "Стоп снят", why: `возобновлено ${Object.values(e.resumeResults as Record<string, { status: string }>).filter((r) => r.status === "ok").length}`, who: users.get(e.releasedBy ?? "") ?? "", kind: "stop" });
    }
  }
  return out.sort((a, b) => (a.at < b.at ? 1 : -1)).slice(0, 100);
}

export type RulesVM = {
  business: Business; mode: ProtectMode; thresholds: Thresholds; texts: typeof THRESHOLD_TEXT; autopauseHours: number; calibrationUntil: string | null;
  campaigns: { platform: string; id: string; name: string; mode: ProtectMode | null; effective: ProtectMode }[];
  whitelist: { id: string; kind: string; value: string; note: string; validTo: string | null }[]; bypass: { mkt_alarm: boolean; mkt_autopause: boolean }; lia: LiaState;
  processLevel: number;
};
export async function rulesFor(business: Business, now = new Date()): Promise<RulesVM> {
  const prot = await loadProtection(business, now);
  const O = schema.adsObjects;
  const camps = await db().select().from(O).where(and(eq(O.business, business), eq(O.level, "campaign"), isNull(O.removedAt))).orderBy(O.name);
  const lvl = await processLevel("ads.protect.pause");
  const green14 = await greenFor(business, now);
  return {
    business, mode: prot.biz.mode, thresholds: prot.thresholds, texts: THRESHOLD_TEXT, autopauseHours: prot.biz.autopauseHours, calibrationUntil: prot.biz.calibrationUntil?.toISOString() ?? null,
    campaigns: camps.map((c) => {
      const own = prot.campaigns.find((x) => x.platform === c.platform && x.objectExternalId === c.externalId)?.mode ?? null;
      return { platform: c.platform, id: c.externalId, name: c.name, mode: own, effective: effectiveMode({ mode: own ?? prot.biz.mode, processLevel: lvl, calibrating: prot.calibrating, trackingGreen14: green14 }).mode };
    }),
    whitelist: (await listWhitelist(business)).map((w) => ({ id: w.id, kind: w.kind, value: w.kind === "ip" || w.kind === "cidr" ? w.value : w.value, note: w.note, validTo: w.validTo?.toISOString() ?? null })),
    bypass: await getBypass(), lia: await liaState(), processLevel: lvl,
  };
}

export async function screenHealth(now = new Date()): Promise<ProtectHealth> { return protectHealth(now); }
