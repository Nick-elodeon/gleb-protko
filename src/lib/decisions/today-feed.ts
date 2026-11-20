/**
 * Лента «Ждёт вас» (03-spec §4.2–4.4): одна для «Сегодня» и `/decisions`.
 * approvals ожидающие → без устаревших и без карточек с невыполнимым условием → ранг → склейка дублей → модели карточек.
 * Пакет «Одобрить безопасные»: только то, что `batchBlocker` пускает (белый список).
 */
import type { Session } from "@/lib/auth";
import type { DecisionCardModel } from "@/lib/contracts";
import { approvalViews, pendingApprovalsFor } from "@/lib/approvals/views";
import { syncPostApprovals } from "@/lib/approvals/posts";
import { loadCapabilities, type Capabilities } from "./access";
import { toCardModel } from "./card-model";
import { chipOf, dedupeByEntity, rankFeed, type Chip } from "./rank";
import { partitionReady, type Blocked } from "./feed";

export type FeedCard = { model: DecisionCardModel; chip: Chip; approvalId: string; entityHref: string | null };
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

export async function buildTodayFeed(s: Session, opts: { business?: string; now?: Date; caps?: Capabilities } = {}): Promise<TodayFeed> {
  const now = opts.now ?? new Date();
  await syncPostApprovals().catch(() => undefined); // posts that became «ready» by any path get their approval
  const [rows, caps] = await Promise.all([pendingApprovalsFor(s, { business: opts.business, now }), opts.caps ?? loadCapabilities().catch((): Capabilities => ({ adsWrite: false, messageChannel: false, instagram: { polar: false, homestory: false } }))]);
  const views = await approvalViews(s, rows, undefined, now);
  const { ready, blocked } = partitionReady(views);
  const { kept, dropped } = dedupeByEntity(rankFeed(ready, now));
  const cards = await Promise.all(kept.map(async (v): Promise<FeedCard> => {
    let slotAt: Date | null = null;
    if (v.kind === "post.publish" && (v.payload as { when?: unknown }).when === "slot" && caps.instagram[v.business ?? "polar"]) {
      const fmt = String((v.preview.rows as [string, string][] | undefined)?.find((r) => r[0] === "Формат")?.[1] ?? "carousel");
      try { slotAt = await (await import("@/lib/posts")).nextSlot(fmt as never, now, v.business ?? "polar"); } catch { slotAt = null; }
    }
    return { model: toCardModel(v, { now, caps, slotAt }), chip: chipOf(v), approvalId: v.id, entityHref: v.entity?.href ?? null };
  }));
  const counts = { all: cards.length, money: 0, clients: 0, content: 0, ads: 0, other: 0 } as TodayFeed["counts"];
  for (const c of cards) counts[c.chip]++;
  return { cards, counts, blocked, safe: kept.filter((v) => v.green).map((v) => ({ id: v.id, title: v.title })), dropped, caps };
}
