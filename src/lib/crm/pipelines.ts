/**
 * Воронки сделок из справочника (0028). Встроенные воронки панели берут подписи из словаря (`PIPELINES`, язык пользователя),
 * перенесённые (Bitrix) — названия этапов из источника. Сделка хранит `stage = "<ключ воронки>:<ключ этапа>"` и `pipeline_id`/`stage_key`.
 */
import { and, asc, eq, inArray } from "drizzle-orm";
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
