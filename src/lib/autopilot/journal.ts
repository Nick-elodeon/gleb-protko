/**
 * Журнал Автопилота: что система сделала сама (SPEC §3.16). Источник — `automation_runs` (2A). Пока движок не переведён на таблицу,
 * в журнал добавляются задачи, которые создали старые правила (`tasks.ref_key`), помеченные «до движка».
 */
import { and, desc, eq, gte, like, lt, or } from "drizzle-orm";
import { db, schema } from "../db";
import type { RunStatus } from "../db/schema";
import { catalogByKey } from "./catalog";
import { engineTablesReady } from "./registry";
import { dayBounds } from "../overview";

export const RUN_STATUS_WORD: Record<RunStatus, string> = {
  pending: "Ждёт запуска", running: "Выполняется", waiting: "Ждёт решения", succeeded: "Сделано", failed: "Не получилось", skipped: "Пропущено", cancelled: "Отменено",
};

export type JournalRow = {
  id: string;
  at: Date;
  ruleKey: string;
  title: string;
  status: RunStatus;
  statusWord: string;
  reason: string | null;
  entity: { type: string; id: string; href: string } | null;
  /** «вручную» · «пакетом» · «в Telegram» · null (сам или ещё не решено). */
  approvedBy: "вручную" | "пакетом" | "в Telegram" | "делегатом" | null;
  level: number | null;
  effectiveLevel: number | null;
  undoUntil: Date | null;
  legacy: boolean;
  savedMin: number | null;
  steps: { action: string; status: string; error?: string }[];
};

export type JournalFilter = { rule?: string; status?: RunStatus; entityId?: string; from?: Date; to?: Date; limit?: number };

export function entityHref(type: string | null, id: string | null): { type: string; id: string; href: string } | null {
  if (!type || !id) return null;
  const href = type === "task" ? `/tasks?task=${id}` : type === "order" ? `/orders/${id}` : type === "booking" ? `/bookings?booking=${id}` : type === "contact" ? `/crm/contacts/${id}`
    : type === "deal" ? `/crm/deals/${id}` : type === "quote" ? `/orders` : type === "post" ? `/content/posts/${id}` : type === "conversation" ? `/inbox/${id}` : "/";
  return { type, id, href };
}

const legacyKeyOf = (ref: string): string => ref.startsWith("rule:debt_reminder") || ref.startsWith("rule:debt") ? "money.debt_reminder" : ref.startsWith("rule:no_show") ? "polar.no_show"
  : ref.startsWith("rule:quote") ? "hs.quote_followup" : ref.startsWith("rule:measure") ? "hs.measure_reminder" : ref.startsWith("rule:new_lead") ? "crm.new_lead"
    : ref.startsWith("polar:pass_expiring") ? "polar.pass_expiring" : ref.startsWith("booking:") ? "polar.booking_confirm" : "crm.close_by_ref";

export async function journal(f: JournalFilter = {}): Promise<JournalRow[]> {
  const limit = Math.min(f.limit ?? 100, 300);
  const rows: JournalRow[] = [];
  const ready = await engineTablesReady();
  if (ready) {
    const r = schema.automationRuns, a = schema.approvals;
    const where = and(f.rule ? eq(r.ruleKey, f.rule) : undefined, f.status ? eq(r.status, f.status) : undefined, f.entityId ? eq(r.entityId, f.entityId) : undefined,
      f.from ? gte(r.startedAt, f.from) : undefined, f.to ? lt(r.startedAt, f.to) : undefined);
    const got = await db().select({ r, via: a.decidedVia, batch: a.batchKey }).from(r).leftJoin(a, eq(a.id, r.approvalId)).where(where).orderBy(desc(r.startedAt)).limit(limit);
    for (const { r: x, via, batch } of got) rows.push({
      id: x.id, at: x.startedAt, ruleKey: x.ruleKey, title: catalogByKey(x.ruleKey)?.title ?? x.ruleKey, status: x.status, statusWord: RUN_STATUS_WORD[x.status], reason: x.reason ?? x.error,
      entity: entityHref(x.entityType, x.entityId), approvedBy: via === "telegram" ? "в Telegram" : via === "batch" || (via && batch) ? "пакетом" : via === "delegate" ? "делегатом" : via === "web" ? "вручную" : null,
      level: x.level, effectiveLevel: x.effectiveLevel, undoUntil: x.undoUntil && x.undoUntil > new Date() ? x.undoUntil : null, legacy: false, savedMin: x.savedMin,
      steps: x.steps.map((s) => ({ action: s.action, status: s.status, error: s.error })),
    });
  }
  // задачи старых правил: до перевода на движок о них нет записей в automation_runs
  if (!f.status || f.status === "succeeded") {
    const t = schema.tasks;
    const got = await db().select().from(t).where(and(
      or(like(t.refKey, "rule:%"), like(t.refKey, "polar:pass_expiring:%"), like(t.refKey, "booking:%")),
      f.from ? gte(t.createdAt, f.from) : gte(t.createdAt, new Date(Date.now() - 30 * 86_400_000)), f.to ? lt(t.createdAt, f.to) : undefined,
      f.entityId ? or(eq(t.id, f.entityId), eq(t.orderId, f.entityId), eq(t.contactId, f.entityId)) : undefined,
    )).orderBy(desc(t.createdAt)).limit(limit);
    for (const x of got) {
      const key = legacyKeyOf(x.refKey ?? "");
      if (f.rule && f.rule !== key) continue;
      rows.push({
        id: `legacy:${x.id}`, at: x.createdAt, ruleKey: key, title: catalogByKey(key)?.title ?? key, status: "succeeded", statusWord: x.draft ? "Подготовлено: отправить вручную" : "Задача создана",
        reason: null, entity: entityHref("task", x.id), approvedBy: null, level: null, effectiveLevel: null, undoUntil: null, legacy: true, savedMin: null, steps: [],
      });
    }
  }
  return rows.sort((a, b) => b.at.getTime() - a.at.getTime()).slice(0, limit);
}

export type AutopilotSummary = { auto: number; waiting: number; failed: number; savedMin: number; failedRows: JournalRow[] };

/** Шапка Автопилота: «Сегодня сам: N · ждёт вас: M · упало: K · сэкономлено ≈ …». `waiting` отдаёт вызывающий (счётчик «Решений»). */
export async function summary(now = new Date()): Promise<AutopilotSummary> {
  const { from, to } = dayBounds(now);
  const today = await journal({ from, to, limit: 300 });
  const failedRows = await journal({ status: "failed", from: new Date(now.getTime() - 7 * 86_400_000), limit: 20 });
  const auto = today.filter((x) => x.status === "succeeded" && (x.legacy || x.effectiveLevel === 4 || x.effectiveLevel === null)).length;
  const waiting = today.filter((x) => x.status === "waiting").length;
  return { auto, waiting, failed: failedRows.length, savedMin: Math.round(today.reduce((s, x) => s + (x.savedMin ?? 0), 0)), failedRows };
}

export const formatSaved = (min: number) => (min >= 60 ? `${Math.floor(min / 60)} ч ${String(min % 60).padStart(2, "0")} мин` : `${min} мин`);

