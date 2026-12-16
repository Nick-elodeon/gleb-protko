/**
 * Сделка HomeStory следует за своим заказом (аудит w6: «замер сделан, а сделка стоит на "Замер назначен"»).
 *
 * Правило (только вперёд, только открытые сделки встроенных воронок «Пошив штор» и «Химчистка»):
 *   Заказ (hs_sewing):  дата замера, этап «Замер», размеры или черновик КП → «Замер назначен»
 *                       КП отправлено или принято, этап «КП»               → «Смета отправлена»
 *                       получены деньги или этап «Предоплата»              → «Предоплата»
 *                       этап «В работе» / «Готово»                          → «Пошив / заказ у поставщика»
 *                       этап «Доставка и монтаж»                            → «Монтаж»
 *   Химчистка (hs_cleaning): КП отправлено → «Оценка отправлена»; время забора или этап ≥ «Забор» → «Забор назначен».
 *   Все неотменённые заказы сделки закрыты («Закрыт») → сделка «Выиграна».
 * Назад этап не двигается (возврат или отмена заказа сделку не трогают), отменённые заказы не учитываются, заказ другого вида
 * (химчистка в воронке пошива) этап не двигает. Воронки, перенесённые из Bitrix, не двигаются вовсе: источник правды там пока
 * Bitrix, «Что дальше» сделки всё равно берётся из заказа (страница сделки). Сообщения клиентам при этом не отправляются.
 */
import { and, eq, inArray } from "drizzle-orm";
import { db, schema } from "../db";
import type { Order } from "../db/schema";
import { toCents } from "../money";
import { t } from "@/i18n";

export type DealOrderFacts = {
  kind: Order["kind"]; stage: Order["stage"]; measured: boolean; measureAt: Date | null; pickupAt: Date | null;
  /** Лучший статус КП заказа: принято > отправлено > черновик. */
  quote: "none" | "draft" | "sent" | "accepted"; paidCents: number;
};

export const SYNCED_PIPES = { hs_sewing: "sewing", hs_cleaning: "cleaning" } as const;
type SyncedPipe = keyof typeof SYNCED_PIPES;
const SEWING = ["lead", "measure_set", "quote", "prepaid", "production", "montage"] as const;
const CLEANING = ["request", "estimate", "pickup_set"] as const;
const AFTER_PREPAY: Order["stage"][] = ["prepaid", "in_work", "ready", "delivery", "done"];
const AFTER_PICKUP: Order["stage"][] = ["pickup", "in_work", "ready", "delivery", "done"];

/** Ступень сделки по одному заказу (индекс в лесенке воронки; 0 — заказ этап сделки не двигает). */
function rankOf(pipe: SyncedPipe, f: DealOrderFacts): number {
  const quoted = f.quote === "sent" || f.quote === "accepted";
  if (pipe === "hs_sewing") {
    if (f.stage === "delivery" || f.stage === "done") return 5;
    if (f.stage === "in_work" || f.stage === "ready") return 4;
    if (f.paidCents > 0 || AFTER_PREPAY.includes(f.stage)) return 3;
    if (quoted || f.stage === "quote") return 2;
    if (f.measured || f.quote === "draft" || f.measureAt || f.stage === "measure") return 1;
    return 0;
  }
  if (f.pickupAt || AFTER_PICKUP.includes(f.stage)) return 2;
  if (quoted) return 1;
  return 0;
}

/**
 * Куда должна встать сделка по своим заказам. `stageKey` — ключ этапа воронки или null (этап не трогать); `won` — все
 * неотменённые заказы закрыты. Чистая функция.
 */
export function dealTargetFromOrders(pipelineKey: string, orders: DealOrderFacts[]): { stageKey: string | null; rank: number; won: boolean } {
  if (!(pipelineKey in SYNCED_PIPES)) return { stageKey: null, rank: -1, won: false };
  const pipe = pipelineKey as SyncedPipe;
  const live = orders.filter((o) => o.stage !== "cancelled");
  const same = live.filter((o) => o.kind === SYNCED_PIPES[pipe]);
  const rank = same.reduce((m, o) => Math.max(m, rankOf(pipe, o)), 0);
  const ladder: readonly string[] = pipe === "hs_sewing" ? SEWING : CLEANING;
  return { stageKey: rank > 0 ? ladder[rank] : null, rank, won: live.length > 0 && live.every((o) => o.stage === "done") };
}

/** Индекс этапа сделки в лесенке встроенной воронки (−1 — этап не из лесенки). */
export function dealRank(pipelineKey: string, stageKey: string): number {
  const ladder: readonly string[] = pipelineKey === "hs_sewing" ? SEWING : pipelineKey === "hs_cleaning" ? CLEANING : [];
  return ladder.indexOf(stageKey);
}

/** Вид заказа по воронке сделки: «Пошив штор»/«Шторы…» → пошив, «Химчистка» → химчистка; иначе null (спросить). */
export function orderKindForPipeline(p: { key: string; label?: string | null } | null | undefined): Order["kind"] | null {
  if (!p) return null;
  if (p.key in SYNCED_PIPES) return SYNCED_PIPES[p.key as SyncedPipe];
  const name = (p.label ?? "").toLowerCase();
  if (/химчист|чистк|ķīmisk|tīrīš|tirisan|cleaning/.test(name)) return "cleaning";
  if (/пошив|штор|жалюз|карниз|šūš|aizkar|žalūz|sewing|curtain/.test(name)) return "sewing";
  return null;
}

const quoteRank = { none: 0, draft: 1, sent: 2, accepted: 3 } as const;

/** Факты заказов сделки из базы (замер, КП, деньги). */
async function factsOfDeal(dealId: string): Promise<{ facts: DealOrderFacts[]; numbers: number[] }> {
  const orders = await db().select().from(schema.orders).where(eq(schema.orders.dealId, dealId));
  if (!orders.length) return { facts: [], numbers: [] };
  const qs = await db().select({ orderId: schema.quotes.orderId, status: schema.quotes.status }).from(schema.quotes).where(inArray(schema.quotes.orderId, orders.map((o) => o.id)));
  const facts = orders.map((o): DealOrderFacts => {
    const best = qs.filter((q) => q.orderId === o.id).reduce<DealOrderFacts["quote"]>((b, q) => {
      const s = (q.status in quoteRank ? q.status : "none") as DealOrderFacts["quote"];
      return quoteRank[s] > quoteRank[b] ? s : b;
    }, "none");
    return {
      kind: o.kind, stage: o.stage, measured: o.items.some((i) => !!i.widthCm && !!i.heightCm), measureAt: o.measureAt, pickupAt: o.pickupAt,
      quote: best, paidCents: toCents(o.paid),
    };
  });
  return { facts, numbers: orders.map((o) => o.number) };
}

/**
 * После события заказа (этап, замер, КП, платёж) подтянуть этап связанной сделки. Ошибки не мешают самому событию:
 * пишутся в лог и проглатываются. Возвращает, что сделано (для тестов).
 */
export async function syncDealWithOrder(orderId: string, actor?: string): Promise<{ moved?: string; won?: boolean } | null> {
  try {
    const [o] = await db().select({ dealId: schema.orders.dealId, number: schema.orders.number }).from(schema.orders).where(eq(schema.orders.id, orderId));
    if (!o?.dealId) return null;
    const [deal] = await db().select().from(schema.deals).where(and(eq(schema.deals.id, o.dealId), eq(schema.deals.business, "homestory")));
    if (!deal || deal.status !== "open") return null;
    const [pk, sk] = deal.stage.split(":");
    if (!(pk in SYNCED_PIPES)) return null; // воронка из Bitrix: этапы ведёт Bitrix
    const { facts } = await factsOfDeal(deal.id);
    const target = dealTargetFromOrders(pk, facts);
    const { moveDeal } = await import("../crm/service");
    const why = t("orders.dealSync.poZakazu", { number: o.number });
    const who = actor ?? "system";
    const out: { moved?: string; won?: boolean } = {};
    if (target.stageKey && target.rank > dealRank(pk, sk ?? "")) {
      await moveDeal(deal.id, { stage: `${pk}:${target.stageKey}` }, who, why);
      out.moved = target.stageKey;
    }
    if (target.won) {
      // Выигрыш ставит сделку и на последний этап, чтобы полоса этапов не застревала посередине.
      const last = pk === "hs_sewing" ? SEWING[SEWING.length - 1] : CLEANING[CLEANING.length - 1];
      await moveDeal(deal.id, { status: "won", ...(out.moved === last || sk === last ? {} : { stage: `${pk}:${last}` }) }, who, why);
      out.won = true;
    }
    return out;
  } catch (e) {
    console.error("[deal-sync] deal stage sync failed", e);
    return null;
  }
}

/** То же по КП (публичное «Принять» по ссылке). */
export async function syncDealByQuote(quoteId: string): Promise<void> {
  const [q] = await db().select({ orderId: schema.quotes.orderId }).from(schema.quotes).where(eq(schema.quotes.id, quoteId));
  if (q?.orderId) await syncDealWithOrder(q.orderId);
}
