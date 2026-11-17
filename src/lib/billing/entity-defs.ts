/** Entity registry cards of wave 5C (history, comments, files, chips, approvals). `entities.ts` registers them (no import of it here: circular). */
import { eq } from "drizzle-orm";
import { db, schema } from "../db";
import type { EntityDef } from "../entities";
import { fmtMoney } from "../money";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type Inv = typeof schema.invoices.$inferSelect;
type Exp = typeof schema.expenses.$inferSelect;

export const invoiceEntityDef: EntityDef<Inv> = {
  type: "invoice", label: "Счёт",
  href: (id) => `/finance/invoices/${id}`,
  load: async (id) => (UUID.test(id) ? ((await db().select().from(schema.invoices).where(eq(schema.invoices.id, id)))[0] ?? null) : null),
  business: (r) => r.business,
  title: (r) => `${r.kind === "credit" ? "Сторно" : "Счёт"} ${r.number ?? "(черновик)"}`,
  owners: (r) => ({ createdBy: r.createdBy }),
  fields: {
    status: { label: "Статус", kind: "status" }, number: { label: "Номер" }, totalCents: { label: "Сумма, центы" }, paidCents: { label: "Оплачено, центы" },
    discountPercent: { label: "Скидка, %", editable: true }, language: { label: "Язык", editable: true }, note: { label: "Примечание", editable: true },
    dueDate: { label: "Оплатить до", editable: true, kind: "date" }, issueDate: { label: "Дата счёта", kind: "date" }, lines: { label: "Позиции", editable: true },
    creditId: { label: "Кредитовый счёт" }, reverses: { label: "Сторнирует" }, createdAt: { label: "Создан", kind: "date" },
  },
};

export const expenseEntityDef: EntityDef<Exp> = {
  type: "expense", label: "Расход",
  href: (id) => `/finance/expenses?open=${id}`,
  load: async (id) => (UUID.test(id) ? ((await db().select().from(schema.expenses).where(eq(schema.expenses.id, id)))[0] ?? null) : null),
  business: (r) => r.business,
  title: (r) => `Расход ${r.supplier || "без поставщика"} ${fmtMoney(r.amountCents)}`.trim(),
  owners: (r) => ({ createdBy: r.createdBy }),
  fields: {
    status: { label: "Статус", kind: "status" }, spentOn: { label: "Дата", editable: true, kind: "date" }, amountCents: { label: "Сумма, центы", editable: true },
    vatCents: { label: "PVN, центы", editable: true }, supplier: { label: "Поставщик", editable: true }, category: { label: "Категория", editable: true },
    method: { label: "Способ оплаты", editable: true }, note: { label: "Примечание", editable: true }, business: { label: "Бизнес", editable: true }, createdAt: { label: "Создан", kind: "date" },
  },
};

type Stmt = typeof schema.bankStatements.$inferSelect;
type BLine = typeof schema.bankLines.$inferSelect;

/** Wave 6A: statement and line cards (history only: the audit rows carry ids and sums, never names or purposes). */
export const bankStatementEntityDef: EntityDef<Stmt> = {
  type: "bank_statement", label: "Выписка",
  href: (id) => `/finance/bank/${id}`,
  load: async (id) => (UUID.test(id) ? ((await db().select().from(schema.bankStatements).where(eq(schema.bankStatements.id, id)))[0] ?? null) : null),
  business: (r) => r.business,
  title: (r) => `Выписка ${r.periodFrom ?? ""}${r.periodTo && r.periodTo !== r.periodFrom ? ` – ${r.periodTo}` : ""}`.trim(),
  owners: (r) => ({ createdBy: r.uploadedBy }),
  fields: { format: { label: "Формат" }, lines: { label: "Операций" }, added: { label: "Новых" }, duplicates: { label: "Повторов" }, period: { label: "Период" }, createdAt: { label: "Загружена", kind: "date" } },
};

export const bankLineEntityDef: EntityDef<BLine> = {
  type: "bank_line", label: "Операция выписки",
  href: (_id, row) => `/finance/bank/${row?.statementId ?? ""}`,
  load: async (id) => (UUID.test(id) ? ((await db().select().from(schema.bankLines).where(eq(schema.bankLines.id, id)))[0] ?? null) : null),
  business: () => null,
  title: (r) => `Операция ${r.bookedOn} ${fmtMoney(Math.abs(r.amountCents))}`,
  owners: (r) => ({ createdBy: r.matchedBy }),
  fields: {
    status: { label: "Статус", kind: "status" }, amountCents: { label: "Сумма, центы" }, paymentId: { label: "Платёж" }, invoiceId: { label: "Счёт" }, orderId: { label: "Заказ" },
    expenseId: { label: "Расход" }, reason: { label: "Причина" }, category: { label: "Категория" },
  },
};

// Wave 6 (6B): the month close row (history of closes and reopenings, approval chip).
type Close = typeof schema.monthCloses.$inferSelect;
export const monthCloseEntityDef: EntityDef<Close> = {
  type: "month_close", label: "Закрытие месяца",
  href: (_id, row) => `/finance/close${row ? `?period=${row.period}` : ""}`,
  load: async (id) => (UUID.test(id) ? ((await db().select().from(schema.monthCloses).where(eq(schema.monthCloses.id, id)))[0] ?? null) : null),
  business: () => null,
  title: (r) => `Закрытие месяца ${r.period}`,
  fields: { status: { label: "Статус", kind: "status" }, period: { label: "Месяц" }, forced: { label: "С замечаниями" }, reason: { label: "Причина" }, reopenCount: { label: "Открывали заново, раз" }, closeRequested: { label: "Запрос на закрытие" } },
};

export const MONEY_ENTITY_DEFS = [invoiceEntityDef, expenseEntityDef, bankStatementEntityDef, bankLineEntityDef, monthCloseEntityDef] as const;
