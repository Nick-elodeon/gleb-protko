/**
 * «Что попробовать» (П7, §10.3): список проб для владельца. Два статуса: «Идёт» (проба запущена) и «Итог» (срок вышел:
 * ждёт вашего решения или решение принято). Сумма — бюджет пробы из плана, в евро, с периодом и источником.
 */
import { and, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { db } from "../db";
import type { Session } from "../auth";
import { pendingApprovalsFor } from "../approvals";
import { expData, L } from "./core";
import { toCards } from "./board";
import { LAB_APPROVAL, labCode } from "./types";
import { BIZ } from "../scope";

export type TrialStatus = "Идёт" | "Итог";
export type Trial = {
  id: string; code: string; title: string; business: string | null; businessName: string | null; status: TrialStatus;
  /** «день 3 из 14» / «ждёт вашего решения» / «решение принято». */
  detail: string; verdictWord: string | null; verdictReason: string | null;
  budgetCents: number; budgetLine: string; href: string; decisionHref: string | null;
};
export type Trials = { rows: Trial[]; runningCents: number; runningCount: number; waitingCount: number; sumLine: string | null };

const eur = (c: number) => `${Math.round(c / 100).toLocaleString("ru-RU")} €`;

export async function loadTrials(s: Session, now = new Date()): Promise<Trials> {
  const scope = s.businesses.length >= 2 ? undefined : or(isNull(L.business), inArray(L.business, s.businesses));
  const items = await db().select().from(L).where(and(scope, eq(L.kind, "experiment"),
    sql`(${L.step} in ('running','result','decision') or (${L.step} = 'closed' and ${L.updatedAt} > now() - interval '90 days'))`)).orderBy(desc(L.updatedAt)).limit(100);
  const cards = new Map((await toCards(items, now)).map((c) => [c.id, c]));
  const pending = await pendingApprovalsFor(s, { kind: LAB_APPROVAL.decision }).catch(() => []);
  const pendingBy = new Set(pending.map((a) => a.entityId));
  const rows: Trial[] = items.map((it) => {
    const c = cards.get(it.id)!, d = expData(it);
    const status: TrialStatus = it.step === "running" ? "Идёт" : "Итог";
    const budgetCents = d.budget_cents ?? 0, days = d.duration_days ?? null;
    const detail = it.step === "running" ? (c.progress ? `день ${c.progress.day} из ${c.progress.of}` : "идёт")
      : it.step === "closed" ? "решение принято" : "ждёт вашего решения";
    return {
      id: it.id, code: labCode(it.number), title: it.title, business: it.business, businessName: it.business ? BIZ[it.business]?.name ?? it.business : null, status, detail,
      verdictWord: c.verdictLine?.word ?? null, verdictReason: c.verdictLine?.reason ?? null, budgetCents,
      budgetLine: budgetCents > 0 ? `Бюджет пробы ${eur(budgetCents)}${days ? ` на ${days} дн.` : ""}, по плану пробы` : "Без бюджета на рекламу, по плану пробы",
      href: `/lab/${labCode(it.number)}`, decisionHref: it.step === "decision" || it.step === "result" ? (pendingBy.has(it.id) ? "/decisions" : null) : null,
    };
  });
  const running = rows.filter((r) => r.status === "Идёт");
  const runningCents = running.reduce((a, r) => a + r.budgetCents, 0);
  return {
    rows, runningCents, runningCount: running.length, waitingCount: rows.filter((r) => r.detail === "ждёт вашего решения").length,
    sumLine: running.length ? `Идёт ${running.length} ${running.length === 1 ? "проба" : running.length < 5 ? "пробы" : "проб"} на ${eur(runningCents)} суммарно, по плану проб` : null,
  };
}
