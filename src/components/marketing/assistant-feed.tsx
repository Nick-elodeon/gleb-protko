/**
 * AssistantFeed (M3-7, `12` §2.8): at most 5 active cards, then «Отложенные» and «Архив» folded. `?open=<id>` shows one card in full
 * (the Telegram link opens it in the right business).
 */
import type { CardVM } from "@/lib/ads/actions/view";
import { RecommendationCard } from "./recommendation-card";

export const FEED_ACTIVE_MAX = 5;

export function AssistantFeed({ active, snoozed, archive, open, canAct, hrefOf }: { active: CardVM[]; snoozed: CardVM[]; archive: CardVM[]; open?: string | null; canAct: (c: CardVM) => boolean; hrefOf: (id: string) => string }) {
  const opened = open ? [...active, ...snoozed, ...archive].find((c) => c.id === open) : null;
  if (opened) return <RecommendationCard c={opened} open canAct={canAct(opened)} href={hrefOf(opened.id)} />;
  const shown = active.slice(0, FEED_ACTIVE_MAX);
  return (
    <div className="space-y-3" data-testid="assistant-feed">
      {shown.length === 0 ? <p className="text-sm text-muted">Решать нечего: правила ничего не нашли или данных пока мало.</p>
        : shown.map((c) => <RecommendationCard key={c.id} c={c} canAct={canAct(c)} href={hrefOf(c.id)} />)}
      {active.length > FEED_ACTIVE_MAX && <p className="text-xs text-muted">Ещё {active.length - FEED_ACTIVE_MAX} в очереди: покажем, когда освободится место.</p>}
      {snoozed.length > 0 && <details className="card p-3"><summary className="cursor-pointer font-semibold">Отложенные ({snoozed.length})</summary><div className="mt-2 space-y-2">{snoozed.map((c) => <RecommendationCard key={c.id} c={c} canAct={canAct(c)} href={hrefOf(c.id)} />)}</div></details>}
      {archive.length > 0 && <details className="card p-3"><summary className="cursor-pointer font-semibold">Архив ({archive.length})</summary><div className="mt-2 space-y-2">{archive.map((c) => <RecommendationCard key={c.id} c={c} canAct={false} href={hrefOf(c.id)} />)}</div></details>}
    </div>
  );
}
