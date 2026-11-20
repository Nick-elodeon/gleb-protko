import clsx from "clsx";
import type { NegativesScreen, RecRow } from "@/lib/ads/google-view";

const LEVEL: Record<string, string> = { ad_group: "группа", campaign: "кампания", shared_set: "общий список" };
const ST: Record<string, string> = { applied: "в аккаунте", proposed: "предложено", approved: "одобрено", rejected: "отклонено", failed: "ошибка" };
const MT: Record<string, string> = { exact: "точное", phrase: "фраза", broad: "широкое", EXACT: "точное", PHRASE: "фраза", BROAD: "широкое" };

/** Item 7: lists and levels, and negatives that block an ACTIVE keyword (deterministic check). */
export function GoogleNegatives({ d }: { d: NegativesScreen }) {
  return (
    <section aria-label="Минус-слова" className="mb-6 space-y-4">
      {d.conflicts.length > 0 && (
        <div role="alert" className="rounded-xl border border-bad/40 bg-bad/[0.05] p-3 text-sm">
          <p className="font-semibold">Минус-слова блокируют активные ключи: {d.conflicts.length}</p>
          <ul className="mt-1 space-y-1">{d.conflicts.slice(0, 30).map((c) => <li key={`${c.negative.id}:${c.keyword.externalId}`} className="break-words text-ink-2">Минус «{c.negative.text}» ({MT[c.negative.matchType] ?? c.negative.matchType}, {LEVEL[c.negative.level]}{c.negative.setName ? ` «${c.negative.setName}»` : ""}) закрывает ключ «{c.keyword.text}».</li>)}</ul>
        </div>
      )}
      {d.negatives.length === 0 ? <div className="card px-5 py-8 text-center text-sm text-muted">Минус-слов в кабинете пока нет (или синк ещё не читал их). Стартовые списки по бизнесам смотрите в «Ключевые слова».</div> : (
        <ul className="card divide-y divide-line">
          {d.negatives.map((n) => (
            <li key={n.id} className="flex flex-wrap items-center gap-x-3 gap-y-0.5 px-3 py-2 text-sm">
              <span className="min-w-0 flex-1 basis-32 break-words font-semibold">{n.text}</span>
              <span className="text-xs text-muted">{MT[n.matchType] ?? n.matchType} · {LEVEL[n.level] ?? n.level}{n.setName ? ` «${n.setName}»` : ""}{n.level === "shared_set" ? ` · кампаний: ${n.attached}` : ""}</span>
              <span className={clsx("chip text-xs", n.status === "applied" ? "bg-ok/10 text-ok-text" : "border border-line")}>{ST[n.status] ?? n.status}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

const VCLS = { safe: "bg-ok/10 text-ok-text", disputed: "bg-warn/10 text-warn-text", ignore: "bg-bad/10 text-bad-text" } as const;
const TYPE_RU: Record<string, string> = { KEYWORD: "Новый ключ", CAMPAIGN_BUDGET: "Бюджет кампании", TARGET_CPA_OPT_IN: "Целевая цена конверсии", TARGET_ROAS_OPT_IN: "Целевая отдача", MAXIMIZE_CONVERSIONS_OPT_IN: "Максимум конверсий", SITELINK_ASSET: "Быстрые ссылки", CALLOUT_ASSET: "Уточнения", RESPONSIVE_SEARCH_AD_IMPROVE_AD_STRENGTH: "Улучшить объявление", USE_BROAD_MATCH_KEYWORD: "Широкое соответствие", SEARCH_PARTNERS_OPT_IN: "Партнёры по поиску", DISPLAY_EXPANSION_OPT_IN: "Расширение на медийную сеть" };

/** Item 9: Google's own recommendations with OUR verdict. Nothing is applied or dismissed from here. */
export function GoogleRecs({ rows }: { rows: RecRow[] }) {
  if (!rows.length) return <div className="card px-5 py-8 text-center text-sm text-muted">Рекомендаций Google нет (или они ещё не загружены: синк раз в сутки).</div>;
  return (
    <section aria-label="Рекомендации Google" className="mb-6">
      <p className="mb-2 text-xs text-muted">Мы только оцениваем рекомендации: «безопасно» можно принять в кабинете после просмотра, «спорно» — подумайте, «игнорировать» — отклоняйте. Панель ничего не применяет.</p>
      <ul className="card divide-y divide-line">
        {rows.map((r) => (
          <li key={r.id} className="px-3 py-2.5">
            <div className="flex flex-wrap items-center gap-2"><span className={clsx("chip text-xs font-semibold", VCLS[r.verdict])}>{r.verdictLabel}</span><span className="text-sm font-semibold">{TYPE_RU[r.type] ?? r.type.replace(/_/g, " ").toLowerCase()}</span></div>
            <p className="mt-1 text-sm text-ink-2">{r.reason}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}
