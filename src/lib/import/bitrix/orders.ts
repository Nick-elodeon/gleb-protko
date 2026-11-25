/**
 * Заказы из выигранных сделок Bitrix (решение Николая 25.11.2026: «1 да»).
 *
 * Для каждой выигранной сделки HomeStory, перенесённой из Bitrix (`external_id` = `deal:<ID>`; лиды не берём — выигранный
 * лид в Bitrix означает «превращён в сделку» и дал бы двойной счёт), у которой ещё нет заказа, создаётся:
 *   - закрытый заказ (этап «Закрыт», сумма = сумма сделки, оплачено = сумма сделки, даты — из сделки), вид по воронке
 *     (химчистка или пошив; прочие воронки — пошив), в примечании — товары сделки;
 *   - платёж на ту же сумму с датой закрытия сделки (`source` = bitrix, `client_key` = `bitrix:deal:<ID>`), чтобы выручка
 *     прошлых периодов появилась в «Деньгах».
 * Сделки на 0 € получают заказ без платежа. Сообщения клиентам не отправляются, лента активности не засоряется, этапы
 * сделок не трогаются. Повторный запуск ничего не дублирует (заказ ищется по сделке, платёж — по `client_key`).
 */
import { and, eq, inArray, like, sql } from "drizzle-orm";
import { db, schema } from "../../db";
import { toCents } from "../../money";
import { centsToNumeric } from "./normalize";
import { orderKindForPipeline } from "../../orders/deal-sync";

export type BitrixOrdersReport = {
  won: number; created: number; payments: number; alreadyHadOrder: number; zeroAmount: number; otherCurrency: number;
  revenueCents: number; byKind: { sewing: number; cleaning: number };
};

const NOTE_MAX = 1900;

function productNote(extId: string, rows: { name: string; quantity: string; unit: string; priceCents: number }[]): string {
  const head = `Перенесено из Bitrix (сделка ${extId.replace(/^deal:/, "")}).`;
  if (!rows.length) return head;
  const lines = rows.map((r) => {
    const q = Number(r.quantity);
    return `• ${r.name || "—"} × ${Number.isFinite(q) ? +q.toFixed(2) : r.quantity}${r.unit ? " " + r.unit : ""} — ${(r.priceCents / 100).toFixed(2)} €`;
  });
  let note = `${head}\nТовары:\n${lines.join("\n")}`;
  if (note.length > NOTE_MAX) note = note.slice(0, NOTE_MAX - 1) + "…";
  return note;
}

export async function createOrdersFromBitrixDeals(opts: { dryRun?: boolean } = {}): Promise<BitrixOrdersReport> {
  const d = schema.deals;
  const won = await db().select({ d, pipeKey: schema.pipelines.key, pipeName: schema.pipelines.name }).from(d)
    .leftJoin(schema.pipelines, eq(schema.pipelines.id, d.pipelineId))
    .where(and(eq(d.business, "homestory"), eq(d.status, "won"), eq(d.externalSystem, "bitrix"), like(d.externalId, "deal:%")))
    .orderBy(d.closedAt, d.createdAt);
  const rep: BitrixOrdersReport = { won: won.length, created: 0, payments: 0, alreadyHadOrder: 0, zeroAmount: 0, otherCurrency: 0, revenueCents: 0, byKind: { sewing: 0, cleaning: 0 } };
  if (!won.length) return rep;

  const ids = won.map((w) => w.d.id);
  const had = new Set<string>();
  for (let i = 0; i < ids.length; i += 1000) {
    const rows = await db().select({ id: schema.orders.dealId }).from(schema.orders).where(inArray(schema.orders.dealId, ids.slice(i, i + 1000)));
    for (const r of rows) if (r.id) had.add(r.id);
  }
  const products = new Map<string, { name: string; quantity: string; unit: string; priceCents: number }[]>();
  for (let i = 0; i < ids.length; i += 1000) {
    const rows = await db().select().from(schema.dealProductRows).where(inArray(schema.dealProductRows.dealId, ids.slice(i, i + 1000))).orderBy(schema.dealProductRows.sort);
    for (const r of rows) { const l = products.get(r.dealId) ?? []; l.push(r); products.set(r.dealId, l); }
  }

  const [{ n }] = await db().select({ n: sql<number>`coalesce(max(${schema.orders.number}), 1000)::int` }).from(schema.orders);
  let next = n;
  for (const { d: deal, pipeKey, pipeName } of won) {
    if (had.has(deal.id)) { rep.alreadyHadOrder++; continue; }
    if ((deal.currency || "EUR") !== "EUR") { rep.otherCurrency++; continue; }
    const cents = toCents(deal.value);
    const kind = orderKindForPipeline(pipeKey ? { key: pipeKey, label: pipeName } : null) ?? "sewing";
    const closed = deal.closedAt ?? deal.stageChangedAt;
    rep.created++; rep.byKind[kind]++;
    if (cents > 0) { rep.payments++; rep.revenueCents += cents; } else rep.zeroAmount++;
    if (opts.dryRun) continue;
    const amount = centsToNumeric(cents);
    await db().transaction(async (tx) => {
      const [o] = await tx.insert(schema.orders).values({
        number: ++next, kind, stage: "done", contactId: deal.contactId, dealId: deal.id, total: amount, paid: amount,
        note: productNote(deal.externalId ?? "", products.get(deal.id) ?? []), createdAt: deal.createdAt, stageChangedAt: closed,
        completedAt: closed, deliveryAt: null, assigneeId: deal.ownerId,
      }).returning({ id: schema.orders.id });
      if (cents > 0) {
        await tx.insert(schema.payments).values({
          business: "homestory", contactId: deal.contactId, orderId: o.id, dealId: deal.id, amount, method: "other", kind: "payment",
          paidAt: closed, note: "Bitrix: выигранная сделка", clientKey: `bitrix:${deal.externalId}`, source: "bitrix", createdAt: closed,
        }).onConflictDoNothing();
      }
    });
  }
  return rep;
}
