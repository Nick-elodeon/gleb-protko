/**
 * SEO-аудит клиента: сохраняемый запуск (`seo_audit_runs`), один активный запуск на сайт (повторный клик возвращает его),
 * обход в воркере (`Q.seoAudit`, без очереди — в этом же процессе), отчёт и оценка считаются кодом (content-core),
 * сравнение с прошлым запуском, CSV, краткий итог, задачи на исправление (один раз на проверку: refKey).
 * Права: `seo.run` + бизнес из скоупа сессии. Текст сайта — недоверенные данные, в ИИ не передаётся.
 */
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { db, schema } from "../db";
import type { Business } from "../db/schema";
import type { Session } from "../auth";
import { UserError } from "../crm/errors";
import { createTaskOnce } from "../crm/tasks";
import { mutate, emit, withTx, userActor, SYSTEM } from "../mutate";
import { buildReport, diffReports, entryText, reportCsv, shareSummary, type Report, type ReportDiff } from "../content-core/seo-audit-report";
import type { SeoAuditResult } from "../content-core/seo-types";
import { failStuckRuns } from "../ads/stuck";
import { crawlSite, normalizeSeoAuditUrl, SeoAuditError, type CrawlDeps } from "./crawl";

const R = schema.seoAuditRuns;
export type SeoRun = typeof R.$inferSelect;
const ACTIVE = ["queued", "running"] as const;

export const SEO_ERROR_TEXT = {
  fail: "Не удалось проверить сайт. Данные не изменены; попробуйте ещё раз позже.",
} as const;

function scopeCheck(s: Pick<Session, "businesses">, business: Business) {
  if (!s.businesses.includes(business)) throw new UserError("Нет доступа к этому бренду.", 403);
}

export type StartSeoResult = { run: SeoRun; reused: boolean };
export type StartSeoOpts = { dispatch?: (runId: string) => Promise<void> };

/** Запускает аудит. Адрес проверяется сразу (понятная ошибка), активный запуск того же сайта возвращается без нового. */
export async function startSeoAudit(s: Pick<Session, "userId" | "businesses">, input: { business: Business; url: string }, opts: StartSeoOpts = {}): Promise<StartSeoResult> {
  scopeCheck(s, input.business);
  let url: string;
  try { url = normalizeSeoAuditUrl(input.url); } catch (e) { if (e instanceof SeoAuditError) throw new UserError(e.message, 422); throw e; }
  await failStuckRuns(); // зависший `running` не должен блокировать новый запуск
  const res = await withTx(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`seo:${input.business}:${url}`}))`);
    const [ex] = await tx.select().from(R).where(and(eq(R.business, input.business), eq(R.url, url), inArray(R.status, [...ACTIVE])));
    if (ex) return { run: ex, reused: true };
    const [prev] = await tx.select({ id: R.id }).from(R).where(and(eq(R.business, input.business), eq(R.url, url), eq(R.status, "done"))).orderBy(desc(R.createdAt)).limit(1);
    const [row] = await tx.insert(R).values({ business: input.business, url, status: "queued", progress: 0, previousRunId: prev?.id ?? null, createdBy: s.userId }).returning();
    await mutate(tx, { entityType: "seo_audit_run", entityId: row.id, action: "create", actor: userActor(s.userId), changes: { сайт: [null, url] } });
    return { run: row, reused: false };
  });
  if (!res.reused) await (opts.dispatch ?? defaultDispatch)(res.run.id);
  return res;
}

async function defaultDispatch(runId: string) {
  try {
    const { enqueue, Q } = await import("../queue");
    await enqueue(Q.seoAudit, { runId }, { singletonKey: `seo-audit:${runId}` });
  } catch {
    void executeSeoAudit(runId).catch((e) => console.error("[seo-audit]", (e as Error).message));
  }
}

const load = async (id: string) => { const [r] = await db().select().from(R).where(eq(R.id, id)); if (!r) throw new UserError("Запуск не найден.", 409); return r; };

/** Обход. Безопасно вызывать повторно: берёт только «в очереди». `deps` — подмена сети в тестах. */
export async function executeSeoAudit(runId: string, opts: { deps?: CrawlDeps; maxPages?: number; maxDurationMs?: number } = {}): Promise<SeoRun> {
  const claimed = await db().update(R).set({ status: "running", progress: 2 }).where(and(eq(R.id, runId), eq(R.status, "queued"))).returning();
  if (!claimed[0]) return load(runId);
  const run = claimed[0];
  const max = opts.maxPages ?? 50;
  try {
    const result = await crawlSite(run.url, {
      deps: opts.deps, maxPages: opts.maxPages, maxDurationMs: opts.maxDurationMs,
      onProgress: async (n) => { await db().update(R).set({ progress: Math.min(95, 5 + Math.round((n / max) * 90)) }).where(and(eq(R.id, runId), eq(R.status, "running"))); },
      isCancelled: async () => (await load(runId)).status === "cancelled",
    });
    if ((await load(runId)).status === "cancelled") return load(runId);
    const report = buildReport(result);
    const failed = result.coverage.reason === "robots-unavailable" && !result.pages.length;
    await withTx(async (tx) => {
      const [upd] = await tx.update(R).set({
        status: failed ? "failed" : "done", progress: 100, result: result as never, report: report as never, score: failed ? null : report.score,
        error: failed ? "Не удалось прочитать robots.txt сайта, обход остановлен. Проверьте доступность сайта и попробуйте ещё раз." : null, finishedAt: new Date(),
      }).where(and(eq(R.id, runId), eq(R.status, "running"))).returning();
      if (!upd) return;
      await emit(tx, "seo.audit_finished", { entity: { type: "seo_audit_run", id: runId }, business: run.business, data: { runId, score: upd.score, findings: result.findings.length }, dedupeKey: `seo.audit_finished:${runId}` });
    });
  } catch (e) {
    const text = e instanceof SeoAuditError ? e.message : SEO_ERROR_TEXT.fail;
    await db().update(R).set({ status: "failed", error: text, finishedAt: new Date() }).where(and(eq(R.id, runId), eq(R.status, "running")));
    if (!(e instanceof SeoAuditError)) console.error("[seo-audit]", (e as Error).message);
  }
  return load(runId);
}

export async function cancelSeoAudit(s: Pick<Session, "userId" | "businesses">, runId: string): Promise<SeoRun> {
  const run = await load(runId);
  if (run.business) scopeCheck(s, run.business);
  if (!(ACTIVE as readonly string[]).includes(run.status)) return run;
  await db().update(R).set({ status: "cancelled", finishedAt: new Date() }).where(and(eq(R.id, runId), inArray(R.status, [...ACTIVE])));
  return load(runId);
}

export async function getSeoRun(s: Pick<Session, "businesses">, runId: string): Promise<SeoRun | null> {
  const [r] = await db().select().from(R).where(eq(R.id, runId));
  if (!r || (r.business && !s.businesses.includes(r.business))) return null;
  return r;
}

export async function listSeoRuns(s: Pick<Session, "businesses">, business?: Business | null, limit = 20): Promise<SeoRun[]> {
  const biz = business ? (s.businesses.includes(business) ? [business] : []) : s.businesses;
  if (!biz.length) return [];
  return db().select().from(R).where(inArray(R.business, biz)).orderBy(desc(R.createdAt)).limit(Math.min(limit, 100));
}

export type SeoView = { run: SeoRun; report: Report | null; result: SeoAuditResult | null; diff: ReportDiff | null; history: { id: string; createdAt: string; score: number }[] };

/** Запуск + отчёт + сравнение с предыдущим завершённым + точки для спарклайна. */
export async function seoView(s: Pick<Session, "businesses">, runId: string): Promise<SeoView | null> {
  const run = await getSeoRun(s, runId);
  if (!run) return null;
  const report = (run.report as Report | null) ?? null;
  let diff: ReportDiff | null = null;
  if (report && run.previousRunId) {
    const prev = await getSeoRun(s, run.previousRunId);
    if (prev?.report) diff = diffReports(prev.report as unknown as Report, report);
  }
  const hist = run.business ? await db().select({ id: R.id, createdAt: R.createdAt, score: R.score }).from(R).where(and(eq(R.business, run.business), eq(R.url, run.url), eq(R.status, "done"))).orderBy(R.createdAt).limit(30) : [];
  return { run, report, result: (run.result as SeoAuditResult | null) ?? null, diff, history: hist.filter((h) => h.score !== null).map((h) => ({ id: h.id, createdAt: h.createdAt.toISOString(), score: h.score as number })) };
}

export async function seoCsv(s: Pick<Session, "businesses">, runId: string): Promise<string> {
  const v = await seoView(s, runId);
  if (!v?.result) throw new UserError("Отчёта ещё нет.", 409);
  return reportCsv(v.result, "ru");
}

export async function seoSummary(s: Pick<Session, "businesses">, runId: string): Promise<string> {
  const v = await seoView(s, runId);
  if (!v?.report || !v.run.finishedAt) throw new UserError("Отчёта ещё нет.", 409);
  return shareSummary({ host: new URL(v.run.url).host, report: v.report, pagesChecked: v.result?.pages.length ?? 0, locale: "ru", diff: v.diff, date: v.run.finishedAt });
}

/** Задачи на исправление из «что делать сначала» (до 5). Повторный вызов новых задач не создаёт (refKey). */
export async function createSeoTasks(s: Pick<Session, "userId" | "businesses">, runId: string, opts: { codes?: string[]; limit?: number } = {}): Promise<{ created: number; existing: number }> {
  const run = await getSeoRun(s, runId);
  if (!run || run.status !== "done" || !run.report) throw new UserError("Отчёт ещё не готов.", 409);
  const report = run.report as unknown as Report;
  const pick = report.checks.filter((c) => (opts.codes ? opts.codes.includes(c.code) : report.actions.some((a) => a.code === c.code))).slice(0, opts.limit ?? 5);
  const host = new URL(run.url).host;
  let created = 0, existing = 0;
  await withTx(async (tx) => {
    for (const c of pick) {
      const refKey = `seo:${run.business}:${host}:${c.code}`;
      const t = entryText(c.code, "ru");
      const made = await createTaskOnce(tx, {
        title: `SEO ${host}: ${t.title}`.slice(0, 300),
        description: `${t.why}\n\nЧто сделать: ${t.how}\n\nСтраниц затронуто: ${c.count}${c.urls.length ? `\n${c.urls.slice(0, 5).join("\n")}` : ""}\n\nОтчёт: /content/seo?run=${run.id}`,
        business: run.business, priority: c.severity === "critical" ? "high" : "normal", refKey, subjectType: "seo_audit_run", subjectId: run.id, labels: ["seo"],
      }, userActor(s.userId));
      if (made) created++; else existing++;
    }
  });
  void SYSTEM;
  return { created, existing };
}
