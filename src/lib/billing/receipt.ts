/**
 * «Распознать чек» (wave 5C): the model proposes, the person confirms. The photo goes to the model ONLY after an explicit switch
 * (`consent`) and the attestation that it shows nothing but a receipt (`attest`); otherwise nothing is sent and no AI run is
 * recorded. Without a key (or over the budget, paused…) the result is `manual`: the form stays empty and is filled by hand.
 */
import type { Session } from "../auth";
import { UserError } from "../crm/errors";
import { aiReady } from "../ai/config";
import { runAgent } from "../ai/run-agent";
import "../ai/agents";
import { mutate, userActor, withTx } from "../mutate";
import { getExpense, receiptOf, saveSuggestion } from "./expenses";
import type { ExpenseSuggestion } from "../db/schema";

export type ReadReceiptResult =
  | { mode: "ai"; suggestion: ExpenseSuggestion; isReceipt: boolean }
  | { mode: "manual"; reason: string };

export async function readReceipt(session: Session, expenseId: string, consent: { consent: boolean; attest: boolean }): Promise<ReadReceiptResult> {
  if (consent.consent !== true || consent.attest !== true) {
    throw new UserError("Фото чека уходит в ИИ только по вашему явному согласию: отметьте оба пункта или заполните поля вручную.", 422);
  }
  const e = await getExpense(expenseId);
  if (e.status !== "draft" && e.status !== "needs_approval") throw new UserError("Чек читается только у черновика расхода.", 409);
  const r = await receiptOf(expenseId);
  if (!r) throw new UserError("К расходу не приложен чек.", 422);
  if (r.asset.kind !== "image") return { mode: "manual", reason: "Это не фото (например, PDF): поля заполняются вручную." };
  if (!(await aiReady())) return { mode: "manual", reason: "ИИ не подключён: заполните поля вручную." };
  const actor = userActor(session.userId);
  const res = await runAgent("receipt_reader", { type: "expense", id: expenseId }, { expenseId, consent: true as const, attest: true as const }, actor, { business: e.business, noManualStep: true });
  if (res.mode !== "ai" || !res.output) return { mode: "manual", reason: res.reasonText ?? "ИИ сейчас недоступен: заполните поля вручную." };
  const out = res.output as { isReceipt: boolean; date: string | null; totalCents: number | null; vatCents: number | null; supplier: string | null; category: string | null };
  const suggestion: ExpenseSuggestion = out.isReceipt
    ? { date: out.date, amountCents: out.totalCents, vatCents: out.vatCents, supplier: out.supplier, category: out.category, runId: res.runId }
    : { runId: res.runId };
  await saveSuggestion(expenseId, suggestion, actor);
  await withTx((tx) => mutate(tx, {
    entityType: "expense", entityId: expenseId, action: "update", actor, changes: { aiConsent: [null, "фото чека отправлено в ИИ по согласию"] }, aiRunId: res.runId,
  }));
  return { mode: "ai", suggestion, isReceipt: out.isReceipt };
}
