/**
 * Единый журнал «Что сделал ИИ» (03-spec §7.6, волна 1, только чтение): решения (`approvals`), запуски правил (`automation_runs`),
 * действия в рекламе (`ads_actions`) и вызовы модели (`ai_runs`). У каждой строки метка источника (ИИ / правило / человек),
 * время и `ExecState`. Слов про отмену здесь нет: возврат обещаем только там, где его даёт `ExecState` (окно отмены, откат рекламы).
 * Без миграции: схему ни одна из таблиц не меняет.
 */
import { and, desc, eq, gte, inArray, lt, ne, sql } from "drizzle-orm";
import { db, schema } from "../db";
import type { ExecState } from "../contracts";
import { execState } from "../approvals/exec-state";
import { catalogByKey } from "./catalog";
import { entityHref } from "./journal";
import { agentTitle } from "../ai/agent-titles";
import { getAgent } from "../ai/define-agent";
import { REFUSAL_TEXT } from "../ai";
import { runErrorText } from "../ai/run-error";
import { t } from "@/i18n";

import type { JournalSource } from "./journal-source";
export { SOURCE_WORD, type JournalSource } from "./journal-source";
export type UnionOrigin = "approval" | "run" | "ads" | "ai_run" | "audit";

export type UnionEntry = {
  /** `<origin>:<id>`: уникален среди всех источников. */
  id: string;
  origin: UnionOrigin;
  at: Date;
  source: JournalSource;
  /** Имя сотрудника для `human`, иначе null. */
  actor: string | null;
  title: string;
  /** Состояние выполнения; null, пока идёт или это не действие. */
  exec: { state: ExecState; text: string } | null;
  /** Короткая причина или пояснение. */
  note: string | null;
  href: string | null;
  /** Окно отмены уровня 4 (S4): кнопка «Отменить» есть только пока оно открыто. */
  undo?: { runId: string } | { proposalId: string } | null;
};

export type UnionFilter = { from?: Date; to?: Date; limit?: number };

const TZ = "Europe/Riga";
const hm = (d: Date) => new Intl.DateTimeFormat("ru-RU", { timeZone: TZ, hour: "2-digit", minute: "2-digit" }).format(d);

/** Свежее сверху; при равном времени порядок стабилен по источнику и id. */
export function sortUnion(rows: UnionEntry[]): UnionEntry[] {
  return [...rows].sort((a, b) => b.at.getTime() - a.at.getTime() || a.origin.localeCompare(b.origin) || a.id.localeCompare(b.id));
}

// ---- чистые преобразователи строк базы (проверяются тестом без БД)

type ApprovalRow = typeof schema.approvals.$inferSelect;
export function fromApproval(a: ApprovalRow, deciderName: string | null, now = new Date()): UnionEntry | null {
  if (a.status === "pending") return null;
  const view = execState({
    kind: a.kind, status: a.status, decidedAt: a.decidedAt, undoUntil: a.undoUntil, executedAt: a.executedAt, execError: a.execError,
    closedReason: a.closedReason, rejectReason: a.rejectReason, reversible: a.reversible === "yes",
  }, now);
  const human = !!a.decidedBy && a.decidedVia !== "system";
  return {
    id: `approval:${a.id}`, origin: "approval", at: a.decidedAt ?? a.createdAt,
    // решает человек; без решающего (истекло, устарело) — тот, кто предложил: ИИ или правило
    source: human ? "human" : a.aiRunId ? "ai" : "rule",
    actor: human ? deciderName : null,
    title: a.title, exec: view ? { state: view.state, text: view.text } : null,
    note: a.comment?.trim() || a.closedReason?.trim() || null,
    href: `/decisions?open=${a.id}`,
  };
}

type RunRow = typeof schema.automationRuns.$inferSelect;
export function fromRun(r: RunRow, now = new Date()): UnionEntry | null {
  // запуск, который ждёт решения или привёл к решению, показывает строка решения
  if (r.approvalId) return null;
  const at = r.finishedAt ?? r.startedAt;
  let exec: UnionEntry["exec"] = null;
  const undoOpen = r.status === "succeeded" && !!r.undoUntil && r.undoUntil > now;
  if (undoOpen) exec = { state: "undo_window", text: `Сообщение уйдёт в ${hm(r.undoUntil!)} — до этого можно отменить` };
  else if (r.status === "succeeded") exec = { state: "done", text: `Сделано ${hm(at)}` };
  else if (r.status === "failed") exec = { state: "failed", text: `Не удалось${r.error ? `: ${r.error.slice(0, 160)}` : ""}. Ничего не выполнено` };
  else if (r.status === "cancelled") exec = { state: "cancelled", text: `Отменено в ${hm(at)} — ничего не сделано` };
  return {
    id: `run:${r.id}`, origin: "run", at, source: r.aiRunId ? "ai" : "rule", actor: null,
    title: catalogByKey(r.ruleKey)?.title ?? r.ruleKey, exec,
    note: r.status === "skipped" ? r.reason ?? "Пропущено" : r.status === "running" || r.status === "pending" || r.status === "waiting" ? "Ещё не закончено" : r.reason,
    href: entityHref(r.entityType, r.entityId)?.href ?? null,
    undo: undoOpen ? { runId: r.id } : null,
  };
}

type ProposalRow = typeof schema.aiProposals.$inferSelect;
/** Предложение ИИ уровня 4 (сам, с окном отмены) или итог тени; остальные предложения видны строками решений. */
export function fromProposal(p: ProposalRow, now = new Date()): UnionEntry | null {
  if (p.approvalId || p.source === "rule") return null;
  if (p.status !== "executing" && p.status !== "done" && p.status !== "cancelled") return null;
  if (p.status === "cancelled" && p.blockedReason !== "Отменено в окне отмены") return null;
  const at = p.executedAt ?? p.createdAt;
  const open = p.status === "executing" && !!p.undoUntil && p.undoUntil > now;
  const exec: UnionEntry["exec"] = open ? { state: "undo_window", text: `Выполнится в ${hm(p.undoUntil!)} — до этого можно отменить` }
    : p.status === "cancelled" ? { state: "cancelled", text: "Отменено — ничего не сделано" } : { state: "done", text: `Сделано ${hm(at)}` };
  const title = String((p.payload as { title?: unknown }).title ?? p.fn);
  return { id: `proposal:${p.id}`, origin: "ai_run", at, source: "ai", actor: null, title, exec, note: null, href: null, undo: open ? { proposalId: p.id } : null };
}

type AdsRow = typeof schema.adsActions.$inferSelect;
const ADS_KIND: Record<string, string> = { pause: "Пауза", resume: "Включение", budget: "Смена бюджета" };
export function fromAds(x: AdsRow): UnionEntry {
  const at = x.executedAt ?? x.sentAt ?? x.createdAt;
  const word = ADS_KIND[x.kind as string] ?? "Действие в рекламе";
  let exec: UnionEntry["exec"];
  switch (x.status) {
    case "ok": exec = { state: "done", text: `Сделано ${hm(at)}` }; break;
    case "reverted": exec = { state: "cancelled", text: "Возвращено как было" }; break;
    case "cancelled": exec = { state: "cancelled", text: "Отменено — в кабинет ничего не ушло" }; break;
    case "failed": exec = { state: "failed", text: `Не удалось${x.errorRedacted ? `: ${x.errorRedacted.slice(0, 160)}` : ""}. В кабинете без изменений` }; break;
    case "unknown": exec = { state: "failed", text: "Неясно, дошло ли до кабинета: проверьте в Ads Manager" }; break;
    default: exec = { state: "scheduled", text: "В очереди: уйдёт в кабинет в ближайшую минуту" };
  }
  const human = x.initiator === "user";
  return {
    id: `ads:${x.id}`, origin: "ads", at, source: human ? "human" : x.model ? "ai" : "rule", actor: null,
    title: `${word}: ${x.targetLevel} ${x.targetExternalId}`, exec, note: null, href: "/ads",
  };
}

type AiRunRow = typeof schema.aiRuns.$inferSelect;
export function fromAiRun(r: AiRunRow): UnionEntry {
  const at = r.finishedAt ?? r.createdAt;
  const human = r.mode === "human";
  let exec: UnionEntry["exec"] = null;
  if (r.status === "succeeded" || r.status === "manual_done") exec = { state: "done", text: human ? `Сделано человеком ${hm(at)}` : `Подготовлено ${hm(at)}` };
  else if (r.status === "failed") exec = { state: "failed", text: runErrorText({ status: r.status, error: r.error ?? "failed", issues: r.issues, reason: r.reason }, getAgent(r.agentKey)?.manualStep !== false).text ?? "" };
  else if (r.status === "cancelled") exec = { state: "cancelled", text: `Отменено в ${hm(at)}` };
  else if (r.status === "manual_pending") exec = { state: "needs_manual", text: "Нужен ваш шаг: ИИ не подключён или недоступен" };
  return {
    id: `ai_run:${r.id}`, origin: "ai_run", at, source: human ? "human" : "ai", actor: null,
    // the agent's NAME («Утренняя сводка»), never its key; the reason in words, never its code
    title: t("autopilot.journal.aiTitle", { name: agentTitle(r.agentKey) }), exec, note: r.reason ? REFUSAL_TEXT[r.reason as keyof typeof REFUSAL_TEXT] ?? null : null, href: null,
  };
}

// ---- действия людей (журнал изменений CRM): отдельный фильтр «Люди», с ИИ не смешивается
const ENTITY_WORD: Record<string, string> = { contact: "Клиент", deal: "Сделка", order: "Заказ", task: "Задача", booking: "Запись", payment: "Платёж", quote: "КП", pass: "Абонемент", conversation: "Переписка", post: "Пост", invoice: "Счёт", expense: "Расход" };
const AUDIT_WORD: Record<string, string> = { create: "создан(а)", update: "изменён(а)", status: "новый этап", delete: "удалён(а)", undo: "отмена действия", role_change: "изменена роль" };
type AuditRow = typeof schema.auditLog.$inferSelect;
export function fromAudit(a: AuditRow, userName: string | null): UnionEntry | null {
  if (a.actorKind !== "user" || !AUDIT_WORD[a.action]) return null;
  const word = ENTITY_WORD[a.entityType];
  if (!word) return null;
  return {
    id: `audit:${a.id}`, origin: "audit", at: a.createdAt, source: "human", actor: userName,
    title: `${word}: ${AUDIT_WORD[a.action]}`, exec: null, note: null, href: entityHref(a.entityType, a.entityId)?.href ?? null,
  };
}

/** Одинаковые строки подряд (тот же источник, имя, название и итог, с разницей до двух минут) — одна запись: один и тот же вызов не пишется дважды. */
export function dedupeUnion(rows: UnionEntry[]): UnionEntry[] {
  const out: UnionEntry[] = [];
  const last = new Map<string, number>();
  for (const r of sortUnion(rows)) {
    const key = [r.source, r.actor ?? "", r.title, r.exec?.state ?? "", r.note ?? "", r.href ?? ""].join("|");
    const prev = last.get(key);
    if (prev !== undefined && Math.abs(prev - r.at.getTime()) < 120_000) continue;
    last.set(key, r.at.getTime());
    out.push(r);
  }
  return out;
}

/** Собрать вместе, упорядочить, обрезать. Дубли (вызов модели, описанный решением или запуском) снимает `journalUnion` до вызова. */
export function mergeUnion(parts: { approvals: UnionEntry[]; runs: UnionEntry[]; ads: UnionEntry[]; aiRuns: UnionEntry[]; people?: UnionEntry[] }, limit = 100): UnionEntry[] {
  return dedupeUnion([...parts.approvals, ...parts.runs, ...parts.ads, ...parts.aiRuns, ...(parts.people ?? [])]).slice(0, limit);
}

export async function journalUnion(f: UnionFilter = {}, now = new Date()): Promise<UnionEntry[]> {
  const limit = Math.min(f.limit ?? 100, 300);
  const from = f.from ?? new Date(now.getTime() - 7 * 86_400_000);
  const a = schema.approvals, r = schema.automationRuns, x = schema.adsActions, ai = schema.aiRuns, u = schema.users;
  const pr = schema.aiProposals;
  const au = schema.auditLog;
  const [apr, runs, ads, aiRows, props, audits] = await Promise.all([
    db().select({ a, name: u.name }).from(a).leftJoin(u, eq(u.id, a.decidedBy))
      .where(and(ne(a.status, "pending"), gte(a.createdAt, from), f.to ? lt(a.createdAt, f.to) : undefined)).orderBy(desc(a.createdAt)).limit(limit),
    db().select().from(r).where(and(gte(r.startedAt, from), f.to ? lt(r.startedAt, f.to) : undefined)).orderBy(desc(r.startedAt)).limit(limit),
    db().select().from(x).where(and(gte(x.createdAt, from), f.to ? lt(x.createdAt, f.to) : undefined)).orderBy(desc(x.createdAt)).limit(limit),
    db().select().from(ai).where(and(gte(ai.createdAt, from), f.to ? lt(ai.createdAt, f.to) : undefined)).orderBy(desc(ai.createdAt)).limit(limit),
    db().select().from(pr).where(and(gte(pr.createdAt, from), f.to ? lt(pr.createdAt, f.to) : undefined, inArray(pr.status, ["executing", "done", "cancelled"]))).orderBy(desc(pr.createdAt)).limit(limit).catch(() => [] as ProposalRow[]),
    db().select({ a: au, name: u.name }).from(au).leftJoin(u, sql`${u.id}::text = ${au.actorId}`)
      .where(and(eq(au.actorKind, "user"), inArray(au.action, ["create", "update", "status", "delete", "undo"]), gte(au.createdAt, from), f.to ? lt(au.createdAt, f.to) : undefined))
      .orderBy(desc(au.createdAt)).limit(limit * 3).catch(() => [] as { a: AuditRow; name: string | null }[]),
  ]);
  // вызов модели, на который уже ссылается решение или запуск, отдельной строкой не показываем
  const linked = new Set<string>();
  for (const { a: row } of apr) if (row.aiRunId) linked.add(row.aiRunId);
  for (const row of runs) if (row.aiRunId) linked.add(row.aiRunId);
  for (const row of props) if (row.aiRunId && fromProposal(row, now)) linked.add(row.aiRunId);
  return mergeUnion({
    approvals: apr.map(({ a: row, name }) => fromApproval(row, name || null, now)).filter((e): e is UnionEntry => !!e),
    runs: runs.map((row) => fromRun(row, now)).filter((e): e is UnionEntry => !!e),
    ads: ads.map(fromAds),
    people: audits.map(({ a: row, name }) => fromAudit(row, name || null)).filter((e): e is UnionEntry => !!e), // одна карточка, правленная подряд, склеивается в `dedupeUnion`
    aiRuns: [...aiRows.filter((row) => !linked.has(row.id)).map(fromAiRun), ...props.map((p) => fromProposal(p, now)).filter((e): e is UnionEntry => !!e)],
  }, limit);
}
