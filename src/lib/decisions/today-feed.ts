/**
 * Лента «Ждёт вас» (03-spec §4.2–4.4): одна для «Сегодня» и `/decisions`.
 * approvals ожидающие → без устаревших и без карточек с невыполнимым условием → ранг → склейка дублей → модели карточек.
 * Пакет «Одобрить безопасные»: только то, что `batchBlocker` пускает (белый список).
 */
import { postFormatIdOf } from "@/lib/approvals/format-row";
import type { Session } from "@/lib/auth";
import type { DecisionCardModel } from "@/lib/contracts";
import { approvalViews, pendingApprovalsFor } from "@/lib/approvals/views";
import { syncPostApprovals } from "@/lib/approvals/posts";
import { loadCapabilities, type Capabilities } from "./access";
import { toCardModel } from "./card-model";
import { chipOf, dedupeByEntity, rankFeed, type Chip } from "./rank";
import { partitionReady, type Blocked } from "./feed";
import { and, eq, inArray, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { aiWillLearn } from "@/lib/ai/loop";
import { canRevise, noReviseReason } from "@/lib/approvals/revise";

/** Правила-кандидаты из комментариев к этим карточкам: «Запомнить как правило: „…“? Да/Нет» (§7.2 п.3). Одним запросом. */
export async function ruleOffersFor(approvalIds: string[]): Promise<Map<string, { lessonId: string; text: string }>> {
  const out = new Map<string, { lessonId: string; text: string }>();
  if (!approvalIds.length) return out;
  const P = schema.aiProposals, L = schema.designLessons;
  const rows = await db().select({ approvalId: P.approvalId, lessonId: L.id, rule: L.rule }).from(P)
    .innerJoin(L, sql`${L.id} = any(${P.lessonIds})`).where(and(inArray(P.approvalId, approvalIds), eq(L.status, "candidate")));
  for (const r of rows) if (r.approvalId && !out.has(r.approvalId)) out.set(r.approvalId, { lessonId: r.lessonId, text: r.rule });
  return out;
}

export type FeedCard = {
  model: DecisionCardModel; chip: Chip; approvalId: string; entityHref: string | null;
  /** ИИ реально учтёт комментарий к этому виду (`lessonsFor` подключён): только тогда на карточке можно писать «ИИ учтёт». */
  learns: boolean;
  /** ИИ умеет переделать эту карточку по комментарию (версия 2). */
  revisable: boolean;
  /** Если не умеет: почему (одна фраза для тоста). Пусто, когда умеет. */
  reviseNote?: string;
};
export type BlockedItem = Blocked;
export type TodayFeed = {
  /** Все карточки в порядке ранга (экран сам показывает 5/3 и «Ещё N»). */
  cards: FeedCard[];
  counts: Record<Chip | "all", number>;
  /** Карточки, по которым решать пока нечего: нет файлов, устарело. Не в ленте, одной строкой ниже. */
  blocked: BlockedItem[];
  /** Что войдёт в «Одобрить безопасные (N)». */
  safe: { id: string; title: string }[];
  dropped: number;
  caps: Capabilities;
};

export async function buildTodayFeed(s: Session, opts: { business?: string; now?: Date; caps?: Capabilities; /** round 7: the list the cards live in («/decisions»), where «Одобрить и запланировать» returns */ returnTo?: string } = {}): Promise<TodayFeed> {
  const now = opts.now ?? new Date();
  await syncPostApprovals().catch(() => undefined); // posts that became «ready» by any path get their approval
  const [rows, caps] = await Promise.all([pendingApprovalsFor(s, { business: opts.business, now }), opts.caps ?? loadCapabilities().catch((): Capabilities => ({ adsWrite: false, messageChannel: false, instagram: { polar: false, homestory: false } }))]);
  const views = await approvalViews(s, rows, undefined, now);
  const { ready, blocked } = partitionReady(views);
  const { kept, dropped } = dedupeByEntity(rankFeed(ready, now));
  const offers = await ruleOffersFor(kept.map((v) => v.id)).catch(() => new Map<string, { lessonId: string; text: string }>());
  const cards = await Promise.all(kept.map(async (v): Promise<FeedCard> => {
    let slotAt: Date | null = null;
    // round 7: the nearest free time is said on every post card («Выйдет в ближайшее свободное время: вт 15 дек, 18:00»), also when the
    // post has no time at all yet (`when` absent) and also for a package to publish by hand
    const w = (v.payload as { when?: unknown }).when;
    if (v.kind === "post.publish" && (w === "slot" || w === undefined || w === null)) {
      // the row holds the glossary word («Карусель», «Фото»): back to the format id for the slot grid
      const fmt = postFormatIdOf(String((v.preview.rows as [string, string][] | undefined)?.find((r) => r[0] === "Формат")?.[1] ?? "carousel")) ?? "carousel";
      try { slotAt = await (await import("@/lib/posts")).nextSlot(fmt as never, now, v.business ?? "polar"); } catch { slotAt = null; }
    }
    return {
      model: toCardModel(v, { now, caps, slotAt, ruleOffer: offers.get(v.id) ?? null, returnTo: opts.returnTo }), chip: chipOf(v), approvalId: v.id, entityHref: v.entity?.href ?? null,
      learns: aiWillLearn(v.kind), revisable: canRevise({ kind: v.kind, business: v.business, payload: v.payload }), reviseNote: noReviseReason({ kind: v.kind, business: v.business, payload: v.payload }),
    };
  }));
  const counts = { all: cards.length, money: 0, clients: 0, content: 0, ads: 0, other: 0 } as TodayFeed["counts"];
  for (const c of cards) counts[c.chip]++;
  return { cards, counts, blocked, safe: kept.filter((v) => v.green).map((v) => ({ id: v.id, title: v.title })), dropped, caps };
}
