/**
 * «Офис маркетологов» (Google Ads): start, run, read. A run is one row of `ads_office_reports` for one business and one period.
 *   start   → the facts are built now (they are the cache key): the same business + period + numbers return the stored report;
 *             «Пересчитать» (`force`) makes a new row. A queued / running row of the same business and period is returned, not doubled.
 *   execute → the worker (`Q.adsOffice`): four experts in parallel → the devil's advocate → the chief → `verify.ts` → stored.
 *             Without the model (no key, budget, pause) the report is made by the rules from the same numbers (`mode = rules`).
 * Read only for the cabinet: nothing here writes to Google. Ads metrics only, one business per run (never mixed).
 */
import { and, desc, eq, inArray } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Business } from "@/lib/db/schema";
import type { AdsOfficeReport } from "@/lib/db/schema/ads-office";
import type { Session } from "@/lib/auth";
import { HttpError } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { AiUnavailable, askJson } from "@/lib/ai";
import { REFUSAL_TEXT } from "@/lib/ai/gateway";
import { ymd } from "@/lib/time";
import { dayAdd } from "../repo";
import { resolveGPeriod } from "../google-overview";
import { buildOfficeFacts, factsHash } from "./facts";
import { ruleActions, rulesReport, ruleSummary } from "./rules";
import { verifyActions } from "./verify";
import {
  CHIEF_SCHEMA, ChiefOut, DEVIL_SCHEMA, DevilOut, EXPERT_SCHEMA, EXPERTS, ExpertOut, OFFICE_AGENT, ROLE_CALL,
  chiefMessage, chiefSystem, devilMessage, devilSystem, expertMessage, systemFor,
} from "./roles";
import { ROLE_TITLE, type ExpertNote, type OfficeAction, type OfficeFacts, type OfficeReport, type RoleKey } from "./types";

const T = () => schema.adsOfficeReports;
export const OFFICE_PERIODS = ["7d", "14d", "30d", "90d", "lastmonth"] as const;
export type OfficePeriod = (typeof OFFICE_PERIODS)[number];
/** A run waiting longer than this is considered lost (worker restarted): a new start replaces it. */
const STUCK_MS = 20 * 60_000;

export function assertOfficeAccess(s: Session, business: Business): void {
  if (!can(s, "ads.analyze", { business })) throw new HttpError(403, "Анализ рекламы этого бизнеса вам недоступен.");
}

/** The office reads complete days: its periods end YESTERDAY (today's numbers change every hour and would break the cache). */
export const officeAsOf = (today = ymd(new Date())) => dayAdd(today, -1);
export const officePeriod = (p: string | undefined, today = ymd(new Date())) => resolveGPeriod((OFFICE_PERIODS as readonly string[]).includes(p ?? "") ? p : "30d", officeAsOf(today));

export type StartResult = { report: AdsOfficeReport; cached: boolean; reused: boolean };

export async function startOffice(s: Session, b: { business: Business; p?: string; force?: boolean }, o: { today?: string; enqueue?: (id: string) => Promise<unknown>; now?: Date } = {}): Promise<StartResult> {
  assertOfficeAccess(s, b.business);
  const today = o.today ?? ymd(new Date());
  const now = o.now ?? new Date();
  const period = officePeriod(b.p, today);
  const facts = await buildOfficeFacts(b.business, period.key, officeAsOf(today));
  const hash = factsHash(facts);
  const same = and(eq(T().business, b.business), eq(T().platform, "google"), eq(T().periodFrom, period.from), eq(T().periodTo, period.to));
  const [live] = await db().select().from(T()).where(and(same, inArray(T().status, ["queued", "running"]))).orderBy(desc(T().createdAt)).limit(1);
  if (live && now.getTime() - new Date(live.createdAt).getTime() < STUCK_MS) return { report: live, cached: false, reused: true };
  if (live) await db().update(T()).set({ status: "failed", error: "Анализ прервался (сервер перезапускался). Запустите ещё раз.", finishedAt: now }).where(eq(T().id, live.id));
  if (!b.force) {
    const [done] = await db().select().from(T()).where(and(same, eq(T().status, "done"), eq(T().factsHash, hash))).orderBy(desc(T().createdAt)).limit(1);
    if (done) return { report: done, cached: true, reused: false };
  }
  const [row] = await db().insert(T()).values({
    business: b.business, platform: "google", periodKey: period.key, periodFrom: period.from, periodTo: period.to, status: "queued", progress: 0, stage: "В очереди",
    facts: facts as unknown as Record<string, unknown>, factsHash: hash, createdBy: s.userId, createdAt: now,
  }).returning();
  const send = o.enqueue ?? (async (id: string) => { const { enqueue, Q } = await import("@/lib/queue"); return enqueue(Q.adsOffice, { id }, { singletonKey: `ads-office:${id}` }); });
  await send(row.id);
  return { report: row, cached: false, reused: false };
}

export async function listOffice(s: Session, business: Business, limit = 30): Promise<AdsOfficeReport[]> {
  assertOfficeAccess(s, business);
  return db().select().from(T()).where(and(eq(T().business, business), eq(T().platform, "google"))).orderBy(desc(T().createdAt)).limit(limit);
}

/** One report; another business's report answers «not found» (its existence is not shown). */
export async function getOffice(s: Session, id: string): Promise<AdsOfficeReport> {
  const [r] = await db().select().from(T()).where(eq(T().id, id));
  if (!r || !can(s, "ads.analyze", { business: r.business })) throw new HttpError(404, "Отчёт не найден.");
  return r;
}

// ------------------------------------------------------------------ execution (worker)

type Ask = typeof askJson;
const setStage = (id: string, progress: number, stage: string, extra: Partial<typeof schema.adsOfficeReports.$inferInsert> = {}) =>
  db().update(T()).set({ progress, stage, ...extra }).where(eq(T().id, id));

async function call(ask: Ask, role: RoleKey, f: OfficeFacts, id: string, system: string, message: string, schemaJson: Record<string, unknown>) {
  const c = ROLE_CALL[role];
  return ask({
    agentKey: OFFICE_AGENT, tier: c.tier, feature: "ads", maxTokens: c.maxTokens, timeoutMs: c.timeoutMs, untrusted: true, ...(c.think ? {} : { effort: "low" as const }),
    system, messages: [{ role: "user", content: message }], entity: { type: "ads_office_report", id }, business: f.business, dataClasses: ["C1"],
    schema: schemaJson, logInput: { mode: "ads_office", role, business: f.business, from: f.period.from, to: f.period.to },
  });
}

function failedNote(role: RoleKey, e: unknown): ExpertNote {
  return { role, title: ROLE_TITLE[role], headline: "", findings: [], actions: [], questions: [], mode: "failed", costCents: 0, model: null, error: e instanceof Error ? e.message.slice(0, 300) : "ошибка" };
}

/** Runs one queued report. `ask` is the gateway call (a test passes a fake). Never throws for a model failure: the row says what happened. */
export async function executeOffice(id: string, o: { ask?: Ask; now?: () => Date } = {}): Promise<void> {
  const ask = o.ask ?? askJson;
  const now = o.now ?? (() => new Date());
  // claim: only a queued row runs (a second delivery of the job does nothing)
  const [row] = await db().update(T()).set({ status: "running", startedAt: now(), stage: "Эксперты читают цифры", progress: 5 }).where(and(eq(T().id, id), eq(T().status, "queued"))).returning();
  if (!row) return;
  const f = row.facts as unknown as OfficeFacts;
  const rules = ruleActions(f);
  let cost = 0;
  const runs: string[] = [];
  const finishRules = async (note: string, experts: ExpertNote[] = []) => {
    const rep = rulesReport(f, note);
    const v = verifyActions(rep.actions, f);
    await db().update(T()).set({ status: "done", progress: 100, stage: "Готово", mode: "rules", note, report: { ...rep, ...v } as unknown as Record<string, unknown>, experts: experts as unknown as Record<string, unknown>[], costCents: cost, aiRunIds: runs, finishedAt: now() }).where(eq(T().id, id));
  };
  try {
    // 1. four experts in parallel
    let refusal: string | null = null;
    const notes = await Promise.all(EXPERTS.map(async (role): Promise<ExpertNote> => {
      try {
        const r = await call(ask, role, f, id, systemFor(role, f), expertMessage(f, rules), EXPERT_SCHEMA);
        cost += r.costCents; runs.push(r.aiRunId);
        const out = ExpertOut.parse(JSON.parse(r.text || "{}"));
        return { role, title: ROLE_TITLE[role], ...out, mode: "ai", costCents: r.costCents, model: r.model };
      } catch (e) {
        if (e instanceof AiUnavailable) refusal = REFUSAL_TEXT[e.reason] ?? e.message;
        return failedNote(role, e);
      }
    }));
    const ok = notes.filter((n) => n.mode === "ai");
    if (!ok.length) return await finishRules(refusal ? `ИИ недоступен: ${refusal} Отчёт собран по правилам из тех же цифр.` : "Эксперты не ответили. Отчёт собран по правилам из тех же цифр.", notes);
    await setStage(id, 55, "Адвокат дьявола проверяет выводы", { experts: notes as unknown as Record<string, unknown>[], costCents: cost, aiRunIds: runs });

    // 2. devil's advocate
    let devil: ExpertNote | null = null;
    try {
      const r = await call(ask, "devil", f, id, devilSystem(f), devilMessage(f, ok), DEVIL_SCHEMA);
      cost += r.costCents; runs.push(r.aiRunId);
      const out = DevilOut.parse(JSON.parse(r.text || "{}"));
      devil = { role: "devil", title: ROLE_TITLE.devil, headline: out.headline, findings: [], actions: [], questions: out.questions, challenges: out.challenges, mode: "ai", costCents: r.costCents, model: r.model };
    } catch (e) { devil = failedNote("devil", e); }
    const all = [...notes, devil];
    await setStage(id, 75, "Руководитель офиса сводит отчёт", { experts: all as unknown as Record<string, unknown>[], costCents: cost, aiRunIds: runs });

    // 3. chief
    let report: OfficeReport;
    let note = "";
    try {
      const r = await call(ask, "chief", f, id, chiefSystem(f), chiefMessage(f, ok, devil?.mode === "ai" ? devil : null, rules), CHIEF_SCHEMA);
      cost += r.costCents; runs.push(r.aiRunId);
      const out = ChiefOut.parse(JSON.parse(r.text || "{}"));
      const actions: OfficeAction[] = out.actions.map((a, i) => ({ ...a, priority: i + 1 }));
      const v = verifyActions(actions, f);
      report = { summary: out.summary || ruleSummary(f), verdict: out.verdict, ...v, dataGaps: [...new Set([...f.data_quality.notes, ...out.dataGaps])], disagreements: out.disagreements, watch: out.watch };
      if (!v.actions.length) {
        // nothing the chief proposed is backed by the numbers: the rules' actions stand, the chief's text stays apart
        const rv = verifyActions(rules, f);
        report = { ...report, actions: rv.actions };
        note = "Действия руководителя не подтвердились цифрами: показаны действия по правилам.";
      }
    } catch (e) {
      const rv = verifyActions(rules, f);
      report = { summary: ruleSummary(f), verdict: "", actions: rv.actions, unverified: [], dataGaps: f.data_quality.notes, disagreements: [], watch: [] };
      note = `Сводка руководителя не получилась (${e instanceof AiUnavailable ? REFUSAL_TEXT[e.reason] ?? e.message : "ошибка ответа"}): ниже действия по правилам и мнения экспертов.`;
    }
    const failed = all.filter((n) => n.mode === "failed").map((n) => n.title);
    if (failed.length) note = [note, `Не ответили: ${failed.join(", ")}.`].filter(Boolean).join(" ");
    await db().update(T()).set({ status: "done", progress: 100, stage: "Готово", mode: "ai", note, report: report as unknown as Record<string, unknown>, experts: all as unknown as Record<string, unknown>[], costCents: cost, aiRunIds: runs, finishedAt: now() }).where(eq(T().id, id));
  } catch (e) {
    await db().update(T()).set({ status: "failed", stage: "Ошибка", error: e instanceof Error ? e.message.slice(0, 500) : "Ошибка", costCents: cost, aiRunIds: runs, finishedAt: now() }).where(eq(T().id, id));
  }
}

/** For the screen: «Цифры изменились» — a newer hash than the stored report's (the person may rerun). */
export async function currentHash(business: Business, p: string | undefined, today = ymd(new Date())): Promise<string> {
  return factsHash(await buildOfficeFacts(business, officePeriod(p, today).key, officeAsOf(today)));
}
