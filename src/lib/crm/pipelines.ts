/**
 * Воронки сделок из справочника (0028). Встроенные воронки панели берут подписи из словаря (`PIPELINES`, язык пользователя),
 * перенесённые (Bitrix) — названия этапов из источника. Сделка хранит `stage = "<ключ воронки>:<ключ этапа>"` и `pipeline_id`/`stage_key`.
 */
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { db, schema } from "../db";
import type { Business, StageSemantics } from "../db/schema";
import type { Tx } from "../mutate";
import { PIPELINES } from "./constants";

export type PipeStage = { key: string; label: string; slaDays?: number; semantics: StageSemantics; color?: string | null };
export type Pipe = { id: string | null; key: string; business: Business; label: string; source: string; stages: PipeStage[] };

type Reader = Pick<Tx, "select">;

/** Все воронки бизнесов: сначала встроенные, затем перенесённые (по `sort`). */
export async function loadPipelines(biz: Business[], q: Reader = db()): Promise<Pipe[]> {
  if (!biz.length) return [];
  const P = schema.pipelines, S = schema.pipelineStages;
  const rows = await q.select().from(P).where(inArray(P.business, biz)).orderBy(asc(P.sort), asc(P.key));
  const ids = rows.filter((r) => r.source !== "system").map((r) => r.id);
  const stages = ids.length ? await q.select().from(S).where(inArray(S.pipelineId, ids)).orderBy(asc(S.sort), asc(S.key)) : [];
  const sys: Pipe[] = PIPELINES.filter((p) => biz.includes(p.business)).map((p) => ({
    id: rows.find((r) => r.business === p.business && r.key === p.key)?.id ?? null, key: p.key, business: p.business, label: p.label, source: "system",
    stages: p.stages.map((s) => ({ key: s.key, label: s.label, slaDays: s.slaDays, semantics: "process" as const })),
  }));
  const ext: Pipe[] = rows.filter((r) => r.source !== "system").map((r) => ({
    id: r.id, key: r.key, business: r.business, label: r.name, source: r.source,
    stages: stages.filter((s) => s.pipelineId === r.id).map((s) => ({ key: s.key, label: s.name, semantics: s.semantics, color: s.color })),
  }));
  return [...sys, ...ext];
}

export async function loadPipeline(business: Business, key: string, q: Reader = db()): Promise<Pipe | null> {
  return (await loadPipelines([business], q)).find((p) => p.key === key) ?? null;
}

/** Этап `pk:sk` есть в воронке бизнеса и это рабочий этап (не «успешно»/«провалено» — их ставит исход сделки). */
export async function processStageOf(business: Business, stage: string, q: Reader = db()): Promise<{ pipe: Pipe; stage: PipeStage } | null> {
  const [pk, sk] = stage.split(":");
  if (!pk || !sk) return null;
  const pipe = await loadPipeline(business, pk, q);
  const st = pipe?.stages.find((s) => s.key === sk);
  return pipe && st && st.semantics === "process" ? { pipe, stage: st } : null;
}

/** `pipeline_id` и `stage_key` для строки `pk:sk` (null, если воронки нет в справочнике). */
export async function stageColumns(business: Business, stage: string, q: Reader = db()): Promise<{ pipelineId: string | null; stageKey: string | null }> {
  const [pk, sk] = stage.split(":");
  const [p] = await q.select({ id: schema.pipelines.id }).from(schema.pipelines).where(and(eq(schema.pipelines.business, business), eq(schema.pipelines.key, pk ?? "")));
  return { pipelineId: p?.id ?? null, stageKey: sk ?? null };
}

/** Подпись этапа по строке `pk:sk` с учётом перенесённых воронок. */
export async function stageLabelAsync(stage: string, business: Business, q: Reader = db()): Promise<string> {
  const [pk, sk] = stage.split(":");
  const pipe = await loadPipeline(business, pk ?? "", q);
  return pipe?.stages.find((s) => s.key === sk)?.label ?? stage;
}

export const isExternalPipe = (p: Pick<Pipe, "source">) => p.source !== "system";

/**
 * Вкладки доски сделок в том виде, как в источнике. Перенесённые воронки идут первыми: лиды первой вкладкой (как «Лиды»
 * в Bitrix), затем воронки сделок по порядку из Bitrix. Встроенная воронка без единой сделки скрыта, если без неё есть что
 * показать. Открывается по умолчанию первая воронка сделок источника (в Bitrix это «Шторы на заказ»), а не лиды.
 */
export async function boardPipelines(biz: Business[], q: Reader = db()): Promise<{ pipes: Pipe[]; defaultKey: string }> {
  const all = await loadPipelines(biz, q);
  if (!all.length) return { pipes: [], defaultKey: "" };
  const D = schema.deals;
  const pk = sql<string>`split_part(${D.stage}, ':', 1)`;
  const used = await q.select({ business: D.business, pk, n: sql<number>`count(*)::int`, open: sql<number>`count(*) filter (where ${D.status} = 'open')::int` }).from(D).where(inArray(D.business, biz)).groupBy(D.business, pk);
  const hasDeals = (p: Pipe) => used.some((u) => u.business === p.business && u.pk === p.key && u.n > 0);
  const hasOpen = (p: Pipe) => used.some((u) => u.business === p.business && u.pk === p.key && u.open > 0);
  const ext = all.filter((p) => p.source !== "system");
  const sys = all.filter((p) => p.source === "system" && hasDeals(p));
  const ordered = [...ext.filter((p) => p.key === LEADS_KEY), ...ext.filter((p) => p.key !== LEADS_KEY), ...sys];
  const pipes = ordered.length ? ordered : all;
  const pref = pipes.find((p) => p.source !== "system" && p.key !== LEADS_KEY) ?? pipes[0];
  // Пустая воронка по умолчанию выглядит как «всё пропало» (аудит w6): открываем первую, где есть открытые сделки.
  const def = hasOpen(pref) ? pref : [pref, ...pipes].find(hasOpen) ?? pref;
  return { pipes, defaultKey: def.key };
}

const LEADS_KEY = "leads";

/**
 * Этап для новой заявки (реклама, сайт). Когда у бизнеса есть перенесённые лиды, заявка встаёт на их первый рабочий этап
 * (в Bitrix — «Не обработан»), как это делал Bitrix; иначе — на встроенный этап.
 */
export async function newLeadStage(business: Business, q: Reader = db()): Promise<string> {
  const fallback = business === "homestory" ? "hs_sewing:lead" : "polar_sales:interest";
  const leads = (await loadPipelines([business], q)).find((p) => p.key === LEADS_KEY && p.source !== "system");
  const first = leads?.stages.find((s) => s.semantics === "process");
  return leads && first ? `${leads.key}:${first.key}` : fallback;
}
