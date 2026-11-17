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

export const MONEY_ENTITY_DEFS = [invoiceEntityDef, expenseEntityDef] as const;
