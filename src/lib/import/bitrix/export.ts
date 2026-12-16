/**
 * Выгрузка из Bitrix24 по вебхуку (0059): прогон = строка `bitrix_export_runs`. Виды идут по порядку `SOURCES`, каждый — страница за страницей;
 * после КАЖДОЙ страницы (и её товарных строк и файлов) курсор и счётчики сохраняются, поэтому остановленный прогон (лимит Битрикса, деплой,
 * отмена, сбой) продолжается с того же места. Страницы кладёт ТОТ ЖЕ импортёр (`importBitrixBatch`), что и сборщик в браузере: повтор —
 * по `external_refs.hash`, без событий, правил, уведомлений и ИИ. Файлы — через `importBitrixFile` (тот же приватный `att/…`).
 * Читаем Bitrix24 и только читаем: список методов зашит в `rest.ts`.
 */
import { and, desc, eq, inArray } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { BitrixExportError, BitrixExportRun, BitrixKindCount } from "@/lib/db/schema";
import { mutate, userActor, withTx } from "@/lib/mutate";
import { t } from "@/i18n";
import { MAX_FILE_BYTES, type BitrixKind } from "./protocol";
import { FieldsFirstError, importBitrixBatch } from "./importer";
import { NoOwnerError, importBitrixFile, importedFileIds } from "./files";
import { sourcesFor, type Ctx, type FileJob, type Page, type State } from "./collect";
import { BitrixAuthError, BitrixError, BitrixLimitError, BitrixRest, BitrixScopeError, type RestOptions } from "./rest";
import { readWebhook } from "./webhook";

const R = () => schema.bitrixExportRuns;
export const SLICE_MS = 10 * 60_000;
const ERR_CAP = 100;
const MAX_FAILS = 5;

export class ActiveRunError extends Error {
  constructor(public runId: string) { super("active_run"); }
}

export type CreateRunInput = { mode: "full" | "delta"; since?: string | null; withFiles?: boolean; userId: string };

const DAY = /^\d{4}-\d{2}-\d{2}$/;
export const isDay = (v: unknown): v is string => typeof v === "string" && DAY.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`));

/** Новый прогон. Одновременно идёт один: пока есть незавершённый, отвечаем его номером. */
export async function createRun(i: CreateRunInput): Promise<BitrixExportRun> {
  if (i.mode === "delta" && !isDay(i.since)) throw new Error("bad_since");
  const [open] = await db().select({ id: R().id }).from(R()).where(inArray(R().status, ["queued", "running"])).limit(1);
  if (open) throw new ActiveRunError(open.id);
  const [run] = await db().insert(R()).values({ mode: i.mode, sinceDay: i.mode === "delta" ? i.since! : null, withFiles: i.withFiles ?? true, startedBy: i.userId }).returning();
  return run;
}

/** Отмена: идущий прогон остановится после текущей страницы; ждущий в очереди отменяется сразу. */
export async function cancelRun(runId: string): Promise<BitrixExportRun | null> {
  const [run] = await db().select().from(R()).where(eq(R().id, runId));
  if (!run || !["queued", "running"].includes(run.status)) return run ?? null;
  const [r] = await db().update(R()).set(run.status === "queued" ? { status: "cancelled", cancelRequested: true, finishedAt: new Date() } : { cancelRequested: true }).where(eq(R().id, runId)).returning();
  return r;
}

/** Последний прогон (для страницы). */
export async function latestRun(): Promise<BitrixExportRun | null> {
  const [r] = await db().select().from(R()).orderBy(desc(R().createdAt)).limit(1);
  return r ?? null;
}

/** Последний законченный прогон: от него считаем «с какой даты выгружать изменения». */
export async function lastDoneRun(): Promise<BitrixExportRun | null> {
  const [r] = await db().select().from(R()).where(eq(R().status, "done")).orderBy(desc(R().finishedAt)).limit(1);
  return r ?? null;
}

/** Прогон, который встал: `running`, а сердцебиения нет дольше двух минут (воркер перезапущен). Его можно продолжить. */
export const isStale = (r: Pick<BitrixExportRun, "status" | "heartbeatAt" | "createdAt">, now = Date.now()) =>
  r.status === "running" && now - (r.heartbeatAt ?? r.createdAt).getTime() > 2 * 60_000;

type Deps = { rest?: BitrixRest; budgetMs?: number; now?: () => number; /** для тестов: свой fetch и ожидание клиента вебхука */ net?: Pick<RestOptions, "fetch" | "sleep" | "minIntervalMs"> };
export type SliceResult = { more: boolean; status: BitrixExportRun["status"]; delayMs?: number };

/** Один отрезок работы прогона (до `budgetMs`); `more` — воркер ставит продолжение в очередь. */
export async function runBitrixExport(runId: string, deps: Deps = {}): Promise<SliceResult> {
  const now = deps.now ?? Date.now;
  const t0 = now();
  const budget = deps.budgetMs ?? SLICE_MS;
  const [run0] = await db().select().from(R()).where(eq(R().id, runId));
  if (!run0) return { more: false, status: "failed" };
  if (["done", "failed", "cancelled"].includes(run0.status)) return { more: false, status: run0.status };
  if (run0.cancelRequested) return finish(run0, "cancelled");

  let rest = deps.rest;
  if (!rest) {
    let hook;
    try { hook = await readWebhook(); } catch { return fail(run0, "unreadable", t("migration.err.hookUnreadable")); }
    if (!hook) return fail(run0, "no_webhook", t("migration.err.notConnected"));
    rest = new BitrixRest({ base: hook.base, ...deps.net });
  }
  const startRequests = rest.requests;
  const ctx: Ctx = { rest, mode: run0.mode, since: run0.sinceDay, withFiles: run0.withFiles, labels: new Map() };
  const sources = sourcesFor(run0.mode);

  const counts: Record<string, BitrixKindCount> = structuredClone(run0.counts ?? {});
  const errors: BitrixExportError[] = [...(run0.errors ?? [])];
  const stepErrors: Record<string, string> = { ...(run0.stepErrors ?? {}) };
  let step = run0.cursor.step ?? 0;
  let state: State | null | undefined = run0.cursor.state ?? undefined;
  let fails = run0.cursor.fails ?? 0;
  if (run0.status === "queued") await db().update(R()).set({ status: "running", startedAt: new Date(), heartbeatAt: new Date() }).where(eq(R().id, runId));

  const bump = (kind: string, d: Partial<BitrixKindCount>) => {
    const c = (counts[kind] ??= { received: 0, saved: 0, skipped: 0, failed: 0 });
    c.received += d.received ?? 0; c.saved += d.saved ?? 0; c.skipped += d.skipped ?? 0; c.failed += d.failed ?? 0;
    if (d.total !== undefined) c.total = d.total;
  };
  const addError = (e: BitrixExportError) => { if (errors.length < ERR_CAP) errors.push(e); };
  const save = (extra: Partial<typeof schema.bitrixExportRuns.$inferInsert> = {}) => db().update(R()).set({
    cursor: { step, state: state ?? null, fails }, counts, errors, stepErrors, requests: run0.requests + (rest!.requests - startRequests), heartbeatAt: new Date(), ...extra,
  }).where(eq(R().id, runId));

  while (step < sources.length) {
    const [cur] = await db().select({ cancel: R().cancelRequested }).from(R()).where(eq(R().id, runId));
    if (cur?.cancel) { await save(); return finish({ ...run0, counts, errors }, "cancelled"); }
    if (now() - t0 > budget) { await save(); return { more: true, status: "running" }; }
    const src = sources[step];
    let page: Page;
    try {
      page = await src.page(ctx, state ?? undefined);
    } catch (e) {
      if (e instanceof BitrixAuthError) { await save(); return fail({ id: run0.id, errors }, e.code, e.message); }
      if (e instanceof BitrixScopeError || (e instanceof BitrixError && !["network", "server"].includes(e.code) && !(e instanceof BitrixLimitError))) {
        // вид недоступен вебхуку (нет права, метод не отвечает): записываем причину и идём дальше
        stepErrors[src.kind] = e instanceof Error ? e.message : String(e);
        step++; state = undefined; await save(); continue;
      }
      // лимит или сеть: пауза, продолжим с этого же места
      fails++;
      if (fails >= MAX_FAILS) { await save(); return fail({ id: run0.id, errors }, "unavailable", t("migration.err.unavailable")); }
      await save();
      return { more: true, status: "running", delayMs: e instanceof BitrixLimitError ? 60_000 : 120_000 };
    }

    try {
      if (page.items.length) bump(src.kind, await store(src.kind, page.items, addError));
      // «всего» знает только первая страница вида (дальше Битрикс его не считает)
      if (!state && page.total !== undefined) bump(src.kind, { total: page.total });
      for (const c of page.companions ?? []) if (c.items.length) bump(c.kind, await store(c.kind, c.items, addError));
      if (page.files?.length) await transferFiles(rest, run0.startedBy, page.files, (d) => bump("files", d), addError);
    } catch (e) {
      if (e instanceof FieldsFirstError) {
        stepErrors[src.kind] = t("orders.bitrix.api.fieldsFirst");
        step++; state = undefined; await save(); continue;
      }
      if (e instanceof BitrixAuthError) { await save(); return fail({ id: run0.id, errors }, e.code, e.message); }
      if (e instanceof BitrixLimitError || (e instanceof BitrixError && ["network", "server"].includes(e.code))) {
        fails++;
        if (fails >= MAX_FAILS) { await save(); return fail({ id: run0.id, errors }, "unavailable", t("migration.err.unavailable")); }
        await save();
        return { more: true, status: "running", delayMs: e instanceof BitrixLimitError ? 60_000 : 120_000 };
      }
      throw e;
    }
    fails = 0;
    if (page.next) state = page.next; else { step++; state = undefined; }
    await save();
  }
  await save();
  return finish({ ...run0, counts, errors }, "done");
}

/** Страница вида → импортёр; ошибки записей — в журнал прогона (без текста исходных данных). */
async function store(kind: BitrixKind, items: unknown[], addError: (e: BitrixExportError) => void): Promise<BitrixKindCount> {
  const r = await importBitrixBatch(kind, items as Record<string, unknown>[]);
  for (const e of r.errors) addError({ kind, id: e.id, code: e.code });
  return { received: items.length, saved: r.saved, skipped: r.skipped, failed: r.failed };
}

/** Файлы страницы: уже перенесённые пропускаем, остальные скачиваем (диск — `disk.file.get`) и кладём в «Файлы» карточки. */
async function transferFiles(rest: BitrixRest, userId: string | null, jobs: FileJob[], add: (d: Partial<BitrixKindCount>) => void, addError: (e: BitrixExportError) => void) {
  const uniq = [...new Map(jobs.map((j) => [j.fileId, j])).values()];
  const have = new Set(await importedFileIds(uniq.map((j) => j.fileId)));
  let diskBlocked = false;
  for (const job of uniq) {
    add({ received: 1 });
    if (have.has(job.fileId)) { add({ skipped: 1 }); continue; }
    try {
      let url = job.url, name = job.name;
      if (job.diskId) {
        if (diskBlocked) throw new BitrixScopeError("disk.file.get");
        const d = await rest.call<{ DOWNLOAD_URL?: string; NAME?: string; SIZE?: string | number }>("disk.file.get", { id: job.diskId });
        if (Number(d.result?.SIZE) > MAX_FILE_BYTES) throw new BitrixError("too_big", "Файл больше 50 МБ.");
        url = d.result?.DOWNLOAD_URL; name = name ?? d.result?.NAME;
      }
      if (!url) throw new BitrixError("no_url", "Нет ссылки на файл.");
      const f = await rest.download(url, MAX_FILE_BYTES);
      const r = await importBitrixFile(userId ?? "", { ownerKind: job.ownerKind, ownerExternalId: job.ownerExternalId, fileId: job.fileId, name: name ?? f.name, mime: f.mime, label: job.label, buf: f.buf });
      add(r.status === "saved" ? { saved: 1 } : { skipped: 1 });
    } catch (e) {
      if (e instanceof BitrixAuthError || e instanceof BitrixLimitError) throw e;
      if (e instanceof BitrixScopeError) diskBlocked = true;
      const code = e instanceof NoOwnerError ? "no_owner" : e instanceof BitrixError ? e.code : "bad_file";
      add({ failed: 1 });
      addError({ kind: "files", id: job.fileId, code });
    }
  }
}

async function finish(run: Pick<BitrixExportRun, "id" | "counts" | "errors" | "startedBy" | "mode" | "sinceDay">, status: "done" | "cancelled"): Promise<SliceResult> {
  await db().update(R()).set({ status, finishedAt: new Date(), heartbeatAt: new Date() }).where(eq(R().id, run.id));
  // аудит: кто и сколько перенёс (без события: на импорт ничего не срабатывает)
  const changes: Record<string, [unknown, unknown]> = {};
  for (const [k, c] of Object.entries(run.counts ?? {})) changes[k] = [null, { received: c.received, saved: c.saved, skipped: c.skipped, failed: c.failed }];
  if (Object.keys(changes).length) {
    await withTx((tx) => mutate(tx, { entityType: "import", entityId: "bitrix", actor: userActor(run.startedBy), action: "create", changes: { run: [null, { id: run.id, mode: run.mode, since: run.sinceDay, status }], ...changes } }));
  }
  return { more: false, status };
}

async function fail(run: Pick<BitrixExportRun, "id" | "errors">, code: string, message: string): Promise<SliceResult> {
  const errors = [...(run.errors ?? []), { kind: "run", code, detail: message.slice(0, 300) }].slice(-ERR_CAP);
  await db().update(R()).set({ status: "failed", errors, finishedAt: new Date(), heartbeatAt: new Date() }).where(eq(R().id, run.id));
  return { more: false, status: "failed" };
}

// ------------------------------------------------------------------ для страницы

export type RunView = {
  id: string; mode: "full" | "delta"; sinceDay: string | null; withFiles: boolean; status: BitrixExportRun["status"]; stale: boolean; cancelRequested: boolean;
  counts: Record<string, BitrixKindCount>; errors: BitrixExportError[]; stepErrors: Record<string, string>; requests: number;
  createdAt: string; startedAt: string | null; finishedAt: string | null; heartbeatAt: string | null; step: number; steps: number;
};

export function runView(r: BitrixExportRun): RunView {
  return {
    id: r.id, mode: r.mode, sinceDay: r.sinceDay, withFiles: r.withFiles, status: r.status, stale: isStale(r), cancelRequested: r.cancelRequested,
    counts: r.counts, errors: (r.errors ?? []).slice(0, 50), stepErrors: r.stepErrors ?? {}, requests: r.requests,
    createdAt: r.createdAt.toISOString(), startedAt: r.startedAt?.toISOString() ?? null, finishedAt: r.finishedAt?.toISOString() ?? null, heartbeatAt: r.heartbeatAt?.toISOString() ?? null,
    step: r.cursor?.step ?? 0, steps: sourcesFor(r.mode).length,
  };
}

/** Прогон, который встал, продолжается тем же отрезком (воркер подхватит с курсора). */
export async function touchRun(runId: string): Promise<void> {
  await db().update(R()).set({ heartbeatAt: new Date() }).where(and(eq(R().id, runId), eq(R().status, "running")));
}

