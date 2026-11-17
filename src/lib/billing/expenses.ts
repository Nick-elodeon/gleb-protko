/**
 * Expenses (wave 5C): a spend with date, amount, VAT, supplier, category (dictionary in settings), business, payment method and a
 * receipt file. Created by hand or from a receipt photo (panel / Telegram): the photo makes a `draft`, the person fills the form
 * (the model may PROPOSE the fields, `receipt_reader`; nothing is applied until the person confirms).
 * Above the approval threshold (`approvals.thresholds.expense_cents`, 100 € by default, Q2) a non-approver's expense waits as
 * `needs_approval` until the approval `expense` is decided. Only `confirmed` expenses are counted in sums.
 */
import { and, desc, eq, sql } from "drizzle-orm";
import { db, schema } from "../db";
import type { Session } from "../auth";
import type { Business, Expense, ExpenseSuggestion } from "../db/schema";
import { NotFound, UserError } from "../crm/errors";
import { getSetting } from "../settings";
import { getApprovalPolicy, holdsAuthority, requestApproval, requiresApproval } from "../approvals";
import { deliverMany } from "../notify";
import { storeAttachment } from "../files/attachments";
import { fmtMoney } from "../money";
import { mutate, userActor, withTx, type Actor } from "../mutate";
import { ymd } from "../time";
import { expenseIssues, MAX_EXPENSE_CENTS } from "./expense-rules";
import { assertPeriodOpen } from "../reports/freeze";
import { isUuid } from "./service";

export { MAX_EXPENSE_CENTS };

export type ExpenseFields = {
  spentOn: string; amountCents: number; vatCents?: number; supplier?: string; category: string; business?: Business | null; method?: string; note?: string;
  /** Wave 6B: a correction (money back from a supplier, a fix of an earlier period) is entered with positive numbers and stored NEGATIVE, so it subtracts from the expenses of ITS date. */
  correction?: boolean;
};

export async function categoryKeys(): Promise<string[]> {
  return (await getSetting("money.expenseCategories")).map((c) => c.key);
}

/** Validation shared by the form and the bot. Returns Russian issues; empty = ok. */
export async function checkExpenseFields(f: Partial<ExpenseFields>, now = new Date()): Promise<string[]> {
  return expenseIssues(f, await categoryKeys(), ymd(now));
}

export async function getExpense(id: string): Promise<Expense> {
  if (!isUuid(id)) throw new NotFound("Расход не найден.");
  const [e] = await db().select().from(schema.expenses).where(eq(schema.expenses.id, id));
  if (!e) throw new NotFound("Расход не найден.");
  return e;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Fields that differ from what the model proposed (for the «accepted without edits» metric). */
export function suggestionDiff(s: ExpenseSuggestion | null | undefined, f: Pick<ExpenseFields, "spentOn" | "amountCents" | "vatCents" | "supplier" | "category">): string[] {
  if (!s) return [];
  const out: string[] = [];
  if ((s.date ?? null) !== f.spentOn) out.push("date");
  if ((s.amountCents ?? null) !== f.amountCents) out.push("amount");
  if ((s.vatCents ?? 0) !== (f.vatCents ?? 0)) out.push("vat");
  if ((s.supplier ?? "").trim() !== (f.supplier ?? "").trim()) out.push("supplier");
  if ((s.category ?? null) !== f.category) out.push("category");
  return out;
}

/** Create a draft for a receipt file (photo or PDF). The file is stored as a private attachment (`tag = «Чек»`). */
export async function createReceiptDraft(p: { buf: Buffer; name?: string | null; mime?: string | null; userId: string | null; source?: "panel" | "telegram"; business?: Business | null; clientKey?: string | null }): Promise<{ expense: Expense; attachmentId: string }> {
  const actor = userActor(p.userId);
  if (p.clientKey) {
    const [dup] = await db().select().from(schema.expenses).where(eq(schema.expenses.clientKey, p.clientKey));
    if (dup) {
      const [att] = await db().select({ id: schema.attachments.id }).from(schema.attachments).where(and(eq(schema.attachments.entityType, "expense"), eq(schema.attachments.entityId, dup.id))).limit(1);
      return { expense: dup, attachmentId: att?.id ?? "" };
    }
  }
  const exp = await withTx(async (tx) => {
    const [row] = await tx.insert(schema.expenses).values({
      business: p.business ?? null, status: "draft", source: p.source ?? "panel", clientKey: p.clientKey ?? null, createdBy: p.userId, spentOn: null,
    }).returning();
    await mutate(tx, { entityType: "expense", entityId: row.id, action: "create", actor, changes: { status: [null, "draft"], source: [null, row.source] } });
    return row;
  });
  try {
    const { attachment } = await storeAttachment({ buf: p.buf, name: p.name, mime: p.mime, entity: { type: "expense", id: exp.id }, userId: p.userId, tag: "Чек", label: "Фото чека" });
    return { expense: exp, attachmentId: attachment.id };
  } catch (e) {
    await db().delete(schema.expenses).where(eq(schema.expenses.id, exp.id)); // a refused file leaves no empty draft behind
    throw e;
  }
}

/** The receipt file of an expense (first live attachment), for the form and the reader. */
export async function receiptOf(expenseId: string) {
  const [r] = await db().select({ att: schema.attachments, asset: schema.assets }).from(schema.attachments)
    .innerJoin(schema.assets, eq(schema.assets.id, schema.attachments.assetId))
    .where(and(eq(schema.attachments.entityType, "expense"), eq(schema.attachments.entityId, expenseId), sql`${schema.attachments.deletedAt} is null`, sql`${schema.assets.deletedAt} is null`))
    .orderBy(schema.attachments.createdAt).limit(1);
  return r ?? null;
}

/** Save the model's proposal on the draft (never into the real fields). */
export async function saveSuggestion(expenseId: string, s: ExpenseSuggestion, actor: Actor): Promise<void> {
  await withTx(async (tx) => {
    await tx.update(schema.expenses).set({ suggestion: s }).where(and(eq(schema.expenses.id, expenseId), sql`${schema.expenses.status} in ('draft','needs_approval')`));
    await mutate(tx, { entityType: "expense", entityId: expenseId, action: "update", actor, changes: { suggestion: [null, "ИИ предложил поля чека"] } });
  });
}

export type SaveResult = { expense: Expense; approvalId: string | null };

/**
 * Confirm a draft or record a new expense. A non-approver above the threshold gets `needs_approval` + an approval request;
 * an approver (owner, or a manager within the limit) confirms at once.
 */
export async function saveExpense(session: Session, input: ExpenseFields & { id?: string | null; clientKey?: string | null }): Promise<SaveResult> {
  const issues = await checkExpenseFields(input);
  if (issues.length) throw new UserError(issues[0], 422);
  const business = input.business ?? null;
  if (business && !session.businesses.includes(business)) throw new UserError("Нет доступа к этому бизнесу.", 403);
  const policy = await getApprovalPolicy();
  const needs = requiresApproval(policy, "expense", { amountCents: input.amountCents }) && !holdsAuthority(session, { amountCents: input.amountCents, business });
  const actor = userActor(session.userId);
  const sign = input.correction ? -1 : 1;
  const values = {
    business, spentOn: input.spentOn, amountCents: sign * input.amountCents, vatCents: sign * (input.vatCents ?? 0), supplier: (input.supplier ?? "").trim().slice(0, 120),
    category: input.category, method: input.method ?? "card", note: (input.note ?? "").trim().slice(0, 1000),
  };
  const r = await withTx(async (tx) => {
    let cur: Expense | undefined;
    if (input.id) {
      [cur] = await tx.select().from(schema.expenses).where(eq(schema.expenses.id, input.id)).for("update");
      if (!cur) throw new NotFound("Расход не найден.");
      if (cur.status === "void" || cur.status === "rejected") throw new UserError("Этот расход аннулирован или отклонён: создайте новый.", 409);
      if (cur.status === "confirmed" && !holdsAuthority(session, { amountCents: Math.max(cur.amountCents, input.amountCents), business: cur.business })) {
        throw new UserError("Подтверждённый расход меняет только тот, кто его утверждает.", 403);
      }
    } else if (input.clientKey) {
      const [dup] = await tx.select().from(schema.expenses).where(eq(schema.expenses.clientKey, input.clientKey));
      if (dup) return { expense: dup, approvalNeeded: false, duplicate: true as const };
    }
    // Wave 6B: neither the new date nor the old one of a confirmed expense may lie in a closed month.
    await assertPeriodOpen(tx, input.spentOn, "расход с такой датой");
    if (cur && cur.status === "confirmed") await assertPeriodOpen(tx, cur.spentOn, "расход");
    const status = needs ? ("needs_approval" as const) : ("confirmed" as const);
    let row: Expense;
    if (cur) {
      [row] = await tx.update(schema.expenses).set({ ...values, status, confirmedBy: status === "confirmed" ? session.userId : null, confirmedAt: status === "confirmed" ? new Date() : null })
        .where(eq(schema.expenses.id, cur.id)).returning();
    } else {
      [row] = await tx.insert(schema.expenses).values({ ...values, status, source: "panel", clientKey: input.clientKey ?? null, createdBy: session.userId,
        confirmedBy: status === "confirmed" ? session.userId : null, confirmedAt: status === "confirmed" ? new Date() : null }).returning();
    }
    const changes: Record<string, [unknown, unknown]> = {};
    for (const [k, v] of Object.entries({ ...values, status })) if (!cur || !same((cur as Record<string, unknown>)[k], v)) changes[k] = [cur ? (cur as Record<string, unknown>)[k] : null, v];
    const diff = suggestionDiff(cur?.suggestion, { spentOn: values.spentOn, amountCents: values.amountCents, vatCents: values.vatCents, supplier: values.supplier, category: values.category });
    if (cur?.suggestion) changes.aiSuggestion = [null, diff.length ? `изменено: ${diff.join(", ")}` : "принято без правок"];
    await mutate(tx, {
      entityType: "expense", entityId: row.id, action: cur ? "update" : "create", actor, changes,
      ...(status === "confirmed" && cur?.status !== "confirmed" ? { event: { name: "expense.recorded" as const, data: { expenseId: row.id, amountCents: row.amountCents, category: row.category, viaReceipt: Boolean(cur && (cur.suggestion || cur.status === "draft")) }, business: row.business, dedupeKey: `expense.recorded:${row.id}` } } : {}),
    });
    if (needs) {
      const a = await requestApproval(tx, {
        kind: "expense", entity: { type: "expense", id: row.id }, title: `Расход ${fmtMoney(row.amountCents, { decimals: "always" })}${row.supplier ? ` · ${row.supplier}` : ""}`,
        summary: "Расход выше порога: нужно утверждение.", payload: {}, risk: "high", amountCents: row.amountCents, requestedBy: session.userId, business: row.business, reversible: false,
        preview: { rows: [["Дата", row.spentOn ?? ""], ["Поставщик", row.supplier], ["Категория", row.category]] },
      });
      return { expense: row, approvalNeeded: true, approval: a, duplicate: false as const };
    }
    return { expense: row, approvalNeeded: false, duplicate: false as const };
  });
  if ("approval" in r && r.approval) await deliverMany(r.approval.notificationIds);
  return { expense: r.expense, approvalId: "approval" in r && r.approval ? r.approval.id : null };
}

/** The approval `expense` was approved: confirm. */
export async function confirmExpenseByApproval(expenseId: string, userId: string | null): Promise<void> {
  await withTx(async (tx) => {
    const [e] = await tx.select().from(schema.expenses).where(eq(schema.expenses.id, expenseId)).for("update");
    if (!e || e.status !== "needs_approval") return;
    await assertPeriodOpen(tx, e.spentOn, "расход");
    await tx.update(schema.expenses).set({ status: "confirmed", confirmedBy: userId, confirmedAt: new Date() }).where(eq(schema.expenses.id, expenseId));
    await mutate(tx, {
      entityType: "expense", entityId: expenseId, action: "status", actor: userActor(userId), changes: { status: ["needs_approval", "confirmed"] },
      event: { name: "expense.recorded", data: { expenseId, amountCents: e.amountCents, category: e.category, viaReceipt: e.source !== "panel" }, business: e.business, dedupeKey: `expense.recorded:${expenseId}` },
    });
  });
}

/** Rejected / expired approvals turn their expense into `rejected` (called when the list opens and by the tests). */
export async function syncExpenseApprovals(): Promise<number> {
  const rows = await db().select({ id: schema.expenses.id, status: schema.approvals.status }).from(schema.expenses)
    .innerJoin(schema.approvals, and(eq(schema.approvals.entityType, "expense"), eq(schema.approvals.entityId, sql`${schema.expenses.id}::text`), eq(schema.approvals.kind, "expense")))
    .where(eq(schema.expenses.status, "needs_approval"));
  let n = 0;
  for (const r of rows) {
    if (r.status !== "rejected" && r.status !== "expired" && r.status !== "cancelled") continue;
    await withTx(async (tx) => {
      const [u] = await tx.update(schema.expenses).set({ status: "rejected" }).where(and(eq(schema.expenses.id, r.id), eq(schema.expenses.status, "needs_approval"))).returning({ id: schema.expenses.id });
      if (u) await mutate(tx, { entityType: "expense", entityId: r.id, action: "status", actor: { kind: "system" }, changes: { status: ["needs_approval", "rejected"] } });
    });
    n++;
  }
  return n;
}

export async function voidExpense(id: string, reason: string, actor: Actor): Promise<Expense> {
  const why = reason?.trim();
  if (!why) throw new UserError("Укажите причину.", 422);
  return withTx(async (tx) => {
    const [e] = await tx.select().from(schema.expenses).where(eq(schema.expenses.id, id)).for("update");
    if (!e) throw new NotFound("Расход не найден.");
    if (e.status === "void") return e;
    if (e.status === "confirmed") await assertPeriodOpen(tx, e.spentOn, "подтверждённый расход");
    const [row] = await tx.update(schema.expenses).set({ status: "void", voidedAt: new Date(), voidReason: why.slice(0, 500) }).where(eq(schema.expenses.id, id)).returning();
    await mutate(tx, { entityType: "expense", entityId: id, action: "status", actor, changes: { status: [e.status, "void"], voidReason: [null, why] } });
    return row;
  });
}

/** A draft that nobody filled in (a photo sent by mistake) can be deleted; the file goes with it (soft delete). */
export async function deleteDraftExpense(id: string, actor: Actor): Promise<void> {
  await withTx(async (tx) => {
    const [e] = await tx.select().from(schema.expenses).where(eq(schema.expenses.id, id)).for("update");
    if (!e) throw new NotFound("Расход не найден.");
    if (e.status !== "draft") throw new UserError("Удалить можно только черновик; подтверждённый расход аннулируется.", 409);
    await tx.update(schema.attachments).set({ deletedAt: new Date() }).where(and(eq(schema.attachments.entityType, "expense"), eq(schema.attachments.entityId, id)));
    await tx.delete(schema.expenses).where(eq(schema.expenses.id, id));
    await mutate(tx, { entityType: "expense", entityId: id, action: "delete", actor, changes: { status: ["draft", null] } });
  });
}

export type ExpenseFilter = { business?: Business; status?: string; category?: string; method?: string; /** Half-open range of Riga dates `[from, to)`, «YYYY-MM-DD». */ month?: { from: string; to: string }; q?: string; limit?: number };

export async function listExpenses(f: ExpenseFilter = {}): Promise<Expense[]> {
  const e = schema.expenses;
  const like = f.q ? `%${f.q.replace(/[%_]/g, "")}%` : null;
  const day = sql<string>`coalesce(${e.spentOn}, (${e.createdAt} at time zone 'Europe/Riga')::date)`;
  return db().select().from(e).where(and(
    f.business ? eq(e.business, f.business) : undefined, f.status ? eq(e.status, f.status as Expense["status"]) : undefined,
    f.category ? eq(e.category, f.category) : undefined, f.method ? eq(e.method, f.method) : undefined,
    f.month ? and(sql`${day} >= ${f.month.from}::date`, sql`${day} < ${f.month.to}::date`) : undefined,
    like ? sql`(${e.supplier} ilike ${like} or ${e.note} ilike ${like})` : undefined,
  )).orderBy(desc(day), desc(e.createdAt)).limit(f.limit ?? 300);
}
